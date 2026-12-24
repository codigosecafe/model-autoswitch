import { expect, mock, test } from 'claude-code/testing'

// Integração do painel: motor simulado com relógio, armazenamento e janela de painéis.
const PANE = 'autoswitch-live'
const TABS = ['overview', 'routing', 'cache', 'context', 'tools', 'finops', 'settings']

function engine(on: any, o: { stored?: Record<string, unknown>; placed?: boolean; panes?: any[]; answers?: (asked: string) => string; failUsage?: boolean } = {}) {
  const w = { clock: mock.clock(on, { now: Date.UTC(2026, 11, 23, 12) }), opened: [] as any[], closed: [] as any[], panes: o.panes ?? ([] as any[]), stored: new Map<string, any>(), redraws: 0, breakdowns: 0, model: 'claude-opus-5-6', llm: 0, tokens: 100_000 }
  const spy = (name: string, ...rest: any[]) => {
    const hook = rest.pop()
    return on(name, ...rest, name !== 'store.set' ? hook : async (x: any, e: any, next: any) => { w.stored.set(e.key, e.value); return hook(x, e, next) })
  }
  mock.store(spy as any, { ...o.stored })
  const state = new Map<string, { value: unknown; version: number }>()
  const id = (e: any) => JSON.stringify([e.plugin, e.key])
  on('state.get', (_: any, e: any) => ({ value: state.get(id(e)) ?? { value: undefined, version: 0 } }))
  on('state.set', (_: any, e: any) => {
    const version = (state.get(id(e))?.version ?? 0) + 1
    state.set(id(e), { value: e.value, version })
    return { value: { isSet: true, version } }
  })
  on('session.model', () => ({ value: w.model }))
  on('session.id', () => ({ value: 's1' }))
  on('session.root', () => ({ value: '/projeto' }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_: any, e: any) => { if (e.reason === 'clear') state.clear(); return { sessionId: e.sessionId } })
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('command.list', () => ({ value: [] }))
  on('session.usage', (_: any, e: any) => {
    if (e.breakdown) {
      w.breakdowns++
      if (o.failUsage) throw new Error('sem composição')
    }
    const breakdown = e.breakdown ? { categories: [{ name: 'Messages', tokens: w.tokens }], messageBreakdown: { attachmentTokens: 0, toolCallsByType: [{ name: 'Bash', callTokens: 10, resultTokens: 30_000 }] } } : undefined
    return { value: { startedAt: 0, context: { window: 1_000_000, tokens: w.tokens, breakdown }, cost: { usd: 0 }, rateLimits: [], promptCache: { isWarm: true, ttl: '1h' } } }
  })
  on('model.classify', () => { w.llm++; return { value: 'write or change something' } })
  on('model.fork', () => { w.llm++; return { value: { isAnswered: false } } })
  on('model.complete', () => { w.llm++; return { value: { isAnswered: false } } })
  on('ui.open', (_: any, e: any) => { w.opened.push(e); return { value: o.placed === false ? { isPlaced: false, reason: 'precisa de 144 colunas' } : { isPlaced: true } } })
  on('ui.close', (_: any, e: any) => { w.closed.push(e); return { value: undefined } })
  on('ui.panes', () => ({ value: w.panes }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.invalidate', () => { w.redraws++; return { value: undefined } })
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('command.run', () => ({ text: '' }))
  on('tool.call', () => ({ result: 'motor' }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('turn.step', async function* (_: any, e: any) {
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: { model: o.answers ? o.answers(e.model) : e.model, input_tokens: 2, output_tokens: 100, cache_read_input_tokens: w.tokens, cache_creation_input_tokens: 500 } }
  })
  return w
}

const start = async ($: any, w: any) => { await $.session.start({ cwd: '/projeto', source: 'startup' }); await w.clock.settle() }
const turn = async ($: any, w: any, text = 'continue') => {
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  for await (const _ of $.turn.step({ turnId: 'turn' + (w.seq = (w.seq ?? 0) + 1), index: 0, model: w.model, messageCount: 1 })) void _
  await $.turn.complete({ turnId: 't', answer: 'ok' })
  await w.clock.settle()
}
const pane = (bodyColumns = 60, over = {}) => ({ title: 'Autoswitch', isFocused: false, bodyColumns, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {}, ...over })
const mount = ($: any, surface = 'terminal', props: any = pane()) => $.ui.mount({ plugin: 'model-autoswitch', surface, component: 'Pane', requestId: PANE, props })
const draw = async ($: any, surface?: string, props?: any) => { const ui = await mount($, surface, props); const out = JSON.stringify(await ui.drawn()); await ui.unmount(); return out }
const press = async ($: any, key: string, surface?: string, props?: any) => { const ui = await mount($, surface, props); await ui.press({ key }); await ui.unmount() }
const run = ($: any, args: string) => $.command.run({ command: 'autoswitch', args, origin: { kind: 'composer' } })

test('toda aba abre no terminal e no Desktop, sem chamada de modelo', async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  await turn($, w)
  const before = w.llm
  const mark: Record<string, string> = { overview: 'TURNOS POR MODELO', routing: 'DECISÃO ATUAL', cache: 'TOKENS DE ENTRADA', context: 'USO DA JANELA', tools: 'SAÍDA DE COMANDOS', finops: 'ECONOMIA POR ESTRATÉGIA', settings: 'AUTOKEEPWARM' }
  for (const surface of ['terminal', 'desktop']) for (const tab of TABS) {
    await press($, `tab-${tab}`, surface, pane(120))
    expect((await draw($, surface, pane(120))).includes(mark[tab]!)).toBe(true)
  }
  expect(w.llm).toBe(before)
})

test('andamento, repetições e respostas aparecem, e o nível muda pelo painel', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  const show = async (tab: string) => { await press($, `tab-${tab}`, 'desktop'); return draw($, 'desktop') }
  expect((await show('overview')).includes('ANDAMENTO')).toBe(true)
  expect((await show('tools')).includes('CHAMADAS DE FERRAMENTA')).toBe(true)
  expect((await show('finops')).includes('RESPOSTAS')).toBe(true)
  await show('settings')
  await press($, 'level-compact', 'desktop')
  expect((await draw($, 'desktop')).includes('● Compacto')).toBe(true)
  await press($, 'level-inherit', 'desktop')
  expect((await draw($, 'desktop')).includes('● Automático')).toBe(true)
})

test('abertura automática: desligada por padrão', async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  expect(w.opened.length).toBe(0)
})

