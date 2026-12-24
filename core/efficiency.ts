// Response Efficiency: política de comunicação, detecção de ciclos improdutivos e andamento para o painel.
// Puro: não sabe de Claude Code. Escrito do zero; a referência de comportamento está em THIRD_PARTY_NOTICES.md.
// Guarda hashes e contagens. O único texto guardado é o título das etapas, só na sessão e só para o painel.
import type { Mode } from './types'
import type { PanelRow } from './panel'

export const LEVELS = ['auto', 'compact', 'balanced', 'detailed', 'off'] as const
export type Level = (typeof LEVELS)[number]
export const isLevel = (v: unknown): v is Level => (LEVELS as readonly unknown[]).includes(v)

// ---------------------------------------------------------------- política

export const GUIDE_ID = 'model-autoswitch:response-efficiency'

const COMPACT = 'result and key evidence'
const BALANCED = 'explanation in proportion to the task'
const DETAILED = 'full technical reasoning, trade-offs and evidence'
const DEPTH: Record<Exclude<Level, 'off'>, string> = {
  // O modelo escolhe pela tarefa: escolher por prompt aqui mudaria o prefixo e perderia o cache.
  auto: `Match depth to the task, not to the length of the request: compact (${COMPACT}) for lookups and routine edits; balanced (${BALANCED}) for ordinary work; detailed (${DETAILED}) for design, diagnosis or risk.`,
  compact: `Default depth: compact (${COMPACT}).`,
  balanced: `Default depth: balanced (${BALANCED}).`,
  detailed: `Default depth: detailed (${DETAILED}).`,
}

/** Texto fixo por nível: nada de modelo, hora, custo ou estado, para o prefixo não mudar. */
export function guideText(level: Level): string {
  if (level === 'off') return ''
  return `# Response efficiency
Lead with the result, action or evidence. No preamble, pleasantries or closing recap. Do not narrate what tool output already shows, or repeat plans and facts already given.
${DEPTH[level]} What the user asks for wins, and so do the other instructions here. Never drop failures, caveats, evidence or requirements to be brief.
Do authorized work instead of describing it. Settle non-critical ambiguity yourself and state the assumption; ask only when the answer changes the work or the step is risky. Reuse what is already in context. Skip side investigations, subagents, plans and documents the task does not need. When an approach fails twice, question the hypothesis before trying again.`
}

/** Estimativa: 4 caracteres por token. */
export const guideTokens = (level: Level): number => Math.ceil(guideText(level).length / 4)

/** Nível que vale agora. Só o modo auto altera o que o modelo recebe. */
export const activeLevel = (mode: Mode, level: Level): Level => (mode === 'auto' ? level : 'off')

/** O que a conversa já recebeu: `section` no system prompt, `said` no último aviso. */
export type Guide = { section: Level; said: Level; /** Depois de compactar, o próximo system prompt pode mudar sem custo extra. */ stale: boolean }

/** Nível do system prompt desta requisição. Fixo pela conversa inteira, para não reescrever o cache. */
export function latchGuide(g: Guide | null, wanted: Level): Guide {
  return g && !g.stale ? g : { section: wanted, said: wanted, stale: false }
}

/** Mudança no meio da conversa: um aviso, uma vez, no fim do contexto. O system prompt fica como está. */
export function guideNotice(g: Guide | null, wanted: Level): string | null {
  // Compactada, a conversa recebe o nível novo no próprio system prompt.
  if (!g || g.stale || g.said === wanted) return null
  if (wanted === 'off') return 'The "Response efficiency" instructions no longer apply. Answer in your default style.'
  return g.section === 'off' ? guideText(wanted) : `Response efficiency, depth changed by the user. ${DEPTH[wanted]}`
}

// ---------------------------------------------------------------- ciclos

export type Call = { result: string; /** Vezes seguidas com o mesmo resultado. */ same: number; fails: number; at: number; told: boolean }
export type PlanStep = { id: string; text: string; status: 'pending' | 'in_progress' | 'completed' }
export type Work = {
  calls: Record<string, Call>
  /** Muda a cada chamada que pode ter alterado algo. */
  epoch: number
  total: number
  errors: number
  repeats: number
  cycles: number
  notes: number
  byTool: Record<string, number>
  steps: PlanStep[]
  block: { tool: string; kind: 'denied' | 'cycle' } | null
  /** Custo estimado de carregar a política. */
  guideUsd: number
}
export const emptyWork = (): Work => ({ calls: {}, epoch: 0, total: 0, errors: 0, repeats: 0, cycles: 0, notes: 0, byTool: {}, steps: [], block: null, guideUsd: 0 })

const CALL_CAP = 200
const TOOL_CAP = 40
const STEP_CAP = 50
/** Na terceira vez igual avisa; a segunda só conta. */
const LIMIT = 3

/** cyrb53: basta para comparar chamadas da mesma sessão, e não guarda o texto. */
export function hash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

const ENVELOPE = ['tool', 'tool_use_id', 'consent', 'agentId', 'requestMeta', 'description']
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, x]) => [k, sorted(x)])) : v

