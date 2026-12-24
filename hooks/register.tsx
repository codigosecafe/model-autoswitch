import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import {
  CLASSIFIER_LABELS,
  decideRead,
  switchRecord,
  decisionEvents,
  savePercent,
  statusLine,
  statsText,
  historyText,
  contextText,
  configText,
  reportMarkdown,
  isFullRead,
  readSig,
  remember,
  stubText,
  POLICIES,
  emptyDay,
  initialState,
  type DayLedger,
  type LiveEvent,
  type ReadMap,
  cacheStatus,
  coldSend,
  healthText,
  keepText,
  observeCache,
  warmTokens,
  type Policy,
  type PriceTable,
  DEFAULT_CONFIG,
  LEVELS,
  OPUS_OPTIONS,
  heavyWord,
  needsApproval,
  opusQuestion,
  withoutOpus,
  type OpusAnswer,
  TIERS,
  efficiencyText,
  isLevel,
  afterPrompt,
  decide,
  midTurnUpgrade,
  addStep,
  normalizeState,
  pluginSavedUsd,
  savedUsd,
  mergePrices,
  pricesForModel,
  usageCost,
  needsClassifier,
  onManualSwitch,
  tierOf,
  type Complexity,
  type Config,
  type Mode,
  type Rule,
  type State,
  type Tier,
} from '../core'
import { creditPause, hasRival, onActivity, onEnd, onIdle, onModelChange, onPrefixGone, recall, setMode, setPolicy, startKeep, type Pause } from './keepwarm'
import { PANE, onPaneClosed, openAtStart, openPane, renderPane, setAutoOpen } from './pane'
import { effective, emit, plainId, timeOf } from './state'
import { outputText, reduceOutput } from './output'
import { chargeGuide, clearBlock, composeGuide, efficiencyState, onCompacted, setLevel, takeNotice, watchCall } from './efficiency'

const LOG_MAX = 20
const CLASSIFIER_TIMEOUT_MS = 4000
/** Só o que a pessoa mandou decide o modelo; notificações, agendamentos e outros agentes seguem a rota atual. */
const HUMAN_ORIGINS = ['composer', 'bridge', 'sdk', 'unclassified']

/** Também declarados em ./state e ./keepwarm: o validador exige a declaração no arquivo que lê. */
const stateAtom = atom({ plugin: 'model-autoswitch', key: 'state' } as const, initialState())
const logAtom = atom({ plugin: 'model-autoswitch', key: 'log' } as const, [] as string[])
const eventsAtom = atom({ plugin: 'model-autoswitch', key: 'events' } as const, [] as LiveEvent[])
const readsAtom = atom({ plugin: 'model-autoswitch', key: 'reads' } as const, {} as ReadMap)
const modeAtom = atom({ plugin: 'model-autoswitch', key: 'mode' } as const, null as Mode | null)
const policyAtom = atom({ plugin: 'model-autoswitch', key: 'policy' } as const, null as Policy | null)
const opusAtom = atom({ plugin: 'model-autoswitch', key: 'opus' } as const, 'ask' as OpusAnswer)
const dayAtom = atom({ plugin: 'model-autoswitch', key: 'day' } as const, emptyDay() as DayLedger)

const asTier = (v: unknown, fallback: Tier): Tier =>
  typeof v === 'string' && (TIERS as readonly string[]).includes(v) ? (v as Tier) : fallback
const asMode = (v: unknown, fallback: Mode): Mode =>
  v === 'off' || v === 'dry-run' || v === 'auto' ? v : fallback
const asPolicy = (v: unknown): Policy | undefined => (POLICIES as readonly unknown[]).includes(v) ? (v as Policy) : undefined
const asNum = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback

/** Linhas "modelo[!]: regex" viram regras; linhas inválidas são ignoradas. */
function parseRules(text: unknown): Rule[] {
  if (typeof text !== 'string') return []
  const rules: Rule[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*(haiku|sonnet|opus)(!?)\s*:\s*(.+?)\s*$/i.exec(line)
    if (m) rules.push({ tier: m[1]!.toLowerCase() as Tier, strong: m[2] === '!', pattern: m[3]! })
  }
  return rules
}