test('ligada pela opção: abre sem pedir foco, e a escolha no painel vence', { options: { autoOpen: true } }, async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  expect(w.opened.length).toBe(1)
  expect('focus' in w.opened[0]).toBe(false)
  await press($, 'tab-settings')
  await press($, 'panel-auto')
  expect(w.stored.get('panel').auto).toBe(false)
  await start($, w)
  expect(w.opened.length).toBe(1)
})

test('mexer em outra preferência não congela a opção de abrir sozinho', async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  await press($, 'tab-finops')
  expect(w.stored.get('panel')).toEqual({ tab: 'finops' })
})

test('/autoswitch live auto liga para as próximas sessões, pelo comando e pela ferramenta (Desktop)', async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  await run($, 'live auto')
  expect(w.stored.get('panel').auto).toBe(true)
  expect(w.opened.length).toBe(1)
  const tool = (action: string) => $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action })
  await tool('live manual')
  expect(w.stored.get('panel').auto).toBe(false)
  await tool('live auto')
  expect(w.stored.get('panel').auto).toBe(true)
})

test('sem largura, o comando explica em vez de prometer', async ($: any, on: any) => {
  const w = engine(on, { placed: false })
  await start($, w)
  expect(JSON.stringify(await run($, 'live')).includes('144 colunas')).toBe(true)
})

