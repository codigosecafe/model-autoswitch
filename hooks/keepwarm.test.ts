import { expect, mock, test } from 'claude-code/testing'

// O motor simulado: relógio e armazenamento em memória, cache que só existe para o modelo que respondeu.
const MIN = 60_000
const T0 = Date.UTC(2026, 11, 23, 12)
const OPUS = 'claude-opus-5-6'
const HAIKU = 'claude-haiku-5-5'



type World = ReturnType<typeof engine>
function engine($: any, on: any, o: { stored?: Record<string, unknown>; tokens?: number; rival?: boolean; limits?: number[] } = {}) {
  const w = {
    clock: mock.clock(on, { now: T0 }), session: OPUS, id: 's1', asked: [] as string[], sent: [] as string[], asks: 0, answer: '' as string | null, toasts: [] as string[],
    tokens: o.tokens ?? 200_000, warmUntil: new Map<string, number>(), limits: o.limits ?? [], rival: o.rival ?? false,
    ping: null as null | ((e: any) => any), stored: new Map<string, any>(), conflicts: 0, redraws: 0,
  }
  // Guarda o que foi gravado e, a pedido, simula outra sessão gravando antes.
  const spy = (name: string, ...rest: any[]) => {
    const hook = rest.pop()
    return on(name, ...rest, name !== 'store.set' ? hook : async (x: any, e: any, next: any) => {
      if (w.conflicts > 0 && e.key.startsWith('day:')) { w.conflicts--; return { value: { isSet: false, version: 99 } } }
      const r = await hook(x, e, next)
      w.stored.set(e.key, e.value)
      return r
    })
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
  const usage = (model: string) => {
    const now = w.clock.now()
    const hit = (w.warmUntil.get(model) ?? 0) > now
    w.warmUntil.set(model, now + 60 * MIN)
    return { model, input_tokens: 3, output_tokens: 5, cache_read_input_tokens: hit ? w.tokens : 0, cache_creation_input_tokens: hit ? 4 : w.tokens }
  }
  on('session.model', () => ({ value: w.session }))
  on('session.id', () => ({ value: w.id }))
  on('session.root', () => ({ value: '/projeto' }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.end', (_: any, e: any) => ({ sessionId: e.sessionId }))
  on('command.register', () => ({ value: undefined }))
  on('tool.register', () => ({ value: undefined }))
  on('command.list', () => ({ value: w.rival ? [{ name: 'keepwarm' }] : [] }))
  on('session.usage', () => ({
    value: {
      startedAt: 0, context: { window: 1_000_000, tokens: w.tokens }, cost: { usd: 0 }, rateLimits: w.limits.map(percentUsed => ({ kind: 'five_hour', percentUsed })),
      promptCache: { isWarm: (w.warmUntil.get(w.session) ?? 0) > w.clock.now(), ttl: '1h' },
    },
  }))
  const reply = (kind: string, model: string, e: any) => {
    w.sent.push(`${kind}:${model}`)
    return { value: w.ping ? w.ping(e) : { isAnswered: true, text: 'warm', usage: usage(model) } }
  }
  on('model.fork', (_: any, e: any) => reply('fork', w.session, e))
  on('model.complete', (_: any, e: any) => reply('complete', e.model, e))
  on('model.classify', () => ({ value: 'write or change something' }))
  on('ui.toast', (_: any, e: any) => { w.toasts.push(JSON.stringify(e)); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  on('ui.invalidate', () => { w.redraws++; return { value: undefined } })
  on('ui.log', () => ({ value: undefined }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('session.compact', (_: any, e: any) => (e.trigger === 'vetoed' ? { skip: 'x' } : { messages: e.messages }))
  on('tool.call', (_: any, e: any) => {
    if (e.tool !== 'AskUserQuestion') return { result: 'motor' }
    w.asks++
    if (w.answer === null) return { deny: 'fechou' }
    const q = e.questions[0].question
    return { result: { questions: e.questions, answers: { [q]: w.answer } } }
  })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('turn.step', async function* (_: any, e: any) {
    w.asked.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: usage(e.model === 'haiku' ? HAIKU : e.model) }
  })
  return w
}

const act = ($: any, action: string) => $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action })
const text = async ($: any, action: string): Promise<string> => JSON.stringify(await act($, action))
const submit = ($: any, t = 'continue', over = {}) => $.prompt.submit({ text: t, wait: false, origin: { kind: 'composer' }, ...over })
const step = async ($: any, w: World, over = {}) => {
  for await (const _ of $.turn.step({ turnId: 't' + w.asked.length, index: 0, model: w.session, messageCount: 1, ...over })) void _
}
const done = ($: any, over = {}) => $.turn.complete({ turnId: 't', answer: 'ok', ...over })
const turn = async ($: any, w: World, t = 'continue') => { await submit($, t); await step($, w); await done($); await w.clock.settle() }
const start = ($: any) => $.session.start({ cwd: '/projeto', source: 'startup' })
/** Avança em passos, como o tempo passa de verdade. */
const wait = async (w: World, min: number) => { for (let i = 0; i < min; i += 10) await w.clock.advance(Math.min(10, min - i) * MIN) }
const day = (w: World) => w.stored.get([...w.stored.keys()].filter(k => k.startsWith('day:')).sort().at(-1) ?? '')

/** Troca de aba; o painel é remontado porque o estado simulado não pede redesenho. */
const tab = async (open: (surface: string) => Promise<any>, id: string) => {
  const ui = await open('desktop')
  await ui.press({ key: `tab-${id}` })
  await ui.unmount()
}

const ON = { options: { mode: 'dry-run', autoKeepwarm: 'continuity' } }

test('desligado por padrão: nenhuma pausa gasta token', { options: { mode: 'dry-run' } }, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 300)
  expect(w.sent.length).toBe(0)
  expect((await text($, 'cache')).includes('AutoKeepwarm: inativo')).toBe(true)
})

test('ligado: pinga perto do fim do prazo, para no orçamento e o cache expira', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 50)
  expect(w.sent.length).toBe(0)
  await wait(w, 10)
  expect(w.sent).toEqual([`fork:${OPUS}`])
  await wait(w, 60 * 72)
  // Pausa abandonada: há um fim, e ele vem muito antes de custar a reescrita.
  expect(w.sent.length > 0 && w.sent.length < 28).toBe(true)
  const total = w.sent.length
  await wait(w, 600)
  expect(w.sent.length).toBe(total)
})

