import { expect, mock, test } from 'claude-code/testing'

// Motor simulado mínimo: uma requisição roteada e o estado que o painel e a linha de status leem.
function engine(on: any) {
  const w = { session: 'claude-opus-5-6', asked: [] as string[] }
  mock.clock(on)
  mock.store(on)
  const state = new Map<string, { value: unknown; version: number }>()
  const id = (e: any) => JSON.stringify([e.plugin, e.key])
  on('state.get', (_: any, e: any) => ({ value: state.get(id(e)) ?? { value: undefined, version: 0 } }))
  on('state.set', (_: any, e: any) => {
    const version = (state.get(id(e))?.version ?? 0) + 1
    state.set(id(e), { value: e.value, version })
    return { value: { isSet: true, version } }
  })
  on('session.model', () => ({ value: w.session }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 200_000, tokens: 20_000 }, rateLimits: [], cost: { usd: 0 }, promptCache: { isWarm: true, ttl: '1h' } } }))
  on('model.classify', async () => ({ value: 'write or change something' }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('config.set', (_: any, e: any) => ({ value: e.value }))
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

const step = async ($: any, w: any, over = {}) => {
  const s = $.turn.step({ turnId: 't', index: 0, model: w.session, messageCount: 1, ...over })
  for await (const _ of s) void _
  return w.asked.at(-1)
}

test('troca roteada só aparece como confirmada depois da requisição com o modelo da rota', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const w = engine(on)
  await $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action: 'on' })
  await $.prompt.submit({ text: 'git status', wait: false, origin: { kind: 'composer' } })
  expect(await step($, w)).toBe('haiku')
  const open = () => $.ui.mount({ plugin: 'model-autoswitch', surface: 'terminal', component: 'Pane', requestId: 'autoswitch-live', props: {} })
  const first = await open()
  await first.press({ key: 'tab-routing' })
  await first.unmount()
  const ui = await open()
  const shown = JSON.stringify(await ui.drawn())
  expect(shown.includes('pediu troca')).toBe(true)
  expect(shown.includes('troca confirmada')).toBe(true)
  await ui.unmount()
})
