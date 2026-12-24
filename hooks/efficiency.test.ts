import { expect, mock, test } from 'claude-code/testing'

const ID = 'model-autoswitch:response-efficiency'
const BASE = [{ id: 'intro', text: 'núcleo', scope: 'shared' }, { id: 'memory', text: 'm', scope: 'session' }]

// Papel do motor, abaixo do plugin.
function engine(on: any, o: { stored?: Record<string, unknown>; rows?: any[] } = {}) {
  mock.store(on, { ...o.stored })
  mock.clock(on, { now: 1_800_000_000_000 })
  on('session.id', () => ({ value: 's1' }))
  on('session.root', () => ({ value: '/projeto' }))
  on('command.list', () => ({ value: [] }))
  on('session.messages', () => ({ value: o.rows ?? [] }))
  on('command.run', () => ({ text: '' }))
  const w = { calls: 0, contexts: [] as any[], answer: (_: any): any => ({ ref: 1, result: { stdout: 'x' }, text: 'x', isReadOnly: true }), model: 'claude-opus-5-6' }
  const state = new Map<string, { value: unknown; version: number }>()
  const id = (e: any) => JSON.stringify([e.plugin, e.key])
  on('state.get', (_: any, e: any) => { return { value: state.get(id(e)) ?? { value: undefined, version: 0 } } })
  on('state.set', (_: any, e: any) => {
    const version = (state.get(id(e))?.version ?? 0) + 1
    state.set(id(e), { value: e.value, version })
    return { value: { isSet: true, version } }
  })
  const corrupt = (key: string, value: unknown) => state.set(JSON.stringify(['model-autoswitch', key]), { value, version: 1 })
  on('session.model', () => ({ value: w.model }))
  on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1_000_000, tokens: 20_000 }, rateLimits: [], cost: { usd: 0 }, promptCache: { isWarm: true, ttl: '1h' } } }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('prompt.compose', () => ({ sections: BASE }))
  on('prompt.submit', (_: any, e: any) => { w.contexts.push(e.context); return { text: e.text } })
  on('tool.call', (_: any, e: any) => { w.calls++; return w.answer(e) })
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'resumo', toolUses: [] }] }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: { model: e.model, input_tokens: 2, output_tokens: 100, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 500 } }
  })
  return Object.assign(w, { corrupt })
}
const facts = (over = {}) => ({ model: 'claude-opus-5-6', promptModel: 'claude-opus-5-6', surfaces: [], tools: [], outputStyle: null, traits: [], ...over })
const compose = async ($: any, over = {}) => (await $.prompt.compose(facts(over))).sections
const guide = async ($: any, over = {}) => (await compose($, over)).find((s: any) => s.id === ID)?.text as string | undefined
const run = ($: any, args: string) => $.command.run({ command: 'autoswitch', args, origin: { kind: 'composer' } })
const prompt = ($: any, text = 'escreva o README') => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
const bash = ($: any, over = {}) => $.tool.call({ tool: 'Bash', command: 'cat a', tool_use_id: 'u', ...over })
const AUTO = { options: { mode: 'auto' } }

test('a seção entra por último, igual em toda requisição e em todo modelo', AUTO, async ($: any, on: any) => {
  engine(on)
  const all = await compose($)
  expect(all.slice(0, 2)).toEqual(BASE)
  expect(all.at(-1).id).toBe(ID)
  expect(all.at(-1).scope).toBe('session')
  const first = all.at(-1).text
  expect(await guide($, { model: 'claude-haiku-5-5', promptModel: 'claude-haiku-5-5' })).toBe(first)
  await prompt($)
  expect(await guide($)).toBe(first)
})

for (const mode of ['off', 'dry-run']) test('nada muda em ' + mode, { options: { mode } }, async ($: any, on: any) => {
  const w = engine(on)
  expect(await compose($)).toEqual(BASE)
  await prompt($)
  expect(w.contexts).toEqual([undefined])
  for (let i = 0; i < 4; i++) expect((await bash($)).context).toBe(undefined)
  expect(w.calls).toBe(4)
})

test('estilo de saída da pessoa, --bare e a opção off deixam o prompt intacto', AUTO, async ($: any, on: any) => {
  engine(on)
  expect(await compose($, { outputStyle: { name: 'Explanatory', isKeepingCodingInstructions: true } })).toEqual(BASE)
  expect(await compose($, { traits: ['bare'] })).toEqual(BASE)
})
test('opção off', { options: { mode: 'auto', responseEfficiency: 'off' } }, async ($: any, on: any) => {
  engine(on)
  expect(await compose($)).toEqual(BASE)
  for (let i = 0; i < 4; i++) expect((await bash($)).context).toBe(undefined)
})

test('mudar o nível no meio não toca no system prompt e avisa uma vez', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  const first = await guide($)
  await run($, 'respostas compact')
  expect(await guide($)).toBe(first)
  await prompt($)
  await prompt($)
  expect(w.contexts[0].length).toBe(1)
  expect(w.contexts[0][0].includes('compact')).toBe(true)
  expect(w.contexts[1]).toBe(undefined)
  expect(await guide($)).toBe(first)
  // Compactou: o prefixo já vai ser refeito.
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'a', toolUses: [] }] })
  expect((await guide($)) === first).toBe(false)
})

