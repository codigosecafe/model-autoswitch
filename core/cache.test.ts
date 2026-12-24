import { expect, test } from 'claude-code/testing'
import {
  DEFAULT_CONFIG, DEFAULT_PRICES as P, addPause, addStep, avoidedUsd, budgetOf, cacheCosts, cacheStatus, coldSend, compactAdvice, decide, decideKeep, emptyDay,
  expectedSaving, initialState, isWarmReceipt, keepNetUsd, noPauses, normalizeDay, normalizeState, observeCache, pingPeriod, pluginSavedUsd, prewarmExtraUsd, reserve, returnChance, warmTokens,
  type CacheEntry, type KeepInput, type Pauses,
} from './index'

const MIN = 60_000
const entry = (over: Partial<CacheEntry> = {}): CacheEntry => ({ model: 'claude-opus-5-6', tokens: 250_000, at: 0, ttl: '1h', read: 250_000, write: 0, ...over })
const input = (over: Partial<KeepInput> = {}): KeepInput => ({
  policy: 'adaptive', entry: entry(), tier: 'opus', now: 54 * MIN, idleSince: 0, prices: P, dailyAvg: 60, spent: { pause: 0, session: 0, day: 0 }, ...over,
})
/** Histórico com `n` pausas, todas terminando em `min` (null = nunca). */
const history = (min: number | null, n = 400): Pauses => { let h = noPauses(); for (let i = 0; i < n; i++) h = addPause(h, min); return h }

