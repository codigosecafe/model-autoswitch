// Custo de montar o painel (modelo + linhas), sem o motor: tempo por desenho, tamanho e memória. Local e grátis.
//
//   node --expose-gc eval/panel.mjs [dir-do-core]
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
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
const dir = process.argv[2] ? resolve(process.argv[2]) : join(dirname(fileURLToPath(import.meta.url)), '../core')
const c = await import(pathToFileURL(join(dir, 'index.ts')).href)

const now = 1_800_000_000_000
const entry = (model, tokens) => ({ model, tokens, at: now - 600_000, ttl: '1h', read: tokens, write: 500 })
const s = {
  ...c.initialState(), route: 'haiku', sessionModel: 'claude-opus-5-6', switches: 9, turns: 80, turnsByTier: { haiku: 30, sonnet: 30, opus: 20 },
  costUsd: 12, sessionUsd: 15, baselineUsd: 20, classifierUsd: 0.01, window: 1e6, last: { tier: 'haiku', context: 240_000, routed: true, cache: 0.97 },
  caches: { haiku: entry('claude-haiku-5-5', 240_000), opus: entry('claude-opus-5-6', 200_000) },
}
const events = Array.from({ length: 200 }, (_, i) => ({ at: now - i * 1000, type: c.EVENT_TYPES[i % c.EVENT_TYPES.length], origin: 'decision', reason: `motivo ${i}`, from: 'opus', tier: 'haiku' }))
const view = { now, policy: 'adaptive', prices: c.DEFAULT_PRICES, day: c.emptyDay() }
const arms = c.TABS
  ? Object.fromEntries(c.TABS.map(t => [t, () => c.tabRows(t, { s, cfg: { ...c.DEFAULT_CONFIG, mode: 'auto' }, events, view, rows: 40 })]))
  : { 'painel único': () => c.panelRows(c.panelModel(s, 'auto', 'opus', events, view)) }

const N = 20_000
const times = new Float64Array(N)
for (const [name, draw] of Object.entries(arms)) {
  for (let i = 0; i < 2000; i++) draw()
  for (let i = 0; i < N; i++) { const t = process.hrtime.bigint(); draw(); times[i] = Number(process.hrtime.bigint() - t) / 1000 }
  globalThis.gc?.()
  const heap = process.memoryUsage().heapUsed
  for (let i = 0; i < N; i++) draw()
  globalThis.gc?.()
  const kept = (process.memoryUsage().heapUsed - heap) / 1024
  times.sort()
  const out = draw()
  console.log(`${name.padEnd(13)} p50 ${times[N / 2].toFixed(1)} µs  p99 ${times[Math.floor(N * 0.99)].toFixed(1)} µs  ${String(out.length).padStart(3)} linhas  ${String(JSON.stringify(out).length).padStart(5)} bytes  retido ${kept.toFixed(0)} KB`)
}