test('desligar o plugin no meio avisa uma vez; ligar depois manda a política no prompt', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  await guide($)
  await run($, 'off')
  await prompt($)
  expect(w.contexts[0][0].includes('no longer apply')).toBe(true)
  await prompt($)
  expect(w.contexts[1]).toBe(undefined)
})

const answered = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]
test('retomada sem registro: a política vai no prompt, porque o motor repete o system prompt antigo', AUTO, async ($: any, on: any) => {
  const w = engine(on, { rows: answered })
  await prompt($)
  expect(w.contexts[0][0].startsWith('# Response efficiency')).toBe(true)
  expect(await guide($)).toBe(undefined)
  await prompt($)
  expect(w.contexts[1]).toBe(undefined)
})

test('retomada com registro: mantém seção e nível escolhido, sem repetir aviso', AUTO, async ($: any, on: any) => {
  const w = engine(on, { rows: answered, stored: { guides: { s1: { guide: { section: 'auto', said: 'compact', stale: false }, level: 'compact' } } } })
  await prompt($)
  expect(w.contexts[0]).toBe(undefined)
  expect((await guide($))!.includes('Match depth')).toBe(true)
  expect(JSON.stringify(await run($, 'config')).includes('nível das respostas: compact')).toBe(true)
})

test('depois de compactar, prompt antes do system prompt novo não avisa em dobro', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  await guide($)
  await run($, 'respostas compact')
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'a', toolUses: [] }] })
  await prompt($)
  expect(w.contexts[0]).toBe(undefined)
  expect((await guide($))!.includes('Default depth: compact')).toBe(true)
})

test('permissão recusada vira bloqueio e some no próximo prompt', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.answer = () => ({ isError: true, result: 'x', text: 'This command requires approval' })
  for (let i = 0; i < 4; i++) expect((await bash($)).context).toBe(undefined)
  const props = { title: 'A', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} }
  const draw = async () => {
    const ui = await $.ui.mount({ plugin: 'model-autoswitch', surface: 'desktop', component: 'Pane', requestId: 'autoswitch-live', props })
    const t = JSON.stringify(await ui.drawn())
    await ui.unmount()
    return t
  }
  expect((await draw()).includes('Bash, chamada negada')).toBe(true)
  await prompt($)
  expect((await draw()).includes('bloqueios: nenhum')).toBe(true)
})

test('render de análise não fixa o nível', AUTO, async ($: any, on: any) => {
  engine(on)
  const before = await guide($, { traits: ['analysis'] })
  await run($, 'respostas compact')
  expect((await guide($)) === before).toBe(false)
})

test('chamada repetida: roda todas as vezes, avisa uma, e subagente conta à parte', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  const out = [] as any[]
  for (let i = 0; i < 4; i++) out.push(await bash($, { tool_use_id: 'u' + i }))
  expect(w.calls).toBe(4)
  expect(out.map(r => r.context?.length ?? 0)).toEqual([0, 0, 1, 0])
  expect(out[2].result.stdout).toBe('x')
  expect((await bash($, { agentId: 'a1' })).context).toBe(undefined)
})

test('o aviso acompanha a saída encurtada pelo filtro e a referência de releitura', { options: { mode: 'auto', dedupeReads: true } }, async ($: any, on: any) => {
  const w = engine(on)
  const noisy = Array.from({ length: 40 }, (_, i) => `/a/bem/longo/caminho/de/arquivo.ts:${i}:linha`).join('\n')
  w.answer = () => ({ ref: 1, result: { stdout: noisy, stderr: '', interrupted: false }, text: noisy, isReadOnly: true })
  let last: any
  for (let i = 0; i < 3; i++) last = await bash($, { command: 'grep -rn linha /a' })
  expect(last.result.stdout.length < noisy.length).toBe(true)
  expect(last.context.length).toBe(1)
})

test('estado estragado: a ferramenta roda uma vez e o resultado passa intacto', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.corrupt('work', { calls: 7, byTool: null })
  const r = await bash($)
  expect(w.calls).toBe(1)
  expect(r.result.stdout).toBe('x')
  expect(r.context).toBe(undefined)
})

test('contexto que outro plugin anexou é mantido', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.answer = () => ({ result: { stdout: 'x' }, text: 'x', isReadOnly: true, context: ['outro'] })
  let last: any
  for (let i = 0; i < 3; i++) last = await bash($)
  expect(last.context[0]).toBe('outro')
  expect(last.context.length).toBe(2)
})

test('/autoswitch respostas mostra custo, etapas não vazam para o relatório', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  await guide($)
  for await (const _ of $.turn.step({ turnId: 't', index: 0, model: w.model, messageCount: 1 })) void _
  await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'etapa sigilosa', status: 'in_progress', activeForm: 'x' }] })
  const text = JSON.stringify(await run($, 'respostas'))
  expect(text.includes('custo estimado das instruções: US$ 0.0000')).toBe(true)
  expect(text.includes('US$ 0.00000')).toBe(false)
  expect(JSON.stringify(await run($, 'report')).includes('sigilosa')).toBe(false)
  expect(JSON.stringify(await run($, 'respostas errado')).includes('Nada mudou')).toBe(true)
})
