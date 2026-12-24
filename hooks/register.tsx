import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import {
  CLASSIFIER_LABELS,
  decideRead,
  panelModel,
  panelRows,
  cacheShare,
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
  TIERS,
  afterPrompt,
  decide,
  midTurnUpgrade,
  addStep,
  normalizeState,
  pluginSavedUsd,
  savedUsd,
  mergePrices,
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
import { creditPause, hasRival, onActivity, onEnd, onIdle, onModelChange, onPrefixGone, recall, refresh, setPolicy, startKeep, type Pause } from './keepwarm'
import { effective, emit, plainId, timeOf } from './state'
import { outputText, outputView, reduceOutput } from './output'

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
const dayAtom = atom({ plugin: 'model-autoswitch', key: 'day' } as const, emptyDay() as DayLedger)
/** Onde os botões do painel gravam a política. */
const scopeAtom = atom({ plugin: 'model-autoswitch', key: 'scope' } as const, 'global' as 'global' | 'project')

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
    useClassifier: o.useClassifier !== false,
    extraRules: parseRules(o.extraRules),
    dedupeReads: o.dedupeReads === true,
    statusLine: o.statusLine !== false,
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
      argumentHint: '[on|off|dry-run|status|live|cache|output|keepwarm <política>]',
    })
    await $.tool.register({
      name: 'autoswitch',
      description: 'Mostra o status do model-autoswitch ou muda o modo (on, off, dry-run); live abre o painel e cache mostra o estado do cache. Use quando o usuário pedir /autoswitch.',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['status', 'on', 'off', 'dry-run', 'live', 'cache', 'output'] } },
      },
      isDeferred: false,
    })
    const r = await next(e)
    await startKeep($, base).catch(() => undefined)
    return r
  })

  on('session.end', async ($, e, next) => {
    await onEnd($, e.reason, e.sessionId).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))


  // A troca vale por requisição: não toca no modelo da sessão nem no padrão salvo em settings.json.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e) // subagentes escolhem o próprio modelo

    const asked = tierOf(e.model)
    let route: Tier | null = null
    let session: Tier | undefined
    let cacheWarm = e.index > 0
    let pause: Pause | undefined
    if (e.index === 0) pause = await onActivity($).catch(() => undefined)
    const sentAt: number = pause?.sentAt ?? (await timeOf($))
    try {
      const cfg = await effective($, base)
      const model: string = await $.session.model()
      session = tierOf(model)
      const state = normalizeState(await read($, stateAtom))
      const saved = state.route
      // Modelo diferente do da sessão, até na mesma família = fallback do motor ou skill com modelo próprio: respeitar.
      if (cfg.mode === 'auto' && saved && saved !== asked && plainId(e.model) === plainId(model)) route = saved
      // Quente só por causa dos pings não conta: sem o plugin, esta requisição reescreveria o contexto.
      if (!cacheWarm) cacheWarm = pause && pause.pings > 0 ? pause.sentAt < pause.naturalExpiry : isWarm(await $.session.usage(), state)
    } catch {
      route = null
    }

    const r = yield* next(route ? { ...e, model: route } : e)

    const used = tierOf(r.usage?.model)
    if (r.usage && used) {
      const usage = r.usage
      const isFirst = e.index === 0
      const routed = route !== null
      const ttl = (await $.session.usage()).promptCache?.ttl
      await update($, stateAtom, raw => {
        const s = addStep(normalizeState(raw), { usage, used, session: session ?? used, baseline: base.baselineTier, cacheWarm, routed, isFirst }, prices)
        return { ...s, caches: observeCache(s.caches, used, plainId(usage.model), usage, sentAt, ttl) }
      })
      if (pause) await creditPause($, pause, used, usage.cache_read_input_tokens, prices).catch(() => undefined)
      // Confirmada só quando a requisição roda com o modelo da rota; falha quando outro modelo respondeu.
      if (route !== null && (e.index === 0 || used !== route)) {
        const ok = used === route
        await emit($, [{ at: Date.now(), type: ok ? 'MODEL_SWITCH_CONFIRMED' : 'MODEL_SWITCH_FAILED', origin: 'request', reason: ok ? 'requisição respondida pelo modelo da rota' : `respondeu ${used}, não ${route}`, from: session, tier: used }])
      }
    }
    return r
  })

  // Modelo da rota falhou ou recusou: volta ao da sessão e para de mexer por um tempo.
  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) {
      const before = normalizeState(await read($, stateAtom))
      if (e.reason === 'error' || e.reason === 'refusal') {
        await emit($, before.route ? [{ at: Date.now(), type: 'MODEL_SWITCH_FAILED', origin: 'request', reason: `turno terminou com ${e.reason}; voltou ao modelo da sessão`, tier: before.route }] : [])
        await update($, stateAtom, s => {
          const n = normalizeState(s)
          return n.route ? onManualSwitch(n, base) : n
        })
      }
      // Economia só é registrada quando muda, para não lotar a atividade.
      const after = normalizeState(await read($, stateAtom))
      const last = (await read($, eventsAtom)).filter(ev => ev.type === 'SAVINGS_UPDATED').at(-1)
      const saved = Math.round(pluginSavedUsd(after) * 1e4) / 1e4
      if (after.turns > 0 && last?.metrics?.pluginUsd !== saved) {
        await emit($, [{ at: Date.now(), type: 'SAVINGS_UPDATED', origin: 'usage', reason: 'fim do turno', metrics: { pluginUsd: saved, costUsd: after.costUsd } }])
      }
    }
    const r = await next(e)
    if (!e.agentId) await onIdle($, base, prices).catch(() => undefined)
    return r
  }).catch(($, e, next) => next(e))

  // Compactação: o plugin só registra o que o motor reporta; não compacta sozinho.
  on('session.compact', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId || e.trigger === 'precompute' || r.skip !== undefined) return r
    await emit($, [{ at: Date.now(), type: 'CONTEXT_COMPACTED', origin: 'compaction', reason: `compactação (${e.trigger})` }])
    await onPrefixGone($, 'contexto compactado; aguardando a próxima resposta')
    return r
  }).catch(($, e, next) => next(e))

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
      savePct: savePercent(pluginSavedUsd(s), s.sessionUsd),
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

  on('command.run', { command: 'autoswitch' }, async ($, e) => ({ text: await runAutoswitch($, base, prices, e.args, true, filterOutput) }))

  // Mesma ação por ferramenta: serve onde o app não roteia o slash command do plugin (ex.: Desktop).
  // Releitura completa e sem mudança vira referência, se a leitura anterior ainda está na conversa.
  // Desligado por padrão (opção dedupeReads). Não altera o prefixo: só o resultado novo.
  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    if (!base.dedupeReads || !isFullRead(e) || typeof e.file_path !== 'string') return next(e)
    const path = e.file_path
    const st = await $.fs.stat(path).catch(() => undefined)
    if (!st || st.kind !== 'file') return next(e)
    const sig = readSig(st)
    const prev = (await read($, readsAtom))[path]
    if (prev && decideRead(prev, sig, await inConversation($, prev.id)) === 'stub') {
      return { result: { type: 'text', file: { filePath: path, content: stubText(path), numLines: 0, startLine: 1, totalLines: prev.lines } } } as any
    }
    const out: any = await next(e)
    if (!out.deny && !out.isError && e.tool_use_id && out.result?.type === 'text') {
      const lines = out.result.file?.totalLines ?? 0
      await update($, readsAtom, m => remember(m, path, { id: e.tool_use_id as string, sig, lines }))
    }
    return out
  }).catch(($, e, next) => next(e))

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

  // Painel lateral: só lê o estado que o motor já grava; nada é calculado aqui nem vai ao contexto.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const cfg = await effective($, base)
    const now = await timeOf($)
    const policy = (await read($, policyAtom)) ?? base.autoKeepwarm ?? 'off'
    const scope = await read($, scopeAtom)
    const model = panelModel(normalizeState(await read($, stateAtom)), cfg.mode, cfg.baselineTier, await read($, eventsAtom), { now, policy, prices, day: await read($, dayAtom) })
    // Só o painel aberto se redesenha para a contagem regressiva: fechado, ninguém pede o próximo.
    // Um só temporizador: cada redesenho substitui o anterior.
    paneTimer?.cancel()
    paneTimer = $.clock.after(PANE_REFRESH_MS, () => { paneTimer = null; $.ui.invalidate('ui.render') })
    const out = await outputView($, filterOutput, cfg.mode)
    return (
      <Box flexDirection="column">
        {panelRows(model).map(r => <Text dimColor={r.dim}>{r.text}</Text>)}
        <Text> </Text>
        {out.map(r => <Text dimColor={r.dim}>{r.text}</Text>)}
        <Text> </Text>
        <Text>AUTOKEEPWARM: escolha a política ({scope === 'global' ? 'todas as sessões' : 'só este projeto'})</Text>
        <Box flexDirection="row" gap={1}>
          {POLICIES.map(p => (
            <Button key={`keepwarm-${p}`} label={`${p === policy ? '● ' : ''}${POLICY_LABEL[p]}`} onPress={async () => { await setPolicy($, base, prices, p, await read($, scopeAtom)) }} />
          ))}
        </Box>
        <Button key="keepwarm-scope" label={scope === 'global' ? 'aplicar só a este projeto' : 'aplicar a todas as sessões'} onPress={() => update($, scopeAtom, s => (s === 'global' ? 'project' : 'global'))} />
        {scope === 'project' ? <Button key="keepwarm-inherit" label="usar a preferência global aqui" onPress={async () => { await setPolicy($, base, prices, null, 'project') }} /> : null}
      </Box>
    )
  })

  on('tool.call', { tool: 'mcp__model-autoswitch__autoswitch' }, async ($, e) => {
    // Os argumentos vêm ao lado de `tool` no evento, não dentro de `input`.
    const { action } = e as { action?: unknown }
    // Autorizar gasto (política de cache) é só do usuário: pelo comando, pelo painel ou pela configuração.
    return { result: await runAutoswitch($, base, prices, typeof action === 'string' ? action : 'status', false, filterOutput) }
  })

  on('prompt.submit', async ($, e, next) => {
    // Só prompts digitados: nada de comandos, mensagens ocultas ou prompts de outros plugins.
    if (e.command || e.isMeta || !HUMAN_ORIGINS.includes(e.origin.kind)) return next(e)

    const cfg = await effective($, base)
    if (cfg.mode === 'off') return next(e)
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
      const at = Date.now()
      if (manual) await emit($, [{ at, type: 'MANUAL_OVERRIDE', origin: 'user', reason: 'modelo da sessão trocado fora do plugin', tier: session }])
      const state = normalizeState(await read($, stateAtom))
      const usage = await $.session.usage()

      let classified: Complexity | undefined
      let classifierFailed = false
      if (session && state.silenceLeft === 0 && needsClassifier(e.text, cfg)) {
        const before = usage.cost?.usd ?? 0
        classified = await classify($, e.text)
        classifierFailed = classified === undefined
        const spent = Math.max(0, ((await $.session.usage()).cost?.usd ?? before) - before)
        await update($, stateAtom, s => ({ ...normalizeState(s), classifierUsd: normalizeState(s).classifierUsd + spent }))
        await emit($, [{ at: Date.now(), type: 'CLASSIFICATION_COMPLETED', origin: 'classifier', reason: classified ? `rótulo ${classified}` : 'classificador sem resposta', tier: session, metrics: { costUsd: spent } }])
      }

      const current = session && cfg.mode === 'auto' ? (state.route ?? session) : session
      const now = await timeOf($)
      const d = decide(
        {
          prompt: e.text,
          currentTier: current,
          sessionTier: session,
          contextTokens: usage.context.tokens ?? 0,
          cacheWarm: isWarm(usage, state) || (current !== undefined && cacheStatus(state.caches[current], now) === 'warm'),
          warm: Object.fromEntries(TIERS.map(t => [t, warmTokens(state.caches, t, now, t === session ? plainId(model) : undefined)])),
          cacheTtl: usage.promptCache?.ttl,
          classified,
          classifierFailed,
        },
        cfg,
        state,
        prices,
      )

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
        $.ui.status(now && now !== session ? `autoswitch: usando ${now}` : undefined)
      } else if (!d.wouldSwitch) {
        $.ui.status(undefined)
      }

      const entry = `${didSwitch ? 'trocou' : d.wouldSwitch ? 'faria' : 'manteve'} ${current ?? '?'} → ${d.target}: ${d.reason}`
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
    return next(e)
  }).catch(($, e, next) => next(e))
}