function readConfig(o: Readonly<Record<string, unknown>>): Config {
  const d = DEFAULT_CONFIG
  return {
    mode: asMode(o.mode, d.mode),
    defaultTier: asTier(o.defaultModel, d.defaultTier),
    baselineTier: asTier(o.baselineModel, d.baselineTier),
    minTier: asTier(o.minModel, d.minTier),
    maxTier: asTier(o.maxModel, d.maxTier),
    contextLimit: asNum(o.contextLimit, d.contextLimit),
    cooldown: asNum(o.cooldown, d.cooldown),
    manualSilence: asNum(o.manualSilence, d.manualSilence),
    expectedTurns: asNum(o.expectedTurns, d.expectedTurns),
    haikuMaxContext: asNum(o.haikuMaxContext, d.haikuMaxContext),
    useClassifier: o.useClassifier === true,
    extraRules: parseRules(o.extraRules),
    dedupeReads: o.dedupeReads === true,
    confirmOpus: o.confirmOpus !== false,
    responseEfficiency: isLevel(o.responseEfficiency) ? o.responseEfficiency : d.responseEfficiency,
    statusLine: o.statusLine !== false,
    autoOpen: o.autoOpen === true,
    autoKeepwarm: asPolicy(o.autoKeepwarm) ?? d.autoKeepwarm,
    keepwarmDailyUsd: asNum(o.keepwarmDailyUsd, 0),
    keepwarmSessionUsd: asNum(o.keepwarmSessionUsd, 0),
    coldGuard: o.coldGuard === 'off' || o.coldGuard === 'ask' ? o.coldGuard : 'warn',
    coldGuardUsd: asNum(o.coldGuardUsd, d.coldGuardUsd ?? 1),
  }
}

