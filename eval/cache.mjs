// Replay das pausas reais: quanto cada política de manutenção de cache gastaria e evitaria.
// Só lê transcripts locais e imprime agregados em % do custo. Nenhuma chamada a modelo.
//
//   node eval/cache.mjs [--from 30] [--to 0]     (dias atrás; sem --from, todo o histórico)
//
// Usa decideKeep() de produção, com o histórico de pausas aprendido só com o que veio antes.
// Pausas já quentes por pings do cache-tax entram como se ninguém tivesse pingado.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import './load.mjs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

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
      if (d.type === 'assistant' && u && d.requestId) reqs.set(d.requestId, { s: d.sessionId, at, tier: tierOf(d.message.model), model: d.message.model, u })
    }
  }
}
const sessions = new Map()
for (const r of reqs.values()) sessions.set(r.s, [...(sessions.get(r.s) ?? []), r])

let total = 0
const pauses = [], daily = new Map()
function average(t) {
  let sum = 0, n = 0
  for (let i = 1; i <= 7; i++) {
    const day = new Date(t)
    day.setDate(day.getDate() - i)
    const value = daily.get(day.toDateString())
    if (value) { sum += value; n++ }
  }
  return n ? sum / n : 0
}
for (const rs of sessions.values()) {
  rs.sort((a, b) => a.at - b.at)
  rs.forEach((r, i) => {
    if (!r.tier) return
    const u = { ...r.u, input_tokens: r.u.input_tokens ?? 0, output_tokens: r.u.output_tokens ?? 0, cache_read_input_tokens: r.u.cache_read_input_tokens ?? 0, cache_creation_input_tokens: r.u.cache_creation_input_tokens ?? 0, ephemeral_1h_input_tokens: r.u.cache_creation?.ephemeral_1h_input_tokens ?? 0 }
    const prices = core.pricesForModel(r.model, r.tier, P)
    const cost = usageCost(u, r.tier, prices)
    total += cost
    const day = new Date(r.at).toDateString()
    daily.set(day, (daily.get(day) ?? 0) + cost)
    const next = rs[i + 1]
    const gap = next ? next.at - r.at : Infinity
    if (gap <= 5 * MIN) return
    const cut = next && (compacted.get(r.s) ?? []).some(t => t >= r.at && t <= next.at)
    pauses.push({ s: r.s, at: r.at, tier: r.tier, gap, tokens: u.cache_read_input_tokens + u.cache_creation_input_tokens, reuse: !!next && next.model === r.model && !cut, prices })
  })
}
pauses.sort((a, b) => a.at - b.at)
// Simula pings e retomadas em ordem de relógio. Reservas e ganhos futuros nunca financiam o passado.
function run(decider, ttl, open) {
  let spent = 0, avoided = 0, pings = 0, saved = 0, exposed = 0, history = noPauses()
  const byDay = new Map(), bySession = new Map(), wonDay = new Map(), wonSession = new Map()
  const armed = new Map(), active = new Map(), queue = []
  // Fila ordenada do fim para o começo. Só o próximo evento de cada pausa está na fila.
  const enqueue = x => {
    let lo = 0, hi = queue.length
    while (lo < hi) {
      const m = (lo + hi) >> 1
      if (queue[m].t > x.t) lo = m + 1
      else hi = m
    }
    queue.splice(lo, 0, x)
  }
  for (const p of pauses) {
    const c = cacheCosts(p.tokens, p.tier, ttl, p.prices)
    const pause = { p, c, at: p.at, spent: 0 }
    enqueue({ t: p.at + (p.gap === Infinity ? 7 * 864e5 : p.gap), end: true, pause })
    if (p.tokens && (open || p.gap !== Infinity)) enqueue({ t: p.at + pingPeriod(ttl), pause })
  }
  while (queue.length) {
    const { t, end, pause } = queue.pop()
    if (t > to) break
    const { p, c, at } = pause
    const day = new Date(t).toDateString()
    if (end) {
      history = addPause(history, p.gap === Infinity ? null : p.gap / MIN)
      active.delete(p.s)
      if (p.gap >= TTL_MS[ttl] && p.reuse) {
        const gain = c.rewrite - c.warm
        exposed += gain
        if (t < at + TTL_MS[ttl]) {
          saved++
          avoided += gain
          wonDay.set(day, (wonDay.get(day) ?? 0) + gain)
          wonSession.set(p.s, (wonSession.get(p.s) ?? 0) + gain)
        } else armed.set(p.s, t + 180 * MIN)
      }
      continue
    }
    if (t >= p.at + p.gap) continue
    for (const [id, until] of active) if (until <= t) active.delete(id)
    const others = active.size - Number(active.has(p.s))
    const s = { pause: pause.spent, session: bySession.get(p.s) ?? 0, day: byDay.get(day) ?? 0 }
    const proven = { day: wonDay.get(day) ?? 0, session: wonSession.get(p.s) ?? 0 }
    if (!decider({ p, c, t, at, ttl, s, history, armed, proven, others })) continue
    pause.spent += c.ping
    pause.at = t
    spent += c.ping
    pings++
    active.set(p.s, t + TTL_MS[ttl])
    byDay.set(day, s.day + c.ping)
    bySession.set(p.s, s.session + c.ping)
    enqueue({ t: t + pingPeriod(ttl), pause })
  }
  return { spent, avoided, pings, saved, exposed }
}
const ours = policy => ({ p, t, at, ttl, s, history, proven, others }) =>
  decideKeep({ policy, entry: { model: 'x', tokens: p.tokens, at, ttl, read: p.tokens, write: 0 }, tier: p.tier, now: t, idleSince: p.at, prices: p.prices, pauses: history, dailyAvg: average(t), spent: s, proven, others }).ping
const arms = {
  'sem manutenção': () => false,
  'janela de 3 h, aproximação do cache-tax': ({ p, c, t, s, armed }) => t < (armed.get(p.s) ?? 0) && s.pause + c.ping < c.rewrite / 2,
  'janela fixa de 6 h (/keepwarm)': ({ p, c, t, s }) => t < p.at + 360 * MIN && s.pause + c.ping < c.rewrite / 2,
  'AutoKeepwarm economic': ours('economic'),
  'AutoKeepwarm adaptive': ours('adaptive'),
  'AutoKeepwarm continuity': ours('continuity'),
}
const pct = x => total ? `${((100 * x) / total).toFixed(2)}%`.padStart(7) : 'n/d'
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
