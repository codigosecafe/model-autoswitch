// Replay offline: aplica políticas de roteamento aos transcripts locais do Claude Code e estima o custo.
// Só lê arquivos locais e só imprime agregados: nenhum texto de prompt, caminho ou projeto sai daqui.
//
//   node eval/replay.mjs [--days 30] [--policy nome=dir-do-core[@ttl-em-segundos]]...
//
// ESTIMATIVA: supõe que outro modelo gastaria os mesmos tokens e passos. Não mede qualidade.
// O classificador não roda aqui (enviaria seus prompts de novo): as políticas são avaliadas só com regras.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// O core importa './types' sem extensão; o Node precisa do .ts.
registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('.') && ctx.parentURL) {
      const p = resolve(dirname(fileURLToPath(ctx.parentURL)), `${spec}.ts`)
      if (existsSync(p)) return next(pathToFileURL(p).href, ctx)
    }
    return next(spec, ctx)
  },
})

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const policies = [{ name: 'atual', dir: join(here, '../core'), ttl: 3600 }]
let days = 0
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--days') days = Number(args[++i])
  if (args[i] === '--policy') {
    const [, name, dir, ttl] = /^([^=]+)=(.+?)(?:@(\d+))?$/.exec(args[++i])
    policies.push({ name, dir: resolve(dir), ttl: Number(ttl ?? 3600) })
  }
}

const TIERS = ['haiku', 'sonnet', 'opus']
const tierOf = m => TIERS.find(t => (m ?? '').includes(t))
// Tabela própria (lista, conferida em 2026-12-23), para todas as políticas serem julgadas pela mesma régua.
const P = { opus: [4, 20, 0.2, 8], sonnet: [2, 10, 0.1, 4], haiku: [0.1, 0.5, 0.01, 0.2] } // in, out, read, write 1h
const price = (t, i, o, r, w) => {
  const k = t === 'haiku' && i + r + w > 100_000 ? 5 : 1
  return (k * (i * P[t][0] + o * P[t][1] + r * P[t][2] + w * P[t][3])) / 1e6
}

// ---- leitura: sessões = [{first, turns:[{text, at, steps:[{at,in,out,read,write,tier}]}]}]
const root = join(homedir(), '.claude/projects')
const seen = new Set()
const sessions = []
const cutoff = days ? Date.now() - days * 864e5 : 0
for (const proj of readdirSync(root)) {
  const dir = join(root, proj)
  if (!statSync(dir).isDirectory()) continue
  for (const f of readdirSync(dir).filter(f => f.endsWith('.jsonl'))) {
    const turns = []
    const local = new Map()
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      let d
      try { d = JSON.parse(line) } catch { continue }
      if (d.isSidechain) continue
      const at = Date.parse(d.timestamp)
      const c = d.message?.content
      if (d.type === 'user' && !d.isMeta && !d.isCompactSummary) {
        const text = typeof c === 'string' ? c
          : Array.isArray(c) && !c.some(b => b.type === 'tool_result') ? c.filter(b => b.type === 'text').map(b => b.text).join('\n') : ''
        if (text && !/^\s*<(command-|local-command|task-notification|system-reminder)/.test(text) && !seen.has(d.uuid)) {
          seen.add(d.uuid)
          turns.push({ text, at, steps: [] })
        }
      }
      const u = d.message?.usage
      if (d.type === 'assistant' && u && turns.length && at >= cutoff) {
        const id = d.message.id
        const step = { at, in: u.input_tokens ?? 0, out: u.output_tokens ?? 0, read: u.cache_read_input_tokens ?? 0, write: u.cache_creation_input_tokens ?? 0, tier: tierOf(d.message.model) }
        if (local.has(id)) Object.assign(local.get(id), step) // o último registro da mensagem tem o uso final
        else if (!seen.has(id)) { seen.add(id); local.set(id, step); turns.at(-1).steps.push(step) }
      }
    }
    const t = turns.filter(t => t.steps.length)
    const first = t[0]?.steps[0].tier
    if (first && t.every(x => x.steps.every(s => s.tier))) sessions.push({ first, turns: t }) // fora: sessões com Fable
  }
}

// Régua única para todas as políticas: pedido que as regras atuais do core apontam como difícil.
const { matchRules } = await import(pathToFileURL(join(here, '../core/rules.ts')).href)
const isHard = text => matchRules(text, [])?.tier === 'opus'

