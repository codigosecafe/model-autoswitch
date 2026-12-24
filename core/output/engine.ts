// Motor de saída: decide pelo comando, filtra por linha e devolve null sempre que não houver filtro seguro.
// Determinístico e local: nenhuma chamada a LLM, processo, arquivo ou rede.
import { parseCommand, type Parsed } from './command'
import { group } from './group'
import type { Adapter, Match, Op, Rule, Segment } from './types'

export type Optimized = {
  text: string
  tool: string
  op: Op
  /** Caracteres a menos, já descontado o resumo. */
  saved: number
  /** Linhas omitidas por categoria; vazio quando só houve agrupamento sem perda. */
  dropped: Record<string, number>
  ambiguous: boolean
  cwd?: string
}

/** Abaixo disto o resumo e o risco não compensam. */
export const MIN_SAVED = 120
const MIN_SHARE = 0.05

/** Diagnóstico em inglês e português (MSBuild e outros seguem o idioma do sistema). Na dúvida, a linha fica. */
export const PROTECTED =
  /err(or|!|o\b|os\b)|fail|fatal|warn|vulnerab|\bCVE-|\bGHSA-|conflict|\bpeer\b|deprecat|denied|refused|unable|can(no|')t|could ?n[o']t|missing|not found|unmet|invalid|unsupported|incompatib|exception|panic|abort|killed|time[d ]? ?out|unauthori|forbidden|mismatch|exit(ed)? (with )?(code|status)|skipped|falh|aviso|advert|conflito|vulner|obsolet|negad|inválid|não (foi|é) possível|ausente|exceç|ignorad/i

/** ERESOLVE, EACCES, ENOENT, ERR_PNPM_X. */
const ERRNO = /\bE[A-Z]{4,}\b|\bERR_[A-Z_]+/
const isDiagnostic = (l: string): boolean => PROTECTED.test(l) || ERRNO.test(l)

/** Só ajeitam o ambiente ou imprimem o que o próprio agente escreveu. */
const NEUTRAL = new Set([':', 'cd', 'pushd', 'popd', 'export', 'unset', 'set', 'source', '.', 'true', 'sleep', 'mkdir', 'echo', 'date', 'pwd', 'nvm', 'fnm', 'wait'])
/** Depois do `|`: recortam sem escolher por conteúdo. */
const CUTTERS = new Set(['tail', 'head', 'tee'])
/** Depois do `|`: o agente escolheu as linhas. Nada sai; só vale agrupamento sem perda. */
const SELECTORS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'sort', 'uniq'])

const DETAIL = /^(-v{1,4}|-d{2,3}|--verbose|--debug|--loglevel(=.*)?|--reporters?=.*|--reporter|--nocapture|--show-output)$/
const MACHINE = /^--?(json|porcelain|format|output|xml|parseable|message-format|logger)(=.*)?$|^-[a-zA-Z]*0$|^--null$/
/** Diagnóstico completo na própria linha. Formato do MSBuild: `/x/A.cs(1,2): error CS0029: ... [projeto]`. */
const DIAGNOSTIC = /^\s*\S.*\(\d+,\d+\)\s*:\s*(error|warning)\b/i
/** Prefixo de workspace: `packages/a test: `, `@x/a:build: `, `. | `. */
const WORKSPACE = /^(?:\S+ [\w:.-]+: ?|@?[\w./-]+:[\w-]+: |\.\S*\s+\| )/
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/** `selected`: nenhuma linha pode sair; só cabe agrupamento sem perda. */
function resolve(p: Parsed, find: (s: Segment) => Match | undefined): { matches: Match[]; selected: boolean } | null {
  const matches: Match[] = []
  let selected = false
  // Uma busca junto de comando desconhecido ainda agrupa: nada se perde e o resto sai igual.
  const mixed = p.pipelines.some(([head]) => find(head!)?.group)
  for (const pipe of p.pipelines) {
    const [head, ...rest] = pipe
    if (rest.every(s => CUTTERS.has(s.name)) && NEUTRAL.has(head!.name)) continue
    const m = find(head!)
    if (!m) { if (!mixed) return null; selected = true; continue }
    if (pipe.some(s => s.args.some(a => MACHINE.test(a)))) return null
    for (const s of rest) {
      if (SELECTORS.has(s.name)) selected = true
      else if (!CUTTERS.has(s.name)) { if (!mixed) return null; selected = true }
    }
    // Quem pediu detalhe quer ver o detalhe.
    if (head!.args.some(a => DETAIL.test(a)) && !m.group) selected = true
    matches.push(m)
  }
  return matches.length ? { matches, selected } : null
}

