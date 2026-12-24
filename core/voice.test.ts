import { expect, test } from 'claude-code/testing'
import { DEFAULT_CONFIG, DEFAULT_PRICES, decide, decisionEvents, initialState, speech, tabRows, type Complexity, type LiveEvent, type Mode, type Tier } from './index'

const cfg = (mode: Mode = 'auto') => ({ ...DEFAULT_CONFIG, mode })
/** A frase sai da decisão real, não de um motivo escrito à mão. */
const events = (tier: Tier, ctx: number, classified: Complexity | undefined, over: { prompt?: string; mode?: Mode; state?: object } = {}): LiveEvent[] => {
  const s = { ...initialState(), ...over.state }
  const d = decide({ prompt: over.prompt ?? 'x', currentTier: tier, sessionTier: tier, contextTokens: ctx, cacheWarm: true, cacheTtl: '1h', classified }, cfg(over.mode), s, DEFAULT_PRICES)
  return decisionEvents(d, tier, 1)
}
const first = (ev: LiveEvent[], mode: Mode = 'auto', state = {}) => speech({ ...initialState(), ...state }, cfg(mode), ev, 3)[0]!.text

test('conversa grande no Sonnet: explica por que não desceu nem subiu', () => {
  expect(first(events('sonnet', 366_000, 'simple'))).toBe('Fiquei no Sonnet: esse pedido é simples, mas com 366 mil tokens de conversa eu não uso o Haiku. Mudou de assunto? Um /clear me deixa descer.')
  expect(first(events('sonnet', 366_000, 'hard'))).toBe('Fiquei no Sonnet: trocar agora reescreveria 366 mil tokens de cache e sairia mais caro.')
  expect(first(events('sonnet', 366_000, 'standard'))).toBe('Fiquei no Sonnet: é uma tarefa comum.')
})

test('só diz que passou depois da confirmação', () => {
  const asked = events('opus', 50_000, 'simple')
  expect(first(asked)).toBe('Pedi para passar do Opus para o Haiku: esse pedido é simples.')
  const done: LiveEvent = { at: 2, type: 'MODEL_SWITCH_CONFIRMED', origin: 'request', reason: 'ok', from: 'opus', tier: 'haiku' }
  expect(first([...asked, done])).toBe('Passei do Opus para o Haiku: esse pedido é simples.')
  const failed: LiveEvent = { at: 2, type: 'MODEL_SWITCH_FAILED', origin: 'request', reason: 'respondeu opus, não haiku', tier: 'opus' }
  expect(speech(initialState(), cfg(), [...asked, failed], 3).map(x => x.text)).toEqual(['A troca não deu certo: respondeu opus, não haiku.', 'Pedi para passar do Opus para o Haiku: esse pedido é simples.'])
})

test('dry-run avisa, desligado diz que está desligado, sem pedido não inventa', () => {
  expect(first(events('opus', 50_000, 'simple', { mode: 'dry-run' }), 'dry-run').startsWith('Eu passaria do Opus para o Haiku')).toBe(true)
  expect(first([], 'off').startsWith('Estou desligado')).toBe(true)
  expect(first([]).startsWith('Ainda não avaliei')).toBe(true)
})

test('escolha da pessoa, intervalo e retrabalho têm voz própria', () => {
  expect(first(events('opus', 50_000, 'simple', { state: { silenceLeft: 6 } }), 'auto', { silenceLeft: 5 })).toBe('Fiquei no Opus porque você escolheu esse modelo. Volto a opinar daqui a 5 pedidos.')
  expect(first(events('opus', 50_000, 'simple', { state: { promptsSinceSwitch: 1 } }))).toBe('Fiquei no Opus: troquei há pouco e espero 4 pedidos entre uma troca e outra.')
  expect(first(events('sonnet', 50_000, undefined, { prompt: 'não funcionou, ainda está com erro', state: { strikes: 1 } })).includes('você relatou falha de novo')).toBe(true)
})

test('repetidas contam uma vez, e nenhuma decisão real vaza código em inglês', () => {
  const same = events('sonnet', 50_000, 'standard')
  expect(speech(initialState(), cfg(), [...same, ...same, ...same], 3).length).toBe(1)
  for (const tier of ['haiku', 'sonnet', 'opus'] as const) for (const ctx of [5_000, 130_000, 366_000]) for (const c of ['simple', 'standard', 'hard', 'unclear', undefined] as const) {
    const t = first(events(tier, ctx, c))
    if (/classified|context |already|switch|default|tier|undefined/.test(t)) throw new Error(t)
  }
})

test('Overview fala em amarelo, inclusive no modo compacto, e só uma frase em painel baixo', () => {
  const ev = [...events('opus', 50_000, 'hard'), ...events('opus', 50_000, 'simple'), ...events('sonnet', 50_000, 'standard')]
  const draw = (rows: number, compact = false) => tabRows('overview', { s: initialState(), cfg: cfg(), events: ev, view: { now: 1, policy: 'off', prices: DEFAULT_PRICES }, rows, compact }).filter(r => r.tone === 'warn')
  expect(draw(40).length).toBe(3)
  expect(draw(40, true).length).toBe(3)
  expect(draw(11).length).toBe(1)
  expect(draw(40)[0]!.text).toBe('  ⚡ Fiquei no Sonnet: é uma tarefa comum.')
})

test('Opus não confirmado tem voz própria e não vaza o código', () => {
  const ev = (type: LiveEvent['type'], tier: Tier, from?: Tier): LiveEvent => ({ at: 1, type, origin: 'request', reason: 'hard reasoning keyword; opus not approved', tier, from })
  expect(first([ev('MODEL_RETAINED', 'sonnet')])).toBe('Fiquei no Sonnet: o Opus depende do seu sim, e ele não veio.')
  expect(first([ev('MODEL_SWITCH_REQUESTED', 'sonnet', 'haiku')])).toBe('Pedi para passar do Haiku para o Sonnet: esse pedido exige raciocínio mais forte.')
})
