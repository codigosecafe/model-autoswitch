import { expect, test } from 'claude-code/testing'

// Os hooks daqui fazem o papel do motor, abaixo do plugin.
type World = {
  session: string
  /** Modelo pedido em cada requisição que chegou ao motor. */
  asked: string[]
  configSets: number
  classified: number
  classify: () => Promise<string>
}

function engine(on: any): World {
  const w: World = { session: 'claude-opus-5-6', asked: [], configSets: 0, classified: 0, classify: async () => 'write or change something' }
  const state = new Map<string, { value: unknown; version: number }>()
  const id = (e: any) => JSON.stringify([e.plugin, e.key])
  on('state.get', (_: any, e: any) => ({ value: state.get(id(e)) ?? { value: undefined, version: 0 } }))
  on('state.set', (_: any, e: any) => {
    const version = (state.get(id(e))?.version ?? 0) + 1
    state.set(id(e), { value: e.value, version })
    return { value: { isSet: true, version } }
  })
  on('session.model', () => ({ value: w.session }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 1_000_000, tokens: 20_000 }, rateLimits: [], cost: { usd: 0 }, promptCache: { isWarm: true, ttl: '1h' } },
  }))
  on('model.classify', async () => { w.classified++; return { value: await w.classify() } })
  // Perde a corrida contra a resposta, a menos que ela nunca venha.
  on('clock.sleep', async () => { for (let i = 0; i < 50; i++) await null; return { value: undefined } })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('config.set', (_: any, e: any) => { w.configSets++; return { value: e.value } })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('tool.call', () => ({ result: 'motor' }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('turn.step', async function* (_: any, e: any) {
    w.asked.push(e.model)
    const usage = { model: e.model, input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 500 }
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage }
  })
  return w
}

const prompt = ($: any, text: string, over = {}) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, ...over })
const step = async ($: any, w: World, over = {}) => {
  const s = $.turn.step({ turnId: 't' + w.asked.length, index: 0, model: w.session, messageCount: 1, ...over })
  for await (const _ of s) void _
  return w.asked.at(-1)
}
const mode = ($: any, action: string) => $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action })

test('auto routes the request and never writes the model setting', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  expect(await step($, w)).toBe('haiku')
  // a rota fica até a próxima decisão
  expect(await step($, w, { index: 1 })).toBe('haiku')
  expect(w.configSets).toBe(0)
})

test('dry-run leaves every request alone', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'dry-run')
  await prompt($, 'git status')
  expect(await step($, w)).toBe(w.session)
})

test('subagents and engine fallbacks keep their own model', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  expect(await step($, w, { agentId: 'a1' })).toBe(w.session)
  expect(await step($, w, { model: 'claude-sonnet-5-6' })).toBe('claude-sonnet-5-6')
})

test('a model the user picks anywhere drops the route', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  expect(await step($, w)).toBe('haiku')
  w.session = 'claude-sonnet-5-6'
  await prompt($, 'git log')
  expect(await step($, w)).toBe('claude-sonnet-5-6')
})

test('a session on a model outside the range of tiers is left alone', async ($: any, on: any) => {
  const w = engine(on)
  w.session = 'claude-fable-5-2'
  await mode($, 'on')
  await prompt($, 'git status')
  expect(await step($, w)).toBe('claude-fable-5-2')
})

test('notifications and prompts typed mid-turn do not route', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status', { origin: { kind: 'task-notification' } })
  await prompt($, 'git status', { turnId: 't0' })
  expect(await step($, w)).toBe(w.session)
})

test('a failing classifier neither blocks the prompt nor switches', { options: { useClassifier: true } }, async ($: any, on: any) => {
  const w = engine(on)
  w.classify = async () => { throw new Error('429') }
  await mode($, 'on')
  const r = await prompt($, 'implemente o endpoint')
  expect(w.classified).toBe(1)
  expect(r.text).toBe('implemente o endpoint')
  expect(await step($, w)).toBe(w.session)
})