export const register: Register = (on, options) => {
  const base = readConfig(options)
  const prices = mergePrices(typeof options.prices === 'string' ? options.prices : undefined)
  const filterOutput = options.filterOutput !== false

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'autoswitch',
      description: 'Troca automática de modelo para reduzir custo',
      argumentHint: '[on|off|dry-run|status|live [auto]|cache|output|respostas [nível]|keepwarm <política>]',
    })
    await $.tool.register({
      name: 'autoswitch',
      description: 'Use só a pedido do usuário para /autoswitch. live abre o painel.',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['status', 'on', 'off', 'dry-run', 'live', 'live auto', 'live manual', 'cache', 'output'] } },
      },
      isDeferred: false,
    })
    const r = await next(e)
    await startKeep($, base).catch(() => undefined)
    // Fora deste hook: o primeiro prompt não espera o painel.
    $.clock.after(0, () => { void openAtStart($, base).catch(() => undefined) })
    return r
  })

  on('session.end', async ($, e, next) => {
    await onEnd($, e.reason, e.sessionId).catch(() => undefined)
    const r = await next(e)
    // `/clear` e `/resume` zeram o estado sem novo session.start: repõe política, cache e preferências.
    if (e.reason === 'clear' || e.reason === 'resume') {
      $.clock.after(0, () => { void startKeep($, base).then(() => openAtStart($, base)).catch(() => undefined) })
    }
    return r
  }).catch(($, e, next) => next(e))

  // A troca vale por requisição: não toca no modelo da sessão nem no padrão salvo em settings.json.
  on('turn.step', async function* ($, e, next) {
    const key = JSON.stringify([e.agentId, e.turnId, e.index])
    let route: Tier | null = null
    let model: string | undefined
    let cacheWarm = e.index > 0
    let pause: Pause | undefined
    const sentAt = await timeOf($)
    if (!e.agentId) {
      try {
        const cfg = await effective($, base)
        model = await $.session.model()
        const state = normalizeState(await read($, stateAtom))
        if (e.index === 0 && !state.recentSteps.includes(key)) pause = await onActivity($).catch(() => undefined)
        // Uma mudança entre o envio e o passo também é uma escolha manual.
        if (cfg.mode === 'auto' && state.route && state.sessionModel === model &&
            state.route !== tierOf(e.model) && plainId(e.model) === plainId(model)) route = state.route
        if (!cacheWarm) {
          const prior = state.last && state.caches[state.last.tier]
          cacheWarm = pause && pause.pings > 0 ? pause.sentAt < pause.naturalExpiry
            : prior ? cacheStatus(prior, sentAt) === 'warm' : isWarm(await $.session.usage(), state)
        }
      } catch { route = null }
    }

    const r = yield* next(route ? { ...e, model: route } : e)
    const usage = r.usage
    if (!usage) return r
    // Nunca repetir next nem perder uma resposta por falha na telemetria.
    try {
      const used = tierOf(usage.model)
      const session = tierOf(model)
      const ttl = e.agentId ? undefined : await $.session.usage().then(u => u.promptCache?.ttl, () => undefined)
      const cause = !e.agentId && used ? await switchCause($, used) : ''
      let accepted = false
      await update($, stateAtom, raw => {
        const s = normalizeState(raw)
        accepted = !s.recentSteps.includes(key)
        if (!accepted) return s
        const before = { ...s, recentSteps: [...s.recentSteps.slice(-63), key] }
        if (!used) return {
          ...before, unpriced: s.unpriced + 1,
          ...(!e.agentId ? { last: null, route: null, resume: null } : {}),
        }
        const actual = pricesForModel(usage.model, used, prices)
        if (e.agentId) return {
          ...before, agentUsd: s.agentUsd + usageCost(usage, used, actual),
          agentTokens: s.agentTokens + usage.input_tokens + usage.output_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
        }
        const nextState = addStep(before, {
          usage, used, model: usage.model, sessionModel: model, session: session ?? used,
          baseline: base.baselineTier, cacheWarm, routed: route === used, isFirst: e.index === 0,
        }, prices)
        const moved = switchRecord(before, usage, used, sentAt, cause, actual)
        return { ...nextState, lastSwitch: moved ?? s.lastSwitch, caches: observeCache(s.caches, used, plainId(usage.model), usage, sentAt, ttl) }
      })
      if (!accepted || e.agentId) return r
      if (used) {
        const { input_tokens: i, cache_read_input_tokens: hit, cache_creation_input_tokens: w } = usage
        await chargeGuide($, used, i + hit + w, hit, pricesForModel(usage.model, used, prices)).catch(() => undefined)
      }
      const turn = (await read($, eventsAtom)).findLast(ev => ev.type.startsWith('MODEL_SWITCH_') || ev.type === 'MANUAL_OVERRIDE')
      const wanted = route ?? (turn?.type === 'MODEL_SWITCH_REQUESTED' ? turn.tier : undefined)
      if (wanted && (turn?.type === 'MODEL_SWITCH_REQUESTED' || (route && route !== used))) {
        const ok = used === wanted
        await emit($, [{ at: await timeOf($), type: ok ? 'MODEL_SWITCH_CONFIRMED' : 'MODEL_SWITCH_FAILED', origin: 'request',
          reason: ok ? (route ? 'requisição respondida pelo modelo da rota' : 'voltou ao modelo da sessão') : `respondeu ${used ?? 'modelo fora da faixa'}, não ${wanted}`,
          from: ok ? (turn?.from ?? session) : wanted, tier: used }])
        if (!ok) await update($, stateAtom, raw => countFallback(onManualSwitch(normalizeState(raw), base)))
      }
      if (pause && used && pause.entry?.model === plainId(usage.model)) {
        await creditPause($, pause, used, usage.cache_read_input_tokens, pricesForModel(usage.model, used, prices))
      }
    } catch { /* manter a resposta original */ }
    return r
  })

  // Modelo da rota falhou ou recusou: volta ao da sessão e para de mexer por um tempo.
  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      const before = normalizeState(await read($, stateAtom))
      if (e.reason === 'error' || e.reason === 'refusal') {
        await emit($, before.route ? [{ at: await timeOf($), type: 'MODEL_SWITCH_FAILED', origin: 'request', reason: `turno terminou com ${e.reason}; voltou ao modelo da sessão`, tier: before.route }] : [])
        await update($, stateAtom, s => {
          const n = normalizeState(s)
          return n.route ? countFallback(onManualSwitch(n, base)) : n
        })
      }
      // Economia só é registrada quando muda, para não lotar a atividade.
      const after = normalizeState(await read($, stateAtom))
      const last = (await read($, eventsAtom)).filter(ev => ev.type === 'SAVINGS_UPDATED').at(-1)
      const saved = Math.round(pluginSavedUsd(after) * 1e4) / 1e4
      if (after.turns > 0 && last?.metrics?.pluginUsd !== saved) {
        await emit($, [{ at: await timeOf($), type: 'SAVINGS_UPDATED', origin: 'usage', reason: 'fim do turno', metrics: { pluginUsd: saved, costUsd: after.costUsd } }])
      }
    }
    const r = await next(e)
    if (!e.agentId) await onIdle($, base, prices, !e.isAborted && e.reason !== 'error' && e.reason !== 'refusal').catch(() => undefined)
    return r
  }).catch(($, e, next) => next(e))

  // Compactação: o plugin só registra o que o motor reporta; não compacta sozinho.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId || e.trigger === 'precompute' || r.skip !== undefined) return r
    await onPrefixGone($, 'contexto compactado; aguardando a próxima resposta').catch(() => undefined)
    await update($, readsAtom, () => ({})).catch(() => undefined)
    await onCompacted($).catch(() => undefined)
    await update($, stateAtom, raw => { const s = normalizeState(raw); return { ...s, tally: { ...s.tally, compactions: s.tally.compactions + 1 } } }).catch(() => undefined)
    await emit($, [{ at: await timeOf($), type: 'CONTEXT_COMPACTED', origin: 'compaction', reason: `compactação (${e.trigger})` }]).catch(() => undefined)
    return r
  })

  // Linha de status do terminal: compõe com a sua; sem o plugin ou com statusLine desligado, nada muda.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (!base.statusLine) return next(e)
    const cfg = await effective($, base)
    const s = normalizeState(await read($, stateAtom))
    const line = statusLine({
      mode: cfg.mode,
      sessionTier: tierOf(s.sessionModel ?? undefined) ?? null,
      route: s.route,
      recommended: s.recommended,
      contextPct: s.window && s.last ? (100 * s.last.context) / s.window : null,
      cachePct: s.last?.cache ?? null,
      savePct: savePercent(pluginSavedUsd(s), s.sessionUsd + s.keep.avoidedUsd),
      ansi: true,
    })
    const text = e.props.text ? `${e.props.text}  ${line}` : line
    return next({ ...e, props: { ...e.props, text } } as any)
  }).catch(($, e, next) => next(e))

  // Um /model digitado pelo usuário vale: o plugin fica quieto por alguns prompts.
  on('command.run', { command: 'model' }, async ($, e, next) => {
    if (e.origin.kind !== 'plugin') {
      const cfg = await effective($, base)
      await update($, stateAtom, s => onManualSwitch(normalizeState(s), cfg))
      await onModelChange($)
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'autoswitch' }, async ($, e) => ({ text: await runAutoswitch($, base, prices, e.args, ATTENDED.includes(e.origin.kind), filterOutput) }))

  // Releitura completa e sem mudança vira referência, se a leitura anterior ainda está na conversa.
  // Desligado por padrão (opção dedupeReads). Não altera o prefixo: só o resultado novo.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    // O motor decide permissões, lê e valida o arquivo exatamente uma vez.
    const out: any = await next(e)
    if (!base.dedupeReads || e.agentId || !isFullRead(e) || typeof e.file_path !== 'string' ||
        out.deny || out.isError || !e.tool_use_id || out.result?.type !== 'text') return out
    const file = out.result.file
    if (!file || file.startLine !== 1 || !file.totalLines || file.numLines !== file.totalLines || typeof file.content !== 'string') return out
    try {
      if ((await effective($, base)).mode !== 'auto') return out
      const path = e.file_path
      const stub = stubText(path)
      if (file.content.length <= stub.length) return out
      const st = await $.fs.stat(path)
      if (!st || st.kind !== 'file') return out
      const sig = readSig(st)
      const prev = (await read($, readsAtom))[path]
      if (prev && prev.sig === sig && decideRead(prev, sig, await inConversation($, prev.id, file.content)) === 'stub') {
        const saved = Math.floor((file.content.length - stub.length) / 4)
        await update($, stateAtom, raw => {
          const s = normalizeState(raw)
          return { ...s, tally: { ...s.tally, stubs: s.tally.stubs + 1, stubTokens: s.tally.stubTokens + saved } }
        })
        const { ref: _, ...rest } = out
        return { ...rest, result: { ...out.result, file: { ...file, content: stub, numLines: 0 } } }
      }
      await update($, readsAtom, m => remember(m, path, { id: e.tool_use_id as string, sig, lines: file.totalLines }))
    } catch { /* sem evidência, entrega integral */ }
    return out
  })

  // Saída de comandos: o comando roda como veio; só o texto que entra na conversa encurta. Não altera o prefixo em cache.
  // Sem `.catch` que chame `next`: repetir `next` rodaria o comando duas vezes. `reduceOutput` não lança.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const out = await next(e)
    if (!filterOutput) return out
    const mode = await effective($, base).then(c => c.mode, () => 'off' as const)
    // O modelo de um subagente não é conhecido aqui: conta caracteres, sem US$.
    const tier = e.agentId ? undefined : await read($, stateAtom).then(s => normalizeState(s).last?.tier, () => undefined)
    return reduceOutput($, e.command, out, mode, tier, prices)
  })

  // Response Efficiency: uma seção fixa no fim do system prompt, a mesma em toda a conversa.
  on('prompt.compose', async ($, e, next) => composeGuide($, base, e, await next(e)))

  // Registrado depois de Read e Bash: vê o resultado original e o aviso segue com a saída encurtada.
  // Sem `.catch` que chame `next`: a ferramenta rodaria duas vezes. `watchCall` não lança.
  on('tool.call', async ($, e, next) => watchCall($, base, e, await next(e)))

  // Painel lateral: só lê o estado que o motor já grava; nada vai ao contexto.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => renderPane($, e, base, prices, filterOutput))

  on('ui.close', async ($, e, next) => {
    const r = await next(e)
    if (e.id === PANE) onPaneClosed(e.origin)
    return r
  }).catch(($, e, next) => next(e))

  // Mesma ação por ferramenta: serve onde o app não roteia o slash command do plugin (ex.: Desktop).
  on('tool.call', { tool: 'mcp__model-autoswitch__autoswitch' }, async ($, e) => {
    // Os argumentos vêm ao lado de `tool` no evento, não dentro de `input`.
    const { action } = e as { action?: unknown }
    // Autorizar gasto (política de cache) é só do usuário: pelo comando, pelo painel ou pela configuração.
    return { result: await runAutoswitch($, base, prices, typeof action === 'string' ? action : 'status', false, filterOutput) }
  })

  on('prompt.submit', async ($, e, next) => {
    // Só prompts digitados: nada de comandos, mensagens ocultas ou prompts de outros plugins.
    if (e.command || e.isMeta || !HUMAN_ORIGINS.includes(e.origin.kind)) return next(e)

    // Nível de respostas mudou no meio da conversa: avisa uma vez, só no prompt que de fato segue.
    const send = async () => {
      await clearBlock($).catch(() => undefined)
      const notice = await takeNotice($, base)
      return next(notice ? { ...e, context: [...(e.context ?? []), notice] } : e)
    }
    const cfg = await effective($, base)
    if (cfg.mode === 'off') return send()
    if (e.turnId) {
      if (cfg.mode === 'auto') await upgradeMidTurn($, e.text, cfg).catch(() => undefined)
      return next(e)
    }

    try {
      await recall($).catch(() => undefined)
      const model = await $.session.model()
      const session = tierOf(model)
      // O plugin nunca muda o modelo da sessão: se mudou, foi o usuário (/model, seletor, configuração).
      const before = normalizeState(await read($, stateAtom))
      const manual = before.sessionModel !== null && before.sessionModel !== model
      await update($, stateAtom, s => {
        const n = normalizeState(s)
        const changed = n.sessionModel !== null && n.sessionModel !== model
        return { ...(changed ? onManualSwitch(n, cfg) : n), sessionModel: model }
      })
      const at = await timeOf($)
      if (manual) await emit($, [{ at, type: 'MANUAL_OVERRIDE', origin: 'user', reason: 'modelo da sessão trocado fora do plugin', tier: session }])
      const state = normalizeState(await read($, stateAtom))
      const usage = await $.session.usage()

      let classified: Complexity | undefined
      let classifierFailed = false
      if (session && state.silenceLeft === 0 && needsClassifier(e.text, cfg)) {
        const before = usage.cost?.usd
        classified = await classify($, e.text)
        classifierFailed = classified === undefined
        const after = (await $.session.usage()).cost?.usd
        const delta = before !== undefined && after !== undefined ? after - before : 0
        const spent = Number.isFinite(delta) && delta > 0 ? delta : 0
        await update($, stateAtom, raw => {
          const s = normalizeState(raw)
          return { ...s, classifierUsd: s.classifierUsd + spent, unknownClassifications: s.unknownClassifications + (spent ? 0 : 1) }
        })
        await emit($, [{ at: await timeOf($), type: 'CLASSIFICATION_COMPLETED', origin: 'classifier', reason: classified ? `rótulo ${classified}` : 'classificador sem resposta', tier: session, metrics: spent ? { costUsd: spent } : undefined }])
      }

      if (classified !== undefined || classifierFailed) {
        const latest = normalizeState(await read($, stateAtom))
        if (latest.silenceLeft || latest.route !== state.route || (await effective($, base)).mode !== cfg.mode || (await $.session.model()) !== model) return send()
      }
      const current = session && cfg.mode === 'auto' ? (state.route ?? session) : session
      const now = await timeOf($)
      const input = {
        prompt: e.text,
        currentTier: current,
        sessionTier: session,
        contextTokens: usage.context.tokens ?? 0,
        cacheWarm: isWarm(usage, state) || (current !== undefined && cacheStatus(state.caches[current], now) === 'warm'),
        warm: Object.fromEntries(TIERS.map(t => [t, warmTokens(state.caches, t, now, t === session ? plainId(model) : undefined)])),
        cacheTtl: usage.promptCache?.ttl,
        classified,
        classifierFailed,
      }
      const rates = session ? pricesForModel(model, session, prices) : prices
      let d = decide(input, cfg, state, rates)
      if (d.shouldSwitch && current && needsApproval(d.target, session, cfg)) {
        const word = d.source === 'rule' && d.reason === 'hard reasoning keyword' ? heavyWord(e.text) : undefined
        const approved = await approveOpus($, opusQuestion(d, current, input.contextTokens, cfg, rates, word))
        // A pergunta pode demorar: se algo mudou nesse meio-tempo, o pedido segue como está.
        const latest = normalizeState(await read($, stateAtom))
        if (latest.silenceLeft !== state.silenceLeft || latest.route !== state.route || (await effective($, base)).mode !== cfg.mode || (await $.session.model()) !== model) return send()
        if (!approved) {
          const lower = decide(input, withoutOpus(cfg), state, rates)
          d = { ...lower, reason: `${lower.reason}; opus not approved` }
        }
      }

      const didSwitch = d.shouldSwitch
      const held = await guardColdSend($, cfg, state, usage, didSwitch ? d.target : undefined, now, prices, ATTENDED.includes(e.origin.kind)).catch(() => undefined)
      if (held) return { drop: held }
      if (didSwitch) {
        $.ui.toast(`autoswitch: ${current ?? '?'} → ${d.target} (${d.reason})`)
      } else if (d.wouldSwitch) {
        $.ui.status(`autoswitch dry-run: faria ${current ?? '?'} → ${d.target} (${d.reason})`)
      }
      if (cfg.mode === 'auto') {
        const now = didSwitch ? d.target : current
        // A linha de modelo do app segue mostrando o da sessão: o status diz qual roda de fato.
        $.ui.status(now && now !== session ? `autoswitch: rota ${now}` : undefined)
      } else if (!d.wouldSwitch) {
        $.ui.status(undefined)
      }

      const entry = `${didSwitch ? 'solicitou' : d.wouldSwitch ? 'faria' : 'manteve'} ${current ?? '?'} → ${d.target}: ${d.reason}`
      await update($, logAtom, l => [entry, ...l].slice(0, LOG_MAX))
      const ctxNow = usage.context.tokens ?? 0
      const evs = decisionEvents(d, current, at)
      if (ctxNow > cfg.contextLimit && (state.last?.context ?? 0) <= cfg.contextLimit) {
        evs.push({ at, type: 'CONTEXT_WARNING', origin: 'usage', reason: 'contexto passou do limite configurado', metrics: { context: ctxNow, limit: cfg.contextLimit } })
      }
      await emit($, evs)
      await update($, stateAtom, s => ({
        ...afterPrompt(normalizeState(s), e.text, d, didSwitch),
        ...(didSwitch ? { route: d.target === session ? null : d.target } : {}),
        recommended: d.shouldSwitch || d.wouldSwitch ? d.target : null,
        window: usage.context.window ?? null,
      }))
    } catch {
      // Qualquer falha do plugin nunca bloqueia o prompt do usuário.
    }
    return send()
  }).catch(($, e, next) => next(e))
}