/** Mesma ferramenta, mesmos argumentos, mesmo agente. `description` é só rótulo. */
export function callKey(e: Readonly<Record<string, unknown>>): string {
  const args = Object.fromEntries(Object.entries(e).filter(([k]) => !ENVELOPE.includes(k)))
  return hash(JSON.stringify([e.agentId ?? '', e.tool, sorted(args)]))
}

/** Duração e hora mudam a cada execução da mesma falha. */
const steady = (text: string): string => text.replace(/\d{1,2}:\d{2}(:\d{2})?([.,]\d+)?/g, '').replace(/\d+([.,]\d+)?\s?(ms|s|min)\b/g, '')

/** Controle da própria sessão: repetir é normal e não diz nada sobre progresso. */
const IGNORED = /^(Todo|Task|Monitor$|ScheduleWakeup$|ToolSearch$|AskUserQuestion$|mcp__ccd_|mcp__model-autoswitch__)/
export const isTracked = (tool: string): boolean => !IGNORED.test(tool)

/** Recusa de permissão chega como erro comum: só o começo do texto do motor a distingue. */
export const isDenial = (text: string): boolean =>
  /^(This command requires approval|Claude requested permissions|Permission to use |The user doesn't want to proceed)/.test(text)

/** O que cada conversa recebeu, para uma retomada não supor uma seção que o motor não vai mandar. */
export type Memo = Record<string, { guide: Guide; level: Level | null }>
export function memoize(m: Memo, id: string, entry: Memo[string], cap = 100): Memo {
  const { [id]: _, ...rest } = m
  const next = { ...rest, [id]: entry }
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - cap))) delete next[k]
  return next
}

export type Seen = { key: string; tool: string; text: string; failed: boolean; denied: boolean; readOnly: boolean }
export type CycleKind = 'repeat' | 'failure'

/** Registra uma chamada terminada. `cycle` só na vez em que o limite é atingido. */
export function observeCall(w: Work, c: Seen): { work: Work; cycle: CycleKind | null } {
  const byTool = c.tool in w.byTool || Object.keys(w.byTool).length < TOOL_CAP ? { ...w.byTool, [c.tool]: (w.byTool[c.tool] ?? 0) + 1 } : w.byTool
  const base = { ...w, total: w.total + 1, errors: w.errors + (c.failed ? 1 : 0), byTool }
  if (c.denied) return { work: { ...base, block: { tool: c.tool, kind: 'denied' } }, cycle: null }

  const result = hash(c.failed ? steady(c.text) : c.text)
  const prev = w.calls[c.key]
  const equal = prev !== undefined && prev.result === result
  // Sucesso igual só é desperdício em leitura e se nada mudou desde a última vez.
  const idle = equal && !c.failed && c.readOnly && prev.at === w.epoch
  const same = idle ? prev.same + 1 : 1
  // Falha igual conta mesmo com edições no meio: é a hipótese que não está funcionando.
  const fails = c.failed ? (equal ? prev.fails + 1 : 1) : 0
  const told = equal && prev.told && (idle || c.failed)
  const cycle = told ? null : fails >= LIMIT ? 'failure' : same >= LIMIT ? 'repeat' : null
  const epoch = w.epoch + (c.readOnly ? 0 : 1)

  const calls = { ...w.calls }
  delete calls[c.key]
  calls[c.key] = { result, same, fails, at: epoch, told: told || cycle !== null }
  const keys = Object.keys(calls)
  for (const k of keys.slice(0, Math.max(0, keys.length - CALL_CAP))) delete calls[k]
  const block = cycle ? { tool: c.tool, kind: 'cycle' as const } : !c.failed && w.block?.tool === c.tool ? null : w.block
  return { work: { ...base, calls, epoch, repeats: w.repeats + (idle || fails > 1 ? 1 : 0), cycles: w.cycles + (cycle ? 1 : 0), block }, cycle }
}

export const cycleNote = (kind: CycleKind): string => kind === 'failure'
  ? `This exact call has now failed the same way ${LIMIT} times. Question the hypothesis before repeating it.`
  : `This exact call has now returned the same result ${LIMIT} times with no change in between. Use that result or take a different step, unless you are waiting on something external.`

/** A compactação tira os resultados da conversa: repetir a chamada volta a ser legítimo. */
export const forgetCalls = (w: Work): Work => ({ ...w, calls: {} })

// ---------------------------------------------------------------- andamento

const label = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 80) : '')
const statusOf = (v: unknown): PlanStep['status'] => (v === 'completed' || v === 'in_progress' ? v : 'pending')
const list = (v: unknown): PlanStep[] => (Array.isArray(v) ? v : []).slice(0, STEP_CAP).map((t, i) => ({ id: String(i + 1), text: label(t?.content), status: statusOf(t?.status) }))

