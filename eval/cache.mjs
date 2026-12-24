// Replay das pausas reais: quanto cada política de manutenção de cache gastaria e evitaria.
// Só lê transcripts locais e imprime agregados em % do custo. Nenhuma chamada a modelo.
//
//   node eval/cache.mjs [--from 30] [--to 0]     (dias atrás; sem --from, todo o histórico)
//
// Usa decideKeep() de produção, com o histórico de pausas aprendido só com o que veio antes.
// Pausas já quentes por pings do cache-tax entram como se ninguém tivesse pingado.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('.') && ctx.parentURL) {
      const p = resolve(dirname(fileURLToPath(ctx.parentURL)), `${spec}.ts`)
      if (existsSync(p)) return next(pathToFileURL(p).href, ctx)
    }
    return next(spec, ctx)
  },
})
const core = await import(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '../core/index.ts')).href)
const { DEFAULT_PRICES: P, TTL_MS, addPause, cacheCosts, decideKeep, noPauses, pingPeriod, tierOf, usageCost } = core

const args = process.argv.slice(2)
const opt = (name, d) => (args.includes(name) ? Number(args[args.indexOf(name) + 1]) : d)
const now = Date.now()
const from = args.includes('--from') ? now - opt('--from') * 864e5 : 0
const to = now - opt('--to', 0) * 864e5
const MIN = 60_000

const root = join(homedir(), '.claude/projects')
const reqs = new Map()
const compacted = new Map()
for (const proj of readdirSync(root)) {
  const dir = join(root, proj)
  if (!statSync(dir).isDirectory()) continue
  for (const f of readdirSync(dir).filter(f => f.endsWith('.jsonl') && statSync(join(dir, f)).mtimeMs >= from)) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!line.includes('"usage"') && !line.includes('compact_boundary')) continue
      let d
      try { d = JSON.parse(line) } catch { continue }
      const at = Date.parse(d.timestamp)
      if (d.isSidechain || !(at >= from && at <= to)) continue
      if (d.subtype === 'compact_boundary') compacted.set(d.sessionId, [...(compacted.get(d.sessionId) ?? []), at])
      const u = d.message?.usage
      if (d.type === 'assistant' && u && d.requestId) reqs.set(d.requestId, { s: d.sessionId, at, tier: tierOf(d.message.model), u })
    }
  }
}
const sessions = new Map()
for (const r of reqs.values()) sessions.set(r.s, [...(sessions.get(r.s) ?? []), r])

let total = 0
const pauses = []
for (const rs of sessions.values()) {
  rs.sort((a, b) => a.at - b.at)
  rs.forEach((r, i) => {
    if (!r.tier) return
    const u = { ...r.u, input_tokens: r.u.input_tokens ?? 0, output_tokens: r.u.output_tokens ?? 0, cache_read_input_tokens: r.u.cache_read_input_tokens ?? 0, cache_creation_input_tokens: r.u.cache_creation_input_tokens ?? 0, ephemeral_1h_input_tokens: r.u.cache_creation?.ephemeral_1h_input_tokens ?? 0 }
    total += usageCost(u, r.tier, P)
    const next = rs[i + 1]
    const gap = next ? next.at - r.at : Infinity
    if (gap <= 5 * MIN) return
    const cut = next && (compacted.get(r.s) ?? []).some(t => t >= r.at && t <= next.at)
    pauses.push({ s: r.s, at: r.at, tier: r.tier, gap, tokens: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, reuse: !!next && next.tier === r.tier && !cut, cost: total })
  })
}
pauses.sort((a, b) => a.at - b.at)
const days = Math.max(1, (Math.max(...pauses.map(p => p.at)) - Math.min(...pauses.map(p => p.at))) / 864e5)
const dailyAvg = total / days