/** Barra de progresso com `\r`: fica o último quadro e qualquer quadro com diagnóstico. */
function lastFrame(line: string): { kept: string[]; gone: number } {
  const l = line.endsWith('\r') ? line.slice(0, -1) : line
  if (!l.includes('\r')) return { kept: [l], gone: 0 }
  const frames = l.split('\r').filter(f => f !== '')
  const kept = frames.filter((f, i) => i === frames.length - 1 || isDiagnostic(f))
  return { kept, gone: frames.length - kept.length }
}

function dropLines(text: string, rules: readonly Rule[], dedupe: boolean): { text: string; dropped: Record<string, number> } {
  const dropped: Record<string, number> = {}
  const seen = new Set<string>()
  const out: string[] = []
  const drop = (id: string, n = 1) => { dropped[id] = (dropped[id] ?? 0) + n }
  for (const raw of text.replace(ANSI, '').split('\n')) {
    const { kept, gone } = lastFrame(raw)
    if (gone) drop('quadros de progresso', gone)
    for (const line of kept) {
      const inner = line.replace(WORKSPACE, '')
      const rule = !/\b(warn(ing)?|error|fatal|panic|aviso|erro|falha)\b[:! ]/i.test(line) && rules.find(r => (r.re.test(line) || (inner !== line && r.re.test(inner))) && (r.named || !isDiagnostic(line)))
      if (rule) { drop(rule.id); continue }
      if (dedupe && line.length >= 40 && DIAGNOSTIC.test(line)) {
        if (seen.has(line)) { drop('diagnóstico repetido'); continue }
        seen.add(line)
      }
      // Vazios seguidos que sobram depois das remoções, com ou sem o mesmo prefixo de workspace.
      if (inner.trim() === '' && out.at(-1) === line) continue
      out.push(line)
    }
  }
  return { text: out.join('\n'), dropped }
}

const isJson = (t: string): boolean => {
  if (!/^\s*[[{]/.test(t)) return false
  try { JSON.parse(t); return true } catch { return false }
}

export function createEngine(adapters: readonly Adapter[]) {
  const byCommand = new Map<string, Adapter[]>()
  for (const a of adapters) for (const c of a.commands) byCommand.set(c, [...(byCommand.get(c) ?? []), a])
  const find = (s: Segment): Match | undefined => {
    for (const a of byCommand.get(s.name) ?? []) { const m = a.match(s); if (m) return m }
    return undefined
  }

  /** null = preservar a saída original, byte a byte. */
  return function optimize(command: string, output: string): Optimized | null {
    if (output.length < MIN_SAVED * 2 || output.includes('\0') || /^\[autoswitch: /m.test(output)) return null
    const parsed = parseCommand(command)
    if (!parsed) return null
    const plan = resolve(parsed, find)
    if (!plan || isJson(output)) return null

    let text = output
    let dropped: Record<string, number> = {}
    const rules = plan.matches.flatMap(m => m.rules ?? []).filter((x, i, all) => all.indexOf(x) === i)
    const dedupe = plan.matches.some(m => m.dedupe)
    if (!plan.selected && (rules.length || dedupe)) {
      const r = dropLines(output, rules, dedupe)
      const n = Object.values(r.dropped).reduce((a, b) => a + b, 0)
      if (n > 0) {
        dropped = r.dropped
        const parts = Object.entries(dropped).map(([id, k]) => `${k} ${id}`).join(', ')
        text = `${r.text.replace(/\n+$/, '')}\n[autoswitch: ${n} linhas omitidas: ${parts}]`
      }
    }
    const by = plan.matches.find(m => m.group && m.group !== 'directory')?.group ?? plan.matches.find(m => m.group)?.group
    // Se a saída já traz o marcador (outra camada agrupou antes), não agrupar de novo.
    if (by === 'directory') {
      const commands = parsed.pipelines.filter(([s]) => s?.name !== 'cd')
      if (commands.length !== 1 || commands[0]!.slice(1).some(s => !SELECTORS.has(s.name) && !CUTTERS.has(s.name))) return null
    }
    const packed = by && !/^▸/m.test(text) ? group(text, by) : null
    if (packed) text = `[autoswitch: "▸ x" é o ${by === 'directory' ? 'prefixo de diretório' : by === 'path' ? 'arquivo' : 'job e passo'} das linhas abaixo dele]\n${packed}`

    const saved = output.length - text.length
    if (saved < MIN_SAVED || saved < output.length * MIN_SHARE) return null
    const main = (packed && plan.matches.find(m => m.group === by)) || plan.matches.find(m => m.rules?.length) || plan.matches[0]!
    return { text, tool: main.tool, op: main.op, saved, dropped, ambiguous: main.ambiguous === true, cwd: parsed.cwd }
  }
}