/** A leitura ainda está na conversa enviada? Compactada, ela sai do contexto e não serve de referência. */
async function inConversation($: any, toolUseId: string, expected: string): Promise<boolean> {
  try {
    const rows = await $.session.messages({ as: 'api' })
    if (!Array.isArray(rows)) return false
    return rows.some((m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result' && b.tool_use_id === toolUseId &&
      !b.is_error && typeof b.content === 'string' &&
      (b.content === expected || b.content.replace(/^\\s*\\d+→/gm, '') === expected)))
  } catch {
    return false // sem leitura da conversa, não há referência: lê o arquivo
  }
}

/** Prompt no meio do turno: pode tirar a tarefa de um modelo leve demais, nunca o contrário. */
async function upgradeMidTurn($: any, text: string, cfg: Config): Promise<void> {
  const session = tierOf(await $.session.model())
  const { route } = normalizeState(await read($, stateAtom))
  let target: Tier | undefined
  await update($, stateAtom, s => {
    const n = normalizeState(s)
    const want = session && n.route ? midTurnUpgrade(text, n.route, session, cfg, n) : undefined
    // No meio do turno não dá para perguntar: vai até o Sonnet, a menos que a sessão já seja Opus.
    target = want && needsApproval(want, session, cfg) ? (n.route === 'haiku' ? 'sonnet' : undefined) : want
    return target ? { ...n, route: target === session ? null : target, resume: null, switches: n.switches + 1, tally: { ...n.tally, up: n.tally.up + 1 } } : n
  })
  if (target && route) await emit($, [{ at: await timeOf($), type: 'MODEL_SWITCH_REQUESTED', origin: 'decision', reason: 'pedido no meio do turno exige modelo mais forte', from: route, tier: target }])
}