// ---- simulação: cada modelo tem seu próprio cache, que vive 1h (TTL observado nos transcripts)
function simulate(session, pick) {
  const cache = {}
  let usd = 0, switches = 0, reused = 0, prev, prevTier, ctx = 0, last = 0
  const by = { haiku: 0, sonnet: 0, opus: 0 }
  let hard = 0, hardOk = 0
  for (const turn of session.turns) {
    const warm = Object.fromEntries(TIERS.map(k => [k, cache[k] && turn.at - cache[k].at < 3600e3 ? cache[k].n : 0]))
    const tier = pick(turn, ctx, last ? (turn.at - last) / 1000 : Infinity, warm)
    if (prevTier && tier !== prevTier) { switches++; if (warm[tier] >= 0.5 * ctx) reused++ }
    prevTier = tier
    if (isHard(turn.text)) { hard++; if (tier === 'opus') hardOk++ }
    for (const s of turn.steps) {
      const total = s.in + s.read + s.write
      // compactação ou prefixo alterado de fato: invalida em qualquer modelo
      if (prev && prev.tier === s.tier && s.read < prev.total * 0.5) for (const k of TIERS) if (cache[k]) cache[k].n = Math.min(cache[k].n, s.read)
      const c = cache[tier]
      const read = c && s.at - c.at < 3600e3 ? Math.min(c.n, total - s.in) : 0
      usd += price(tier, s.in, s.out, read, total - s.in - read)
      by[tier]++
      cache[tier] = { n: total, at: s.at }
      prev = { tier: s.tier, total }
      ctx = total
      last = s.at
    }
  }
  return { usd, switches, reused, by, hard, hardOk }
}

async function policyArm({ dir, ttl }) {
  const core = await import(pathToFileURL(join(dir, 'index.ts')).href)
  const cfg = { ...core.DEFAULT_CONFIG, mode: 'auto', useClassifier: false }
  return session => {
    let state = core.initialState()
    let cur = session.first
    return simulate(session, (turn, ctx, gap, warm) => {
      const d = core.decide({ prompt: turn.text, currentTier: cur, sessionTier: session.first, contextTokens: ctx, cacheWarm: gap < ttl, cacheTtl: '1h', warm }, cfg, state)
      state = core.afterPrompt(state, turn.text, d, d.shouldSwitch)
      if (d.shouldSwitch) cur = d.target
      return cur
    })
  }
}

const arms = {
  'manter modelo inicial': s => simulate(s, () => s.first),
  'fixo opus': s => simulate(s, () => 'opus'),
  'fixo sonnet': s => simulate(s, () => 'sonnet'),
}
for (const p of policies) arms[`política ${p.name} (só regras)`] = await policyArm(p)

const steps = sessions.flatMap(s => s.turns.flatMap(t => t.steps))
const q = (v, p) => v.sort((a, b) => a - b)[Math.floor(v.length * p)]
const perTurn = sessions.flatMap(s => s.turns.map(t => t.steps.length))
const ctxs = steps.map(s => s.in + s.read + s.write)
console.log(`OBSERVADO: ${sessions.length} sessões, ${perTurn.length} prompts, ${steps.length} requisições`)
console.log(`  passos por prompt: p50 ${q(perTurn, 0.5)}, média ${(steps.length / perTurn.length).toFixed(1)} | contexto p50 ${q(ctxs, 0.5)}, acima de 100k: ${((100 * ctxs.filter(c => c > 1e5).length) / ctxs.length).toFixed(0)}%`)
console.log(`  por passo, média: saída ${Math.round(steps.reduce((a, s) => a + s.out, 0) / steps.length)}, escrita de cache ${Math.round(steps.reduce((a, s) => a + s.write, 0) / steps.length)}`)
console.log('ESTIMADO (preço de lista, mesmos tokens, qualidade não medida):')
const base = sessions.reduce((a, s) => a + arms['manter modelo inicial'](s).usd, 0)
for (const [name, run] of Object.entries(arms)) {
  const r = sessions.map(run)
  const usd = r.reduce((a, x) => a + x.usd, 0)
  const by = TIERS.map(t => `${t} ${((100 * r.reduce((a, x) => a + x.by[t], 0)) / steps.length).toFixed(0)}%`).join(', ')
  const hard = r.reduce((a, x) => a + x.hard, 0)
  const ok = r.reduce((a, x) => a + x.hardOk, 0)
  console.log(`  ${name.padEnd(34)} US$ ${usd.toFixed(2).padStart(9)}  ${(100 * (usd / base - 1)).toFixed(1).padStart(6)}%  trocas ${String(r.reduce((a, x) => a + x.switches, 0)).padStart(4)}  (${r.reduce((a, x) => a + x.reused, 0)} com cache)  difíceis em opus ${ok}/${hard}  ${by}`)
}