/** `open`: a sessão abandonada fica aberta e segue gastando (pior caso); senão, fecha logo. */
function run(decider, ttl, open) {
  let spent = 0, avoided = 0, pings = 0, saved = 0, exposed = 0, history = noPauses()
  const learn = [] // pausas que terminam no futuro não podem ensinar o presente
  const byDay = new Map(), bySession = new Map(), wonDay = new Map(), wonSession = new Map()
  const armed = new Map()
  for (const p of pauses) {
    for (let i = learn.length - 1; i >= 0; i--) if (learn[i].end <= p.at) { history = addPause(history, learn[i].min); learn.splice(i, 1) }
    const c = cacheCosts(p.tokens, p.tier, ttl, P)
    let at = p.at, pause = 0, n = 0
    while (n < 500) {
      const t = at + pingPeriod(ttl)
      if (t >= p.at + p.gap || t > now || (p.gap === Infinity && !open)) break
      const day = new Date(t).toDateString()
      const s = { pause, session: bySession.get(p.s) ?? 0, day: byDay.get(day) ?? 0 }
      const proven = { day: wonDay.get(day) ?? 0, session: wonSession.get(p.s) ?? 0 }
      if (!decider({ p, c, t, at, ttl, s, history, armed, proven })) break
      pause += c.ping; n++; at = t
      byDay.set(day, s.day + c.ping)
      bySession.set(p.s, s.session + c.ping)
    }
    spent += pause; pings += n
    const wasCold = p.gap > TTL_MS[ttl] && p.reuse
    const held = wasCold && p.gap <= at - p.at + TTL_MS[ttl]
    if (wasCold) exposed += c.rewrite - c.warm
    if (held) {
      const day = new Date(p.at + p.gap).toDateString()
      avoided += c.rewrite - c.warm
      saved++
      wonDay.set(day, (wonDay.get(day) ?? 0) + c.rewrite - c.warm)
      wonSession.set(p.s, (wonSession.get(p.s) ?? 0) + c.rewrite - c.warm)
    }
    if (wasCold && !held) armed.set(p.s, p.at + p.gap + 180 * MIN)
    learn.push({ end: p.gap === Infinity ? p.at + 7 * 864e5 : p.at + p.gap, min: p.gap === Infinity ? null : p.gap / MIN })
  }
  return { spent, avoided, pings, saved, exposed }
}
const ours = policy => ({ p, t, at, ttl, s, history, proven }) =>
  decideKeep({ policy, entry: { model: 'x', tokens: p.tokens, at, ttl, read: p.tokens, write: 0 }, tier: p.tier, now: t, idleSince: p.at, prices: P, pauses: history, dailyAvg, spent: s, proven }).ping
const arms = {
  'sem manutenção': () => false,
  'cache-tax padrão (3 h após escrita fria)': ({ p, c, t, s, armed }) => t < (armed.get(p.s) ?? 0) && p.tokens >= 0 && s.pause + c.ping < c.rewrite / 2,
  'janela fixa de 6 h (/keepwarm)': ({ p, c, t, s }) => t < p.at + 360 * MIN && s.pause + c.ping < c.rewrite / 2,
  'AutoKeepwarm economic': ours('economic'),
  'AutoKeepwarm adaptive': ours('adaptive'),
  'AutoKeepwarm continuity': ours('continuity'),
}
const pct = x => `${((100 * x) / total).toFixed(2)}%`.padStart(7)
console.log(`${sessions.size} sessões, ${pauses.length} pausas acima de 5 min (${pauses.filter(p => p.gap === Infinity).length} sem retomada). Valores em % do custo de lista do período.`)
for (const ttl of ['1h', '5m']) {
  console.log(`\nTTL ${ttl} — reescrita fria evitável: ${pct(run(() => false, ttl, true).exposed)}`)
  console.log(`  ${'política'.padEnd(42)} pings  evitadas  líquido (sessão abandonada fica aberta / fecha)`)
  for (const [name, d] of Object.entries(arms)) {
    const a = run(d, ttl, true), b = run(d, ttl, false)
    console.log(`  ${name.padEnd(42)} ${String(a.pings).padStart(5)} ${String(a.saved).padStart(9)}  ${pct(a.avoided - a.spent)} / ${pct(b.avoided - b.spent)}`)
  }
}
console.log('\nESTIMADO: preço de lista; não considera limites do plano, falhas nem suspensão do computador.')