/** Versão do Claude Code sem `promptCache`: depois da primeira resposta, supõe quente (não troca de graça). */
const isWarm = (u: { promptCache?: { isWarm: boolean } }, s: State): boolean => u.promptCache?.isWarm ?? s.last !== null

/** Rótulo do Haiku, ou undefined se falhou, demorou ou respondeu fora da lista. O texto é dado: só o rótulo volta. */
async function classify($: any, text: string): Promise<Complexity | undefined> {
  try {
    const label = await Promise.race([
      $.model.classify(text.slice(0, 1500), Object.keys(CLASSIFIER_LABELS), { model: 'haiku' }),
      $.clock.sleep(CLASSIFIER_TIMEOUT_MS),
    ])
    return typeof label === 'string' && Object.hasOwn(CLASSIFIER_LABELS, label) ? CLASSIFIER_LABELS[label] : undefined
  } catch {
    return undefined
  }
}

/** Por que a requisição saiu neste modelo: o pedido do plugin, se foi ele quem trocou por último. */
async function switchCause($: any, used: Tier): Promise<string> {
  const last = (await read($, eventsAtom)).filter(ev => ['MODEL_SWITCH_REQUESTED', 'MODEL_SWITCH_FAILED', 'MANUAL_OVERRIDE'].includes(ev.type)).at(-1)
  // Um pedido só explica a troca para o modelo que ele pediu; falha e escolha da pessoa explicam qualquer uma.
  return last && (last.type !== 'MODEL_SWITCH_REQUESTED' || last.tier === used) ? last.reason : 'modelo trocado fora do plugin'
}