test('painel já aberto não é reaberto', { options: { autoOpen: true } }, async ($: any, on: any) => {
  const w = engine(on, { panes: [{ id: PANE, isShown: true, isPlaced: true }] })
  await start($, w)
  expect(w.opened.length).toBe(0)
})

// O kit de testes não levanta o fechamento feito pela pessoa: esse caminho foi conferido no terminal real.
test('depois de /clear o painel volta com as preferências', { options: { autoOpen: true } }, async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  await press($, 'tab-finops')
  await $.session.end({ reason: 'clear', sessionId: 's1' })
  await w.clock.settle()
  expect(w.opened.length).toBe(2)
  expect((await draw($)).includes('ECONOMIA POR ESTRATÉGIA')).toBe(true)
})

test('sem lugar ao lado, o painel aberto sozinho sai da frente; o pedido fica', { options: { autoOpen: true } }, async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  const inline = pane(60, { placement: 'inline' })
  expect((await draw($, 'terminal', inline)).includes('AUTOSWITCH')).toBe(false)
  await w.clock.settle()
  expect(w.closed.length).toBe(1)
  await run($, 'live')
  expect((await draw($, 'terminal', inline)).includes('AUTOSWITCH')).toBe(true)
})

test('larguras de 24 a 200 colunas desenham e navegam', async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  for (const c of [24, 40, 60, 80, 200]) expect((await draw($, 'terminal', pane(c))).includes('AUTOSWITCH')).toBe(true)
  await press($, 'tab-next', 'terminal', pane(24))
  expect((await draw($, 'terminal', pane(24))).includes('Routing 2/7')).toBe(true)
  await press($, 'tab-prev', 'terminal', pane(24))
  expect((await draw($, 'terminal', pane(24))).includes('Overview 1/7')).toBe(true)
})

test('composição: só lida com a aba aberta, no máximo uma vez a cada 15 s', async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  await turn($, w)
  await w.clock.advance(60_000)
  expect(w.breakdowns).toBe(0) // painel fechado não lê nada
  await press($, 'tab-finops', 'desktop', pane(120))
  await w.clock.advance(60_000)
  const base = w.breakdowns
  await press($, 'tab-tools', 'desktop', pane(120))
  w.tokens = 200_000
  await turn($, w)
  const ui = await mount($, 'desktop', pane(120))
  await w.clock.settle()
  expect(w.breakdowns).toBe(base + 1)
  await ui.unmount()
  expect((await draw($, 'desktop', pane(120))).includes('Bash: 30 mil')).toBe(true)
  for (let i = 0; i < 6; i++) { w.tokens += 1000; await turn($, w); await draw($, 'desktop', pane(120)) }
  expect(w.breakdowns).toBe(base + 1)
  await w.clock.advance(16_000)
  expect(w.breakdowns).toBe(base + 2)
  await w.clock.advance(120_000)
  expect(w.breakdowns).toBe(base + 2)
})

test('falha ao ler a composição não derruba o painel nem repete em laço', async ($: any, on: any) => {
  const w = engine(on, { failUsage: true })
  await start($, w)
  await draw($)
  await w.clock.advance(120_000)
  expect(w.breakdowns).toBe(1)
  expect((await draw($)).includes('AUTOSWITCH')).toBe(true)
})

test('os ajustes mudam o mesmo estado que o comando', async ($: any, on: any) => {
  const w = engine(on)
  await start($, w)
  await press($, 'tab-settings')
  await press($, 'mode-auto')
  expect(JSON.stringify(await run($, 'status')).includes('modo auto')).toBe(true)
  await press($, 'mode-dry-run')
  expect(JSON.stringify(await run($, 'status')).includes('modo dry-run')).toBe(true)
  await press($, 'budget-1')
  expect(w.stored.get('keepwarm:budget')).toBe(1)
  await press($, 'panel-compact')
  expect(w.stored.get('panel').compact).toBe(true)
})