/** Etapas pelas ferramentas de lista de tarefas. Null quando a chamada não é uma delas. */
export function stepsFrom(steps: readonly PlanStep[], e: Readonly<Record<string, unknown>>, result: any): PlanStep[] | null {
  if (e.tool === 'TodoWrite') return list(e.todos)
  if (e.tool === 'TaskCreate') {
    const id = result?.task?.id
    // Tudo concluído: a próxima tarefa começa outra lista.
    const open = steps.some(s => s.status !== 'completed') ? steps : []
    return id === undefined ? null : [...open.filter(s => s.id !== String(id)), { id: String(id), text: label(e.subject), status: 'pending' as const }].slice(-STEP_CAP)
  }
  if (e.tool === 'TaskUpdate') {
    if (result?.success === false) return null
    if (e.status === 'deleted') return steps.filter(s => s.id !== String(e.taskId))
    return steps.map(s => (s.id === String(e.taskId) ? { ...s, text: label(e.subject) || s.text, status: e.status === undefined ? s.status : statusOf(e.status) } : s))
  }
  if (e.tool === 'mcp__ccd_turn__update_plan') {
    if (Array.isArray(e.items)) return list(e.items)
    let next = steps.map(s => ({ ...s }))
    if (Array.isArray(e.done)) for (const n of e.done) if (next[Number(n) - 1]) next[Number(n) - 1]!.status = 'completed'
    let start = typeof e.start === 'number' ? e.start - 1 : -1
    if (e.advance === true) {
      next = next.map(s => (s.status === 'in_progress' ? { ...s, status: 'completed' as const } : s))
      if (start < 0) start = next.findIndex(s => s.status === 'pending')
    }
    if (next[start]) next[start]!.status = 'in_progress'
    return next
  }
  // O encerramento do turno no Desktop fecha a lista.
  if (e.tool === 'mcp__ccd_turn__wrap_up') return steps.map(s => (s.status === 'in_progress' ? { ...s, status: 'completed' as const } : s))
  return null
}

// ---------------------------------------------------------------- apresentação

const row = (text: string, tone?: PanelRow['tone']): PanelRow => ({ text: `  ${text}`, tone })
const dim = (text: string): PanelRow => ({ text: `  ${text}`, dim: true })
const head = (text: string): PanelRow => ({ text, tone: 'title' })
const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`

/** Andamento, para a primeira aba. */
export function workRows(w: Work): PanelRow[] {
  const done = w.steps.filter(s => s.status === 'completed').length
  const now = w.steps.find(s => s.status === 'in_progress')
  const next = w.steps.find(s => s.status === 'pending')
  return [
    head('ANDAMENTO'),
    ...(w.steps.length ? [
      row(`progresso: ${done} de ${w.steps.length} etapas`, done === w.steps.length ? 'good' : undefined),
      ...(now ? [row(`etapa atual: ${now.text}`)] : []),
      ...(next ? [row(`próxima ação: ${next.text}`)] : []),
    ] : [dim('progresso: indisponível, sem lista de tarefas')]),
    row(`ferramentas: ${count(w.total, 'chamada', 'chamadas')}, ${count(w.errors, 'erro', 'erros')}`),
    w.block ? row(`bloqueio: ${w.block.tool}, ${w.block.kind === 'denied' ? 'chamada negada' : 'mesmo resultado repetido'}`, 'warn') : row('bloqueios: nenhum observado'),
  ]
}

/** Repetições observadas. Não vira economia: o que teria sido evitado não foi medido. */
export function callRows(w: Work): PanelRow[] {
  const top = Object.entries(w.byTool).sort((a, b) => b[1] - a[1]).slice(0, 5)
  return [
    head('CHAMADAS DE FERRAMENTA'),
    ...(top.length ? top.map(([name, n]) => row(`${name}: ${n}`)) : [dim('nenhuma nesta sessão')]),
    row(`repetidas com o mesmo resultado: ${w.repeats}`, w.repeats ? 'warn' : undefined),
    row(`ciclos improdutivos: ${w.cycles} · avisos ao modelo: ${w.notes}`),
  ]
}

const LEVEL_NAME: Record<Level, string> = {
  auto: 'automático (o modelo escolhe pela tarefa)', compact: 'compacto', balanced: 'equilibrado', detailed: 'detalhado', off: 'desligado',
}

/** Política em vigor e o que ela custa. */
export function efficiencyRows(wanted: Level, mode: Mode, g: Guide | null, w: Work): PanelRow[] {
  const active = activeLevel(mode, wanted)
  return [
    head('RESPOSTAS'),
    row(`nível: ${LEVEL_NAME[wanted]}${wanted !== 'off' && active === 'off' ? ', só vale no modo auto' : ''}`),
    ...(g ? [row(`nesta conversa: ${LEVEL_NAME[g.said]}${g.said !== active ? ', muda no próximo prompt' : ''}`)] : []),
    ...(active !== 'off' ? [row(`instruções: cerca de ${guideTokens(active)} tokens por requisição`)] : []),
    row(`custo estimado das instruções: US$ ${w.guideUsd.toFixed(5)}`),
    dim('economia de saída: medida só no Sonnet, fora do líquido'),
  ]
}

export const efficiencyText = (wanted: Level, mode: Mode, g: Guide | null, w: Work): string =>
  [...efficiencyRows(wanted, mode, g, w), ...callRows(w)].map(r => r.text).join('\n')