const countFallback = (raw: State): State => { const s = normalizeState(raw); return { ...s, tally: { ...s.tally, fallbacks: s.tally.fallbacks + 1 } } }

/** Quem pode responder a uma pergunta; o resto segue sem ela. */
const ATTENDED = ['composer', 'bridge']

async function contextView($: any, base: Config, prices: PriceTable): Promise<string> {
  const s = normalizeState(await read($, stateAtom))
  const b = await $.session.usage({ breakdown: 'summary' }).then((u: any) => u.context.breakdown, () => undefined)
  return `${contextText(s, await effective($, base))}\n${healthText(b, s.last?.tier, prices)}`
}

/** Só um "sim" explícito sobe. Sem ninguém para responder, ou com a pergunta fechada, fica sem o Opus. */
async function approveOpus($: any, question: string): Promise<boolean> {
  if ((await read($, opusAtom)) === 'never') return false
  const answer = await $.ui.ask(question, { header: 'Opus', options: Object.values(OPUS_OPTIONS) }).catch(() => null)
  if (answer === OPUS_OPTIONS.never) await update($, opusAtom, () => 'never' as const)
  return answer === OPUS_OPTIONS.yes
}

/** Aviso ou pergunta antes de reescrever um cache expirado. Devolve o motivo só quando a pessoa escolheu não enviar. */
async function guardColdSend($: any, cfg: Config, state: State, usage: any, target: Tier | undefined, now: number, prices: PriceTable, attended: boolean): Promise<string | undefined> {
  const tier = state.last?.tier
  if (cfg.coldGuard === 'off' || !tier || usage.promptCache?.isWarm) return undefined
  const entry = state.caches[tier]
  const protectedTokens = target ? warmTokens(state.caches, target, now, target === tierOf(state.sessionModel ?? '') ? plainId(state.sessionModel!) : undefined) : 0
  const tokens = (usage.promptCache?.recacheTokens ?? entry?.tokens ?? 0) - protectedTokens
  const rates = !target || target === tier ? pricesForModel(entry?.model, tier, prices) : prices
  const cold = coldSend(entry, tokens, tier, target, now, cfg.coldGuardUsd ?? 1, rates)
  if (!cold || (await hasRival($))) return undefined
  const price = `US$ ${cold.rewriteUsd.toFixed(2)}`
  await emit($, [{ at: now, type: 'COLD_SEND', origin: 'cache', reason: cold.advice, tier: target ?? tier, metrics: { usd: cold.rewriteUsd } }])
  const text = `cache expirado: este envio reescreve o contexto por cerca de ${price} de lista (quente: US$ ${cold.warmUsd.toFixed(2)}); ${cold.advice}`
  if (cfg.coldGuard === 'ask' && attended) {
    const stay = 'Não enviar'
    const answer = await $.ui.ask(`${text}. Enviar?`, { header: 'Cache', options: [`Enviar (${price})`, stay] }).catch(() => null)
    return answer === stay ? 'autoswitch: não enviado. Mande de novo quando quiser, ou use /clear para começar sem esse contexto.' : undefined
  }
  $.ui.toast(`autoswitch: ${text}${(await read($, policyAtom)) === 'off' ? '. /autoswitch keepwarm adaptive evita parte desses casos' : ''}`)
  return undefined
}

