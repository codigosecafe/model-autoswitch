import { expect, test } from 'claude-code/testing'

const HARD = 'investigue a causa raiz do deadlock'
function engine(on: any, session = 'claude-sonnet-5-6') {
  const w = { session, asked: [] as string[], questions: [] as any[], answer: 'Usar o Opus' as string | null, onAsk: () => {} }
  const state = new Map<string, { value: unknown; version: number }>()
  const id = (e: any) => JSON.stringify([e.plugin, e.key])
  on('state.get', (_: any, e: any) => ({ value: state.get(id(e)) ?? { value: undefined, version: 0 } }))
  on('state.set', (_: any, e: any) => { const version = (state.get(id(e))?.version ?? 0) + 1; state.set(id(e), { value: e.value, version }); return { value: { isSet: true, version } } })
  on('session.model', () => ({ value: w.session }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, tokens: 20_000 }, rateLimits: [], cost: { usd: 0 }, promptCache: { isWarm: true, ttl: '1h' } } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('command.run', () => ({ text: '' }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_: any, e: any) => {
    w.questions.push(e.questions[0])
    w.onAsk()
    if (w.answer === null) return { deny: 'fechada' }
    return { result: { questions: e.questions, answers: { [e.questions[0].question]: w.answer } } }
  })
  on('turn.step', async function* (_: any, e: any) {
    w.asked.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: { model: e.model, input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 500 } }
  })
  return w
}
const send = async ($: any, w: any, text: string, over = {}) => {
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' }, ...over })
  for await (const _ of $.turn.step({ turnId: 't' + w.asked.length, index: 0, model: w.session, messageCount: 1 })) void _
  return w.asked.at(-1) as string
}
const AUTO = { options: { mode: 'auto' } }

test('com a confirmação, sobe; a pergunta explica o motivo, a palavra e o custo', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  expect(await send($, w, HARD)).toBe('opus')
  const q = w.questions[0].question as string
  for (const part of ['Sonnet para o Opus', 'raciocínio difícil', '"causa raiz"', '2x na saída', 'US$']) if (!q.includes(part)) throw new Error(q)
})

for (const answer of ['Não usar agora', null, 'qualquer coisa']) test('sem um sim, fica no Sonnet: ' + answer, AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.answer = answer
  expect(await send($, w, HARD)).toBe('claude-sonnet-5-6')
  await send($, w, HARD)
  expect(w.questions.length).toBe(2)
})

test('"não perguntar mais" vale para a conversa', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.answer = 'Não perguntar mais nesta conversa'
  await send($, w, HARD)
  expect(await send($, w, HARD)).toBe('claude-sonnet-5-6')
  expect(w.questions.length).toBe(1)
})

test('Haiku para Sonnet não pergunta', { options: { mode: 'auto', cooldown: 0 } }, async ($: any, on: any) => {
  const w = engine(on, 'claude-haiku-5-5')
  expect(await send($, w, 'escreva o README do projeto')).toBe('sonnet')
  expect(w.questions.length).toBe(0)
})
test('Haiku para Opus recusado para no Sonnet', { options: { mode: 'auto', cooldown: 0 } }, async ($: any, on: any) => {
  const w = engine(on, 'claude-haiku-5-5')
  w.answer = 'Não usar agora'
  expect(await send($, w, HARD)).toBe('sonnet')
})

test('sessão em Opus escolhida pela pessoa volta a ele sem perguntar', AUTO, async ($: any, on: any) => {
  const w = engine(on, 'claude-opus-5-6')
  expect(await send($, w, 'git status')).toBe('haiku')
  await send($, w, HARD)
  expect(w.questions.length).toBe(0)
})

test('dry-run e a opção desligada não perguntam', { options: { mode: 'dry-run' } }, async ($: any, on: any) => {
  const w = engine(on)
  await send($, w, HARD)
  expect(w.questions.length).toBe(0)
})
test('opção desligada sobe sozinha', { options: { mode: 'auto', confirmOpus: false } }, async ($: any, on: any) => {
  const w = engine(on)
  expect(await send($, w, HARD)).toBe('opus')
  expect(w.questions.length).toBe(0)
})

test('modelo trocado durante a pergunta vence a resposta', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.onAsk = () => { w.session = 'claude-haiku-5-5' }
  expect(await send($, w, HARD)).toBe('claude-haiku-5-5')
})