/** A leitura ainda está na conversa enviada? Compactada, ela sai do contexto e não serve de referência. */
async function inConversation($: any, toolUseId: string): Promise<boolean> {
  try {
    const rows = await $.session.messages({ as: 'api' })
    if (!Array.isArray(rows)) return false
    return rows.some((m: any) => Array.isArray(m.content) && m.content.some((b: any) => b.type === 'tool_result' && b.tool_use_id === toolUseId))
  } catch {
    return false // sem leitura da conversa, não há referência: lê o arquivo
  }
}

/** Prompt no meio do turno: pode tirar a tarefa de um modelo leve demais, nunca o contrário. */
async function upgradeMidTurn($: any, text: string, cfg: Config): Promise<void> {
  const session = tierOf(await $.session.model())
  await update($, stateAtom, s => {
    const n = normalizeState(s)
    const target = session && n.route && midTurnUpgrade(text, n.route, session, cfg, n)
    return target ? { ...n, route: target === session ? null : target, resume: null, switches: n.switches + 1 } : n
  })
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
    return typeof label === 'string' ? CLASSIFIER_LABELS[label] : undefined
  } catch {
    return undefined
  }
}

/** Aplica on/off/dry-run (se pedido) e devolve o texto de status. */
/** Id do painel lateral; um painel por id. */
const PANE = 'autoswitch-live'