test('contagens: segura, sobe e desce conforme as decisões', { options: { mode: 'auto', useClassifier: false } }, async ($: any, on: any) => {
  const w = engine(on)
  w.tokens = 5000
  await start($, w)
  await turn($, w, 'git status')
  await press($, 'tab-routing', 'desktop', pane(120))
  const out = await draw($, 'desktop', pane(120))
  expect(out.includes('desceu 1')).toBe(true)
  expect(out.includes('pedido simples')).toBe(true)
})

test('ida e volta: as duas trocas aparecem como confirmadas, uma vez cada', { options: { mode: 'auto', useClassifier: false } }, async ($: any, on: any) => {
  const w = engine(on)
  w.tokens = 5000
  await start($, w)
  await turn($, w, 'git status')
  await turn($, w, 'continue')
  await turn($, w, 'continue')
  await press($, 'tab-routing', 'desktop', pane(120))
  const out = await draw($, 'desktop', pane(120))
  expect(out.split('troca confirmada').length - 1).toBe(2)
  expect(out.includes('troca confirmada haiku → opus')).toBe(true)
  expect(out.includes('recomendado: igual ao em uso')).toBe(true)
})

const step = async ($: any, w: any, index = 0) => { for await (const _ of $.turn.step({ turnId: index ? w.stepId : (w.stepId = 'step' + (w.seq = (w.seq ?? 0) + 1)), index, model: w.model, messageCount: 1 })) void _ }
const AUTO = { options: { mode: 'auto', useClassifier: false } }
const lastSwitch = async ($: any) => { await press($, 'tab-overview', 'desktop', pane(120)); return draw($, 'desktop', pane(120)) }

test('subida no meio do turno: o painel diz que foi o plugin e por quê', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.tokens = 5000
  await start($, w)
  await $.prompt.submit({ text: 'git status', wait: false, origin: { kind: 'composer' } })
  await step($, w)
  await $.prompt.submit({ text: 'debug the root cause of this race condition', wait: false, turnId: 't', origin: { kind: 'composer' } })
  await step($, w, 1)
  const out = await lastSwitch($)
  expect(out.includes('haiku → opus')).toBe(true)
  expect(out.includes('pedido no meio do turno')).toBe(true)
  expect(out.includes('fora do plugin')).toBe(false)
  await press($, 'tab-routing', 'desktop', pane(120))
  expect((await draw($, 'desktop', pane(120))).includes('subiu 1 · desceu 1')).toBe(true)
})

test('rota derrubada por erro ou por desligar o plugin: o motivo é esse', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.tokens = 5000
  await start($, w)
  await $.prompt.submit({ text: 'git status', wait: false, origin: { kind: 'composer' } })
  await step($, w)
  await $.turn.complete({ turnId: 't', answer: '', reason: 'error' })
  await step($, w)
  expect((await lastSwitch($)).includes('turno terminou com error')).toBe(true)
})

test('desligar o plugin com rota ativa explica a volta', AUTO, async ($: any, on: any) => {
  const w = engine(on)
  w.tokens = 5000
  await start($, w)
  await turn($, w, 'git status')
  await run($, 'off')
  await step($, w)
  expect((await lastSwitch($)).includes('você passou o autoswitch para off')).toBe(true)
})

test('outro modelo responde num turno longo: uma falha, não uma por requisição', AUTO, async ($: any, on: any) => {
  const w = engine(on, { answers: () => 'claude-sonnet-5-6' })
  w.tokens = 5000
  await start($, w)
  await $.prompt.submit({ text: 'git status', wait: false, origin: { kind: 'composer' } })
  for (let i = 0; i < 12; i++) await step($, w, i)
  await press($, 'tab-tools', 'desktop', pane(120))
  expect((await draw($, 'desktop', pane(120))).includes('rota que falhou: 1')).toBe(true)
})