test('o registro guarda um cache por modelo e o prazo vem da resposta', () => {
  let r = observeCache({}, 'opus', 'o', { cache_read_input_tokens: 0, cache_creation_input_tokens: 100, ephemeral_1h_input_tokens: 100 }, 0)
  r = observeCache(r, 'haiku', 'h', { cache_read_input_tokens: 0, cache_creation_input_tokens: 90, ephemeral_5m_input_tokens: 90 }, 0)
  expect(cacheStatus(r.opus, 6 * MIN)).toBe('warm')
  expect(cacheStatus(r.haiku, 6 * MIN)).toBe('expired')
  expect(cacheStatus(r.sonnet, 0)).toBe('unknown')
  expect(warmTokens(r, 'opus', MIN)).toBe(100)
  expect(warmTokens(r, 'opus', MIN, 'outro')).toBe(0)
  // leitura pura não diz o prazo: mantém o que já se sabia
  r = observeCache(r, 'opus', 'o', { cache_read_input_tokens: 100, cache_creation_input_tokens: 0 }, MIN)
  expect(r.opus!.ttl).toBe('1h')
  // sem nenhuma evidência, o prazo menor
  expect(observeCache({}, 'opus', 'o', { cache_read_input_tokens: 9, cache_creation_input_tokens: 0 }, 0).opus!.ttl).toBe('5m')
  expect(cacheStatus(observeCache({}, 'opus', 'o', { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 0).opus, 1)).toBe('cold')
})

test('a chance de retomada soma 1 com quem não volta e segue o histórico', () => {
  expect(returnChance(undefined, 60, 60, 1e9)).toBeLessThan(1)
  expect(returnChance(history(90), 55, 60, 115)).toBeGreaterThan(0.85)
  expect(returnChance(history(null), 55, 60, 115)).toBeLessThan(0.02)
  expect(addPause(undefined, 2)).toEqual(noPauses())
})

test('pinga quando a retomada é provável e para quando não é', () => {
  expect(decideKeep(input({ pauses: history(90) })).ping).toBe(true)
  const no = decideKeep(input({ pauses: history(null) }))
  expect(no.ping).toBe(false)
  expect(no.reason).toContain('não paga um ping')
})

test('sem dado confiável, prazo ou modelo conhecido, não pinga', () => {
  for (const over of [{ entry: undefined }, { tier: undefined }, { now: 61 * MIN }, { policy: 'off' as const }, { entry: entry({ tokens: 0 }) }]) {
    expect(decideKeep(input({ pauses: history(90), ...over })).ping).toBe(false)
  }
})

test('orçamento, plano, sessões simultâneas e ping caro interrompem', () => {
  const go = { pauses: history(90) }
  expect(decideKeep(input({ ...go, spent: { pause: 0, session: 0, day: 99 } })).reason).toBe('orçamento atingido')
  expect(decideKeep(input({ ...go, spent: { pause: 99, session: 0, day: 0 } })).reason).toBe('orçamento atingido')
  expect(decideKeep(input({ ...go, limits: [10, 85] })).reason).toContain('limite do plano')
  expect(decideKeep(input({ ...go, others: 2 })).reason).toContain('outras sessões')
  expect(decideKeep(input({ ...go, lastPing: { usd: 1, tokens: 250_000 } })).reason).toContain('caro demais')
})

test('as políticas se ordenam: econômica gasta menos, continuidade gasta mais', () => {
  const [e, a, c] = (['economic', 'adaptive', 'continuity'] as const).map(p => budgetOf(p, 2, 60))
  expect(e!.pause < a!.pause && a!.pause < c!.pause).toBe(true)
  expect(e!.day < a!.day && a!.day < c!.day).toBe(true)
  expect(budgetOf('continuity', 2, 60, { day: 0.1 }).pause <= 0.1).toBe(true)
  // tudo que a econômica aceita, a continuidade também aceita
  for (const m of [70, 90, 140, 300, 900]) {
    if (decideKeep(input({ policy: 'economic', pauses: history(m, 30) })).ping) expect(decideKeep(input({ policy: 'continuity', pauses: history(m, 30) })).ping).toBe(true)
  }
})

test('os pings de uma pausa nunca passam do orçamento dela', () => {
  for (const policy of ['economic', 'adaptive', 'continuity'] as const) for (const ttl of ['5m', '1h'] as const) {
    let pause = 0
    let at = 0
    for (let n = 0; n < 500; n++) {
      const now = at + pingPeriod(ttl)
      const d = decideKeep(input({ policy, entry: entry({ at, ttl }), now, pauses: history(2000), spent: { pause, session: pause, day: pause } }))
      if (!d.ping) break
      pause += d.pingUsd
      at = now
      expect(pause <= d.budget.pause + 1e-9).toBe(true)
    }
    expect(pause).toBeLessThan(cacheCosts(250_000, 'opus', ttl, P).rewrite)
  }
})

test('o crédito só vem com retomada quente depois do prazo original', () => {
  const o = { pings: 3, naturalExpiry: 60, sentAt: 100, tokens: 200_000, read: 199_000, tier: 'opus' as const, ttl: '1h' as const }
  expect(Math.abs(avoidedUsd(o, P) - (199_000 * 7.8) / 1e6)).toBeLessThan(1e-9)
  expect(avoidedUsd({ ...o, sentAt: 50 }, P)).toBe(0)
  expect(avoidedUsd({ ...o, read: 20_000 }, P)).toBe(0)
  expect(avoidedUsd({ ...o, pings: 0 }, P)).toBe(0)
})

test('manutenção sem retorno aparece como prejuízo no efeito do plugin', () => {
  const s = initialState()
  s.keep.usd = 0.2
  expect(keepNetUsd(s)).toBe(-0.2)
  expect(pluginSavedUsd(s)).toBe(-0.2)
})

test('preaquecer custa sempre mais que trocar a frio', () => {
  for (const t of ['haiku', 'sonnet', 'opus'] as const) expect(prewarmExtraUsd(60_000, t, P)).toBeGreaterThan(0)
})

test('voltar a um modelo com cache vale a pena onde a troca a frio não valia', () => {
  const s = { contextTokens: 250_000, cacheWarm: true, cacheTtl: '1h' as const, turns: 1 }
  expect(expectedSaving('opus', 'sonnet', s, P)).toBeLessThan(0)
  expect(expectedSaving('opus', 'sonnet', { ...s, targetWarm: 245_000 }, P)).toBeGreaterThan(0)
  const base = { prompt: 'x', currentTier: 'sonnet' as const, contextTokens: 250_000, cacheWarm: true, cacheTtl: '1h' as const, classified: 'hard' as const }
  const cfg = { ...DEFAULT_CONFIG, mode: 'auto' as const }
  expect(decide(base, cfg, initialState()).shouldSwitch).toBe(false)
  const warm = decide({ ...base, warm: { opus: 240_000 } }, cfg, initialState())
  expect(warm.shouldSwitch).toBe(true)
  expect(warm.cache).toBe('WARM_SWITCH')
})

test('a troca é contada pelo que a resposta mostrou, não pela previsão', () => {
  const u = (read: number, write: number) => ({ input_tokens: 2, output_tokens: 5, cache_read_input_tokens: read, cache_creation_input_tokens: write })
  const st = (used: 'haiku' | 'opus', read: number, write: number) => ({ usage: u(read, write), used, session: 'opus' as const, baseline: 'opus' as const, cacheWarm: true, routed: used === 'haiku', isFirst: true })
  let s = addStep(initialState(), st('opus', 0, 60_000))
  s = addStep(s, st('haiku', 0, 60_000))
  s = addStep(s, st('opus', 60_000, 90))
  expect([s.coldSwitches, s.warmSwitches]).toEqual([1, 1])
})

test('envio a frio: só avisa quando expirou e é caro', () => {
  expect(coldSend(entry(), 250_000, 'opus', undefined, 50 * MIN, 1, P)).toBe(undefined)
  expect(coldSend(undefined, 250_000, 'opus', undefined, 90 * MIN, 1, P)).toBe(undefined)
  expect(coldSend(entry(), 20_000, 'opus', undefined, 90 * MIN, 1, P)).toBe(undefined)
  expect(coldSend(entry(), 250_000, 'opus', undefined, 90 * MIN, 1, P)!.rewriteUsd).toBe(2)
  expect(coldSend(entry(), 250_000, 'opus', 'sonnet', 90 * MIN, 0.5, P)!.strategy).toBe('SWITCH')
})

test('compactar só é sugerido em contexto grande e com retomada provável', () => {
  expect(compactAdvice(50_000, 'opus', '1h', 120_000, 1, P)).toBe(undefined)
  expect(compactAdvice(300_000, 'opus', '1h', 120_000, 0.01, P)).toBe(undefined)
  expect(compactAdvice(300_000, 'opus', '1h', 120_000, 0.5, P)!.savesUsd).toBeGreaterThan(0)
})

test('a reserva respeita o teto do dia e as vagas entre sessões', () => {
  const b = budgetOf('adaptive', 2, 0, { day: 0.1 })
  const one = reserve(emptyDay(), 'a', 0.06, 100, b, 0)!
  expect(one.keepUsd).toBe(0.06)
  expect(reserve(one, 'b', 0.06, 100, b, 0)).toBe(undefined)
  const two = reserve(one, 'b', 0.01, 100, b, 0)!
  expect(reserve(two, 'c', 0.01, 100, b, 0)).toBe(undefined)
  expect(Object.keys(reserve(two, 'c', 0.01, 300, b, 200)!.holders)).toEqual(['c'])
})

test('recibo, livro e estado antigos são lidos com segurança', () => {
  expect(isWarmReceipt({ cache_read_input_tokens: 46_557, cache_creation_input_tokens: 4 })).toBe(true)
  expect(isWarmReceipt({ cache_read_input_tokens: 0, cache_creation_input_tokens: 46_561 })).toBe(false)
  expect(normalizeDay({ keepUsd: 'x', pings: 2, holders: { a: 'b' } })).toEqual({ ...emptyDay(), pings: 2 })
  const old = normalizeState({ costUsd: 1, sessionUsd: 1 })
  expect(old.keep.pings).toBe(0)
  expect(old.caches).toEqual({})
})

test('o teto automático cresce só com economia comprovada, e o do usuário não cresce', () => {
  const won = { day: 4, session: 4 }
  expect(budgetOf('adaptive', 2, 0, {}, won).day).toBeGreaterThan(budgetOf('adaptive', 2, 0).day)
  expect(budgetOf('adaptive', 2, 0, { day: 0.1 }, won).day).toBe(0.1)
})

test('relógio regressivo, versão nova e recibo atrasado não prolongam o cache', () => {
  const u = { cache_read_input_tokens: 10, cache_creation_input_tokens: 0 }
  const r = { opus: entry({ at: 10 }) }
  expect(cacheStatus(r.opus, 9)).toBe('unknown')
  expect(observeCache(r, 'opus', 'x', u, 9)).toEqual(r)
  expect(observeCache(r, 'opus', 'x', u, 11).opus!.ttl).toBe('5m')
})

test('não reserva duas vezes a mesma pausa de uma sessão', () => {
  const b = budgetOf('adaptive', 1, 100)
  const d = reserve(emptyDay(), 's', 0.01, 100, b, 10)!
  expect(reserve(d, 's', 0.01, 101, b, 11, 20)).toBe(undefined)
  expect(reserve(d, 's', 0.01, 190, b, 90, 100)!.pings).toBe(2)
})