const PANE_REFRESH_MS = 30_000
let paneTimer: { cancel: () => void } | null = null
const POLICY_LABEL: Record<Policy, string> = { off: 'Desligado', adaptive: 'Adaptativo (recomendado)', economic: 'Econômico', continuity: 'Continuidade' }
/** Quem pode responder a uma pergunta; o resto segue sem ela. */
const ATTENDED = ['composer', 'bridge']

async function contextView($: any, base: Config, prices: PriceTable): Promise<string> {
  const s = normalizeState(await read($, stateAtom))
  const b = await $.session.usage({ breakdown: 'summary' }).then((u: any) => u.context.breakdown, () => undefined)
  return `${contextText(s, await effective($, base))}\n${healthText(b, s.last?.tier, prices)}`
}

/** Aviso ou pergunta antes de reescrever um cache expirado. Devolve o motivo só quando a pessoa escolheu não enviar. */
async function guardColdSend($: any, cfg: Config, state: State, usage: any, target: Tier | undefined, now: number, prices: PriceTable, attended: boolean): Promise<string | undefined> {
  const tier = state.last?.tier
  if (cfg.coldGuard === 'off' || !tier || usage.promptCache?.isWarm) return undefined
  const entry = state.caches[tier]
  const cold = coldSend(entry, usage.promptCache?.recacheTokens ?? entry?.tokens ?? 0, tier, target, now, cfg.coldGuardUsd ?? 1, prices)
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
    config: async () => `${configText(await effective($, base))}\nredução da saída de comandos: ${filterOutput ? 'ligada' : 'desligada'}`,
    configuracao: async () => `${configText(await effective($, base))}\nredução da saída de comandos: ${filterOutput ? 'ligada' : 'desligada'}`,
    output: async () => outputText($, filterOutput, (await effective($, base)).mode),
    saida: async () => outputText($, filterOutput, (await effective($, base)).mode),
    report: async () => reportMarkdown(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom), Date.now()),
    relatorio: async () => reportMarkdown(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom), Date.now()),
  }
  if (views[arg]) return views[arg]()
  const s0 = normalizeState(await read($, stateAtom))
  const policy = (await read($, policyAtom)) ?? base.autoKeepwarm ?? 'off'
  if (arg === 'cache' || arg === 'keepwarm') {
    return keepText(s0, policy, await read($, dayAtom), await timeOf($), prices) + ((await hasRival($)) ? '\noutro plugin de keepwarm está ativo: o deste fica parado para não pagar em dobro' : '')
  }
  const [word, name, where] = arg.split(/\s+/)
  if (word === 'keepwarm') {
    if (!byUser) return 'a política do AutoKeepwarm gasta tokens e só o usuário a muda: /autoswitch keepwarm <política> ou os botões do painel.'
    const project = where === 'projeto' || where === 'project'
    const wanted = name === 'herdar' || name === 'inherit' ? null : asPolicy(name)
    if (wanted === undefined || (where && !project) || (wanted === null && !project)) return `use: /autoswitch keepwarm <${POLICIES.join('|')}> [projeto], ou keepwarm herdar projeto. Nada mudou.`
    const now = await setPolicy($, base, prices, wanted, project ? 'project' : 'global')
    return `AutoKeepwarm: ${now}${project ? ' neste projeto' : ''}.${now === 'off' ? '' : ' Daqui em diante é automático.'}${now === 'off' && wanted !== 'off' && wanted !== null ? ' O plugin está em off: ligue o modo dry-run ou on para valer.' : ''}`
  }
  if (arg === 'live' || arg === 'painel') {
    await $.ui.open({ id: PANE, title: 'Autoswitch' })
    return 'Painel Autoswitch aberto ao lado da conversa.'
  }
  if (arg === 'on' || arg === 'auto') await update($, modeAtom, () => 'auto')
  else if (arg === 'off') await update($, modeAtom, () => 'off')
  else if (arg === 'dry-run' || arg === 'dry') await update($, modeAtom, () => 'dry-run')

  const cfg = await effective($, base)
  if (['on', 'auto', 'off', 'dry-run', 'dry'].includes(arg)) await refresh($, base, prices).catch(() => undefined)
  // Fora do auto não há rota: religar depois começa do modelo da sessão.
  if (cfg.mode !== 'auto') {
    await update($, stateAtom, s => ({ ...normalizeState(s), route: null, resume: null }))
    $.ui.status(undefined)
  }
  const s: State = normalizeState(await read($, stateAtom))
  const log = await read($, logAtom)
  const lines = [
    `autoswitch: modo ${cfg.mode}, padrão ${cfg.defaultTier}, faixa ${cfg.minTier} a ${cfg.maxTier}`,
    `modelo em uso: ${s.route ? `${s.route} (rota do plugin; a sessão segue com o seu)` : 'o da sessão'}`,
    `trocas: ${s.switches}, turnos medidos: ${s.turns} (haiku ${s.turnsByTier.haiku}, sonnet ${s.turnsByTier.sonnet}, opus ${s.turnsByTier.opus})`,
    `custo real: US$ ${s.costUsd.toFixed(2)} + classificador US$ ${s.classifierUsd.toFixed(4)}`,
    `efeito do plugin (contra manter o modelo da sessão): US$ ${pluginSavedUsd(s).toFixed(2)}`,
    `diferença para ${base.baselineTier} fixo: US$ ${savedUsd(s).toFixed(2)} (inclui a sua própria escolha de modelo)`,
    `previsto nas trocas: US$ ${s.estSavedUsd.toFixed(2)} (estimativa; negativo = subiu por qualidade)`,
    'preços de lista sobre os tokens reais; as comparações supõem os mesmos tokens no outro modelo',
    ...(log.length ? ['últimas decisões:', ...log.slice(0, 8).map((l: string) => `  ${l}`)] : []),
  ]
  return lines.join('\n')
}