/** Aplica o subcomando (se houver) e devolve o texto dele ou do status. */
async function runAutoswitch($: any, base: Config, prices: PriceTable, args: string, byUser: boolean, filterOutput: boolean): Promise<string> {
  const arg = args.trim().toLowerCase()
  // Visões só de leitura: não mudam o modo nem gravam nada.
  const views: Record<string, () => Promise<string>> = {
    stats: async () => statsText(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom)),
    estatisticas: async () => statsText(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom)),
    history: async () => historyText(await read($, eventsAtom)),
    historico: async () => historyText(await read($, eventsAtom)),
    context: async () => contextView($, base, prices),
    contexto: async () => contextView($, base, prices),
    config: async () => `${configText(await effective($, base))}\nredução da saída de comandos: ${filterOutput ? 'ligada' : 'desligada'}\nnível das respostas: ${(await efficiencyState($, base)).wanted}`,
    configuracao: async () => `${configText(await effective($, base))}\nredução da saída de comandos: ${filterOutput ? 'ligada' : 'desligada'}\nnível das respostas: ${(await efficiencyState($, base)).wanted}`,
    output: async () => outputText($, filterOutput, (await effective($, base)).mode),
    saida: async () => outputText($, filterOutput, (await effective($, base)).mode),
    report: async () => reportMarkdown(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom), Date.now()),
    relatorio: async () => reportMarkdown(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom), Date.now()),
  }
  if (Object.hasOwn(views, arg)) return views[arg]!()
  const s0 = normalizeState(await read($, stateAtom))
  const policy = (await read($, policyAtom)) ?? base.autoKeepwarm ?? 'off'
  if (arg === 'cache' || arg === 'keepwarm') {
    return keepText(s0, policy, await read($, dayAtom), await timeOf($), prices) + ((await hasRival($)) ? '\noutro plugin de keepwarm está ativo: o deste fica parado para não pagar em dobro' : '')
  }
  const [word, name, where] = arg.split(/\s+/)
  if (word === 'respostas' || word === 'efficiency') {
    if (name && name !== 'herdar' && name !== 'inherit' && !isLevel(name)) return `use: /autoswitch respostas <${LEVELS.join('|')}|herdar>. Nada mudou.`
    if (name) await setLevel($, isLevel(name) ? name : null)
    const { wanted, guide, work } = await efficiencyState($, base)
    return efficiencyText(wanted, (await effective($, base)).mode, guide, work)
  }
  if (word === 'keepwarm') {
    if (!byUser) return 'a política do AutoKeepwarm gasta tokens e só o usuário a muda: /autoswitch keepwarm <política> ou os botões do painel.'
    const project = where === 'projeto' || where === 'project'
    const wanted = name === 'herdar' || name === 'inherit' ? null : asPolicy(name)
    if (wanted === undefined || (where && !project) || (wanted === null && !project)) return `use: /autoswitch keepwarm <${POLICIES.join('|')}> [projeto], ou keepwarm herdar projeto. Nada mudou.`
    const now = await setPolicy($, base, prices, wanted, project ? 'project' : 'global')
    return `AutoKeepwarm: ${now}${project ? ' neste projeto' : ''}.${now === 'off' ? '' : ' Daqui em diante é automático.'}${now === 'off' && wanted !== 'off' && wanted !== null ? ' O plugin está em off: ligue o modo dry-run ou on para valer.' : ''}`
  }
  if (arg === 'live' || arg === 'painel') {
    return openPane($)
  }
  if (word === 'live' || word === 'painel') {
    if (name !== 'auto' && name !== 'manual') return 'use: /autoswitch live, ou live auto / live manual para abrir sozinho em toda sessão ou não. A aba Settings do painel tem o mesmo botão.'
    await setAutoOpen($, base, name === 'auto')
    return name === 'auto' ? `${await openPane($)} Daqui em diante ele abre sozinho em toda sessão.` : 'O painel só abre quando você pedir.'
  }
  const MODE_OF: Record<string, Mode> = { on: 'auto', auto: 'auto', off: 'off', 'dry-run': 'dry-run', dry: 'dry-run' }
  if (Object.hasOwn(MODE_OF, arg)) await setMode($, base, prices, MODE_OF[arg]!)

  const cfg = await effective($, base)
  const s: State = normalizeState(await read($, stateAtom))
  const log = await read($, logAtom)
  const lines = [
    `autoswitch: modo ${cfg.mode}, padrão ${cfg.defaultTier}, faixa ${cfg.minTier} a ${cfg.maxTier}`,
    `modelo em uso: ${s.last?.tier ?? 'sem confirmação'} (última resposta) · solicitado: ${s.route ?? s.sessionModel ?? 'sessão'}`,
    `subagentes à parte: US$ ${s.agentUsd.toFixed(4)} · sem preço: ${s.unpriced} passos e ${s.unknownClassifications} classificações`,
    `trocas: ${s.switches}, turnos medidos: ${s.turns} (haiku ${s.turnsByTier.haiku}, sonnet ${s.turnsByTier.sonnet}, opus ${s.turnsByTier.opus})`,
    `equivalente API: US$ ${s.costUsd.toFixed(2)} + classificador US$ ${s.classifierUsd.toFixed(4)} + manutenção US$ ${s.keep.usd.toFixed(4)}`,
    `efeito do plugin (contra manter o modelo da sessão): US$ ${pluginSavedUsd(s).toFixed(2)}`,
    `diferença para ${base.baselineTier} fixo: US$ ${savedUsd(s).toFixed(2)} (inclui a sua própria escolha de modelo)`,
    `previsto nas trocas: US$ ${s.estSavedUsd.toFixed(2)} (estimativa; negativo = subiu por qualidade)`,
    'preços de lista sobre os tokens reais; as comparações supõem os mesmos tokens no outro modelo',
    ...(log.length ? ['últimas decisões:', ...log.slice(0, 8).map((l: string) => `  ${l}`)] : []),
  ]
  return lines.join('\n')
}
