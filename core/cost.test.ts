import { expect, test } from 'claude-code/testing'

import { addStep, pluginSavedUsd, savedUsd, usageCost, type Step } from './cost'
import { expectedSaving, mergePrices, DEFAULT_PRICES } from './pricing'
import { initialState, normalizeState } from './types'

const usage = { input_tokens: 1000, output_tokens: 2000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 5000 }
const step = (over: Partial<Step> = {}): Step => ({ usage, used: 'sonnet', session: 'sonnet', baseline: 'opus', cacheWarm: true, routed: false, isFirst: true, ...over })
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9

test('usageCost prices each token kind', async () => {
  // sonnet: 1000*2 + 2000*10 + 100000*0.1 + 5000*2.5 = 44500 / 1e6
  expect(near(usageCost(usage, 'sonnet'), 0.0445)).toBe(true)
})

test('one-hour cache writes cost the one-hour price', async () => {
  // 5000 * (4 - 2.5) a mais
  expect(near(usageCost({ ...usage, ephemeral_1h_input_tokens: 5000 }, 'sonnet'), 0.052)).toBe(true)
})

test('haiku above 100k costs five times more', async () => {
  const small = { input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 100_000, cache_creation_input_tokens: 0 }
  expect(near(usageCost(small, 'haiku'), 0.0015)).toBe(true)
  expect(near(usageCost({ ...small, cache_read_input_tokens: 200_000 }, 'haiku'), 0.0125)).toBe(true)
})

test('a turn on sonnet saves against an opus baseline, but the plugin takes no credit for it', async () => {
  const s = addStep(initialState(), step())
  expect(s.turns).toBe(1)
  expect(s.turnsByTier.sonnet).toBe(1)
  expect(savedUsd(s)).toBeGreaterThan(0)
  expect(pluginSavedUsd(s)).toBe(0)
})

test('the re-cache a switch causes is a loss, not a saving', async () => {
  const warm = { input_tokens: 0, output_tokens: 100, cache_read_input_tokens: 250_000, cache_creation_input_tokens: 0 }
  const rewrite = { ...warm, cache_read_input_tokens: 0, cache_creation_input_tokens: 250_000, ephemeral_1h_input_tokens: 250_000 }
  const onOpus = addStep(initialState(), step({ usage: warm, used: 'opus', session: 'opus' }))
  const s = addStep(onOpus, step({ usage: rewrite, used: 'sonnet', session: 'opus', routed: true }))
  // sonnet: 1.0 + 0.001; opus teria lido: 0.05 + 0.002
  expect(near(pluginSavedUsd(s), 0.052 - 1.001)).toBe(true)
  // a volta para opus também é custo do plugin
  const back = addStep(s, step({ usage: rewrite, used: 'opus', session: 'opus' }))
  expect(pluginSavedUsd(back)).toBeLessThan(pluginSavedUsd(s))
})

test('steps after the first do not count as turns', async () => {
  const s = addStep(addStep(initialState(), step()), step({ isFirst: false }))
  expect(s.turns).toBe(1)
})

test('expectedSaving counts reads and the rewrite', async () => {
  const at = (turns: number, cacheWarm = true) => expectedSaving('opus', 'sonnet', { contextTokens: 250_000, cacheWarm, cacheTtl: '1h', turns }, DEFAULT_PRICES)
  expect(at(1)).toBeLessThan(0)
  expect(at(20)).toBeGreaterThan(0)
  expect(at(1, false)).toBeGreaterThan(0) // cache frio: os dois pagariam a escrita
})

test('an old user price table gets a proportional one-hour price', async () => {
  expect(mergePrices('{"opus":{"cacheWrite":10}}').opus.cacheWrite1h).toBe(16)
  expect(mergePrices('lixo')).toEqual(DEFAULT_PRICES)
})

test('junk token counts count as zero, never NaN', async () => {
  const s = addStep(initialState(), step({ usage: { ...usage, output_tokens: Number.NaN } }))
  expect(Number.isFinite(s.costUsd)).toBe(true)
})

test('an older saved state is completed with the new fields', async () => {
  const s = normalizeState({ switches: 3, costUsd: 5 } as never)
  expect(s.switches).toBe(3)
  expect(s.turns).toBe(0)
  expect(s.turnsByTier.opus).toBe(0)
  expect(s.route).toBe(null)
  expect(pluginSavedUsd(s)).toBe(0)
})

test('a versão efetiva tem tarifa própria, sem substituir preços explícitos', () => {
  const u = { ...usage, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 }
  for (const [used, model, price] of [['haiku', 'claude-haiku-4-5', 1], ['opus', 'claude-opus-4-8', 5], ['sonnet', 'claude-sonnet-4-6', 3]] as const) {
    const req = step({ used, usage: u, model })
    const s = addStep(initialState(), req)
    expect(s.costByTier[used]).toBe(price / 1000)
    expect(pluginSavedUsd(s)).toBe(0)
    expect(addStep(initialState(), req, mergePrices(JSON.stringify({ [used]: { input: 7 } }))).costUsd).toBe(0.007)
  }
})

test('escolha manual não atribui a reescrita à rota anterior', () => {
  const first = addStep(initialState(), step({ used: 'haiku', session: 'opus', sessionModel: 'opus', routed: true }))
  const manual = addStep(first, step({ sessionModel: 'sonnet' }))
  expect(near(pluginSavedUsd(first), pluginSavedUsd(manual))).toBe(true)
})

test('a consulta no Haiku conta o que a volta ainda vai escrever', () => {
  const s = { contextTokens: 50_000, cacheWarm: true, cacheTtl: '1h' as const, turns: 1 }
  const oneWay = expectedSaving('sonnet', 'haiku', s, DEFAULT_PRICES)
  const round = expectedSaving('sonnet', 'haiku', { ...s, returns: true }, DEFAULT_PRICES)
  expect(round < oneWay).toBe(true)
  // Com a origem fria, adiar a escrita do contexto não é economia.
  const cold = expectedSaving('sonnet', 'haiku', { ...s, cacheWarm: false, returns: true }, DEFAULT_PRICES)
  expect(Math.abs(cold - round) < 0.06).toBe(true)
})

test('contexto que o Haiku achou pronto não vira prejuízo da volta', () => {
  // Medido em sessão real: o Haiku abriu a conversa lendo cache de outra sessão, e o Sonnet, ao voltar, não tinha nada.
  const use = (read: number, write: number) => ({ input_tokens: 2, output_tokens: 100, cache_read_input_tokens: read, cache_creation_input_tokens: write, ephemeral_1h_input_tokens: write })
  const base = { session: 'sonnet' as const, baseline: 'opus' as const, isFirst: true }
  const one = addStep(initialState(), { ...base, usage: use(49_000, 1_000), used: 'haiku', cacheWarm: false, routed: true })
  const two = addStep(one, { ...base, usage: use(0, 51_000), used: 'sonnet', cacheWarm: true, routed: false })
  expect(pluginSavedUsd(two) > 0).toBe(true)
  // Quando o Haiku é que escreveu o contexto, a escrita do Sonnet já foi contada, e a volta custa de novo.
  const wrote = addStep(initialState(), { ...base, usage: use(0, 50_000), used: 'haiku', cacheWarm: false, routed: true })
  const back = addStep(wrote, { ...base, usage: use(0, 51_000), used: 'sonnet', cacheWarm: true, routed: false })
  expect(Math.abs(pluginSavedUsd(back)) < 0.02).toBe(true)
})