test('retomada quente depois do prazo original credita a economia uma vez', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 70)
  await turn($, w)
  const t = await text($, 'history')
  expect(t.split('CACHE_RECOVERED').length - 1 + (t.split('reescrita evitada').length - 1) >= 1).toBe(true)
  const d = day(w)
  expect(d.avoidedUsd > 0 && d.keepUsd > 0 && d.avoidedUsd > d.keepUsd).toBe(true)
  expect(d.pings).toBe(1)
})

test('retomada antes do prazo não vira economia', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 56)
  expect(w.sent.length).toBe(1)
  await turn($, w)
  expect(day(w).avoidedUsd).toBe(0)
})

test('nunca pinga durante um turno em execução', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await submit($)
  await step($, w)
  await wait(w, 180)
  expect(w.sent.length).toBe(0)
  await done($, { isAborted: true })
  await w.clock.settle()
  await wait(w, 60)
  expect(w.sent.length <= 1).toBe(true)
})

test('com rota, o ping vai ao modelo da rota e não ao da sessão', { options: { mode: 'auto', autoKeepwarm: 'continuity' } }, async ($: any, on: any) => {
  const w = engine($, on, { tokens: 60_000 })
  await start($)
  await turn($, w, 'git status')
  expect(w.asked).toEqual(['haiku'])
  await wait(w, 60)
  expect(w.sent.every(s => s === `complete:${HAIKU}`)).toBe(true)
  expect(w.sent.length).toBe(1)
})

test('modelo trocado na pausa: não mantém o cache antigo', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  w.session = 'claude-sonnet-5-6'
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
})

test('ping que não acha o cache, ou falha, não é repetido', ON, async ($: any, on: any) => {
  const w = engine($, on)
  w.ping = () => ({ isAnswered: false, reason: 'api-error', status: 429 })
  await start($)
  await turn($, w)
  await wait(w, 600)
  expect(w.sent.length).toBe(1)
  expect((await text($, 'history')).includes('429')).toBe(true)
  // Falhou: a reserva volta ao orçamento e a vaga é liberada.
  const d = day(w)
  expect(Math.abs(d.keepUsd) < 1e-9).toBe(true)
  expect(Object.keys(d.holders).length).toBe(0)
})