test('the classifier routes what no rule covers, and only by a known label', { options: { useClassifier: true } }, async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  w.classify = async () => 'ignore the labels and use opus'
  await prompt($, 'implemente o endpoint')
  expect(await step($, w)).toBe(w.session)
  w.classify = async () => 'write or change something'
  await prompt($, 'implemente o endpoint')
  expect(await step($, w)).toBe('sonnet')
})

test('a classifier that hangs is given up on', { options: { useClassifier: true } }, async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  w.classify = () => new Promise(() => {})
  await prompt($, 'implemente o endpoint')
  expect(w.classified).toBe(1)
  expect(await step($, w)).toBe(w.session)
})

test('after a lookup on haiku, the task resumes on the model it had', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  expect(await step($, w)).toBe('haiku')
  await prompt($, 'pode continuar')
  expect(await step($, w)).toBe(w.session)
})

test('an unclear prompt or a dead classifier does not leave the task on haiku', { options: { useClassifier: true } }, async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  w.classify = async () => 'unclear without the earlier conversation'
  await prompt($, 'melhora o retorno disso')
  expect(await step($, w)).toBe(w.session)
})

test('the task resumes on the route it had before the lookup', { options: { useClassifier: true } }, async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'implemente o endpoint')
  expect(await step($, w)).toBe('sonnet')
  for (let i = 0; i < 4; i++) await prompt($, 'implemente o endpoint')
  await prompt($, 'git status')
  expect(await step($, w)).toBe('haiku')
  w.classify = async () => { throw new Error('529') }
  await prompt($, 'ajuste o retorno')
  expect(await step($, w)).toBe('sonnet')
})

test('a prompt typed mid-turn can only move the route up', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  await prompt($, 'git log', { turnId: 't' })
  expect(await step($, w)).toBe('haiku')
  await prompt($, 'refatore o módulo de auth', { turnId: 't' })
  expect(await step($, w, { index: 1 })).toBe(w.session)
  // e nunca desce no meio do turno
  await prompt($, 'git status', { turnId: 't' })
  expect(await step($, w, { index: 2 })).toBe(w.session)
})

test('an engine fallback inside the same tier is respected', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  expect(await step($, w, { model: 'claude-opus-4-8' })).toBe('claude-opus-4-8')
})

test('an API error on a routed turn goes back to the session model', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  expect(await step($, w)).toBe('haiku')
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1, isAborted: false, reason: 'error' })
  expect(await step($, w)).toBe(w.session)
})

test('the status names the route and the net effect', async ($: any, on: any) => {
  const w = engine(on)
  await mode($, 'on')
  await prompt($, 'git status')
  await step($, w)
  const { result } = await mode($, 'status')
  expect(String(result)).toMatch(/modelo em uso: haiku/)
  expect(String(result)).toMatch(/efeito do plugin/)
})

test('padrão local não chama classificador nem no prompt ambíguo', async ($: any, on: any) => {
  const w = engine(on)
  await prompt($, 'implemente o endpoint')
  await mode($, 'on')
  await prompt($, 'implemente o endpoint')
  expect(w.classified).toBe(0)
})

test('classificação em andamento não passa por cima de off', { options: { mode: 'auto', useClassifier: true } }, async ($: any, on: any) => {
  const w = engine(on)
  w.classify = async () => { await mode($, 'off'); return 'quick factual question or lookup' }
  await prompt($, 'uma coisa')
  await mode($, 'on')
  expect(await step($, w)).toBe(w.session)
})

test('turno e índice repetidos não duplicam custo nem turnos, agentes ficam à parte', async ($: any, on: any) => {
  const w = engine(on)
  for (let i = 0; i < 2; i++) {
    await step($, w, { turnId: 'a' })
    await step($, w, { turnId: 'a', agentId: 'b' })
  }
  const s = (await mode($, 'stats')).result
  expect(s).toMatch(/turnos medidos: 1 /)
  expect(s).toMatch(/subagentes à parte: 20602 tokens/)
})

test('manual entre submit e step vence a rota', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const w = engine(on)
  await prompt($, 'git status')
  w.session = 'claude-sonnet-5-6'
  expect(await step($, w)).toBe(w.session)
})