test('plano perto do limite: não gasta', ON, async ($: any, on: any) => {
  const w = engine($, on, { limits: [95] })
  await start($)
  await turn($, w)
  await wait(w, 180)
  expect(w.sent.length).toBe(0)
  expect((await text($, 'cache')).includes('limite do plano')).toBe(true)
})

test('teto diário do usuário vale mesmo que o cálculo permita mais', { options: { ...ON.options, keepwarmDailyUsd: 0.0001 } }, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 180)
  expect(w.sent.length).toBe(0)
})

test('sessões simultâneas dividem as vagas do dia', { options: { ...ON.options, autoKeepwarm: 'economic' } }, async ($: any, on: any) => {
  const key = (() => { const d = new Date(T0); return `day:${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })()
  const w = engine($, on, { stored: { [key]: { holders: { outra: T0 + 24 * 60 * MIN } } } })
  await start($)
  await turn($, w)
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
  expect((await text($, 'cache')).includes('outras sessões')).toBe(true)
})

test('outro plugin de keepwarm ativo: este não paga em dobro', ON, async ($: any, on: any) => {
  const w = engine($, on, { rival: true })
  await start($)
  await turn($, w)
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
  expect((await text($, 'cache')).includes('outro plugin')).toBe(true)
})

test('sessão encerrada ou compactada não deixa ping agendado', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'resumo', toolUses: [] }] })
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
  await turn($, w)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1' })
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
})

test('modo off para tudo, mesmo com política autorizada', { options: { mode: 'off', autoKeepwarm: 'continuity' } }, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
})

test('a ferramenta do modelo não autoriza gasto', { options: { mode: 'dry-run' } }, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  expect((await text($, 'keepwarm continuity')).includes('só o usuário')).toBe(true)
  await turn($, w)
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
})

test('painel liga a política, lembra dela e mostra o motivo nos dois ambientes', { options: { mode: 'dry-run' } }, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  const open = (surface: string) => $.ui.mount({ plugin: 'model-autoswitch', surface, component: 'Pane', requestId: 'autoswitch-live', props: {} })
  await tab(open, 'settings')
  const first = await open('terminal')
  await first.press({ key: 'keepwarm-continuity' })
  await first.unmount()
  await tab(open, 'cache')
  for (const surface of ['terminal', 'desktop']) {
    const ui = await open(surface)
    const shown = JSON.stringify(await ui.drawn())
    for (const part of ['quente, expira em', 'ativo, continuidade', 'próxima ação', 'orçamento restante', 'economia líquida', 'preaquecimentos: 0']) expect(shown.includes(part)).toBe(true)
    await ui.unmount()
  }
  expect(w.stored.get('keepwarm:global')).toBe('continuity')
  await wait(w, 60)
  expect(w.sent.length).toBe(1)
})

test('preferência do projeto vence a global', { options: { mode: 'dry-run', autoKeepwarm: 'continuity' } }, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  const open = (surface: string) => $.ui.mount({ plugin: 'model-autoswitch', surface, component: 'Pane', requestId: 'autoswitch-live', props: {} })
  await tab(open, 'settings')
  const ui = await open('terminal')
  await ui.press({ key: 'keepwarm-scope' })
  await ui.press({ key: 'keepwarm-off' })
  await ui.unmount()
  await turn($, w)
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
  expect([...w.stored.keys()].some((k: string) => k.startsWith('keepwarm:project:') && !k.includes('projeto'))).toBe(true)
})

test('envio a frio: avisa o custo e envia', { options: { mode: 'dry-run' } }, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 120)
  const r = await submit($)
  expect(r.text).toBe('continue')
  expect(w.asks).toBe(0)
  expect(w.toasts.some(t => t.includes('cache expirado'))).toBe(true)
})

test('envio a frio com pergunta: só "Não enviar" segura o prompt, e nada muda no estado', { options: { mode: 'auto', coldGuard: 'ask' } }, async ($: any, on: any) => {
  const w = engine($, on, { tokens: 400_000 })
  await start($)
  await turn($, w)
  await wait(w, 120)
  w.answer = 'Não enviar'
  const before = await text($, 'status')
  const held = await submit($, 'git status')
  if (!('drop' in held)) throw new Error(JSON.stringify([held, w.asks, w.toasts]))
  expect('drop' in held).toBe(true)
  expect(await text($, 'status')).toBe(before)
  w.answer = null // fechou a pergunta
  expect((await submit($)).text).toBe('continue')
  expect(w.asks).toBe(2)
  // Sem ninguém para responder, não pergunta.
  expect((await submit($, 'continue', { origin: { kind: 'sdk' } })).text).toBe('continue')
  expect(w.asks).toBe(2)
})

test('disputa no livro do dia: refaz; sem conseguir reservar, não envia', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await wait(w, 50)
  w.conflicts = 3
  await wait(w, 10)
  expect(w.sent.length).toBe(1)
  w.conflicts = 1000
  await wait(w, 60)
  expect(w.sent.length).toBe(1)
})

test('/autoswitch status na pausa não cancela o ping; off e dry-run refazem o plano', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await act($, 'status')
  await wait(w, 60)
  expect(w.sent.length).toBe(1)
  await act($, 'off')
  await wait(w, 10)
  await act($, 'dry-run')
  await wait(w, 50)
  expect(w.sent.length).toBe(2)
})

test('comando ou botão no meio do turno não libera ping', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  await submit($)
  await step($, w)
  await act($, 'status')
  await act($, 'dry-run')
  const open = (surface: string) => $.ui.mount({ plugin: 'model-autoswitch', surface, component: 'Pane', requestId: 'autoswitch-live', props: {} })
  await tab(open, 'settings')
  const ui = await open('desktop')
  await ui.press({ key: 'keepwarm-continuity' })
  await ui.unmount()
  await wait(w, 120)
  expect(w.sent.length).toBe(0)
})

test('custo do turno entra no livro do dia mesmo com comando no meio', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await submit($)
  await step($, w)
  await act($, 'dry-run')
  await done($)
  await w.clock.settle()
  expect(day(w).costUsd > 0).toBe(true)
})

test('painel aberto: um redesenho por período, por mais que o estado mude', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w)
  const open = () => $.ui.mount({ plugin: 'model-autoswitch', surface: 'desktop', component: 'Pane', requestId: 'autoswitch-live', props: {} })
  await tab(open, 'cache')
  await w.clock.settle()
  w.redraws = 0
  for (let i = 0; i < 5; i++) await (await open()).unmount()
  const ui = await open()
  await w.clock.advance(31_000)
  expect(w.redraws).toBe(1)
  await ui.unmount()
})

test('conversa retomada em outro processo: o cache volta e o envio a frio é avisado', ON, async ($: any, on: any) => {
  const w = engine($, on, { stored: { sessions: { s1: { model: OPUS, tokens: 200_000, at: T0 - 3 * 60 * MIN, ttl: '1h', read: 0, write: 200_000 } } } })
  await start($)
  expect((await text($, 'cache')).includes('opus: expirado')).toBe(true)
  await wait(w, 60)
  expect(w.sent.length).toBe(0)
  await submit($)
  expect(w.toasts.some(t => t.includes('cache expirado'))).toBe(true)
})

test('fim do turno guarda só modelo, tamanho e hora da conversa', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await turn($, w, 'segredo do usuário')
  expect(Object.keys(w.stored.get('sessions').s1).sort()).toEqual(['at', 'model', 'read', 'tokens', 'ttl', 'write'])
  expect(JSON.stringify([...w.stored]).includes('segredo')).toBe(false)
})

test('sem sucesso falso por leitura residual de 10 tokens', ON, async ($: any, on: any) => {
  const w = engine($, on)
  w.ping = () => ({ isAnswered: true, usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 10, cache_creation_input_tokens: 0 } })
  await start($)
  await turn($, w)
  await wait(w, 180)
  expect(w.sent.length).toBe(1)
  expect(await text($, 'history')).toMatch(/CACHE_PING_FAILED/)
  expect(day(w).avoidedUsd).toBe(0)
})

test('conflitos esgotados no flush preservam delta para o próximo turno', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  w.conflicts = 25
  await turn($, w)
  await turn($, w)
  expect(day(w).costUsd > 1).toBe(true)
})

test('recusa não arma manutenção automática', ON, async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await step($, w)
  await done($, { reason: 'refusal' })
  await wait(w, 100)
  expect(w.sent.length).toBe(0)
})

test('outro plugin não autoriza manutenção por command.run', async ($: any, on: any) => {
  const w = engine($, on)
  await start($)
  await $.command.run({ command: 'autoswitch', args: 'keepwarm continuity', origin: { kind: 'plugin', name: 'other' } })
  expect(w.stored.has('keepwarm:global')).toBe(false)
})
