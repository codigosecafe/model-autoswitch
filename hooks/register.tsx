import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import {
  CLASSIFIER_LABELS,
  decideRead,
  panelModel,
  panelRows,
  appendEvent,
  cacheShare,
  decisionEvents,
  savePercent,
  statusLine,
  statsText,
  historyText,
  contextText,
  configText,
  reportMarkdown,
  type LiveEvent,
  isFullRead,
  readSig,
  remember,
  stubText,
  type ReadMap,
  DEFAULT_CONFIG,
  TIERS,
  afterPrompt,
  decide,
  midTurnUpgrade,
  addStep,
  initialState,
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

const LOG_MAX = 20
const CLASSIFIER_TIMEOUT_MS = 4000
/** Só o que a pessoa mandou decide o modelo; notificações, agendamentos e outros agentes seguem a rota atual. */
const HUMAN_ORIGINS = ['composer', 'bridge', 'sdk', 'unclassified']

const stateAtom = atom({ plugin: 'model-autoswitch', key: 'state' } as const, initialState())
const logAtom = atom({ plugin: 'model-autoswitch', key: 'log' } as const, [] as string[])
const eventsAtom = atom({ plugin: 'model-autoswitch', key: 'events' } as const, [] as LiveEvent[])
const readsAtom = atom({ plugin: 'model-autoswitch', key: 'reads' } as const, {} as ReadMap)
const modeAtom = atom({ plugin: 'model-autoswitch', key: 'mode' } as const, null as Mode | null)

const asTier = (v: unknown, fallback: Tier): Tier =>
  typeof v === 'string' && (TIERS as readonly string[]).includes(v) ? (v as Tier) : fallback
const asMode = (v: unknown, fallback: Mode): Mode =>
  v === 'off' || v === 'dry-run' || v === 'auto' ? v : fallback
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
  }
}

export const register: Register = (on, options) => {
  const base = readConfig(options)
  const prices = mergePrices(typeof options.prices === 'string' ? options.prices : undefined)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'autoswitch',
      description: 'Troca automática de modelo para reduzir custo',
      argumentHint: '[on|off|dry-run|status]',
    })
    await $.tool.register({
      name: 'autoswitch',
      description: 'Mostra o status do model-autoswitch ou muda o modo (on, off, dry-run). Use quando o usuário pedir /autoswitch.',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['status', 'on', 'off', 'dry-run'] } },
      },
      isDeferred: false,
    })
    return next(e)
  })

  // A troca vale por requisição: não toca no modelo da sessão nem no padrão salvo em settings.json.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e) // subagentes escolhem o próprio modelo

    const asked = tierOf(e.model)
    let route: Tier | null = null
    let session: Tier | undefined
    let cacheWarm = e.index > 0
    try {
      const cfg = await effective($, base)
      const model: string = await $.session.model()
      session = tierOf(model)
      const state = normalizeState(await read($, stateAtom))
      const saved = state.route
      // Modelo diferente do da sessão, até na mesma família = fallback do motor ou skill com modelo próprio: respeitar.
      if (cfg.mode === 'auto' && saved && saved !== asked && plainId(e.model) === plainId(model)) route = saved
      if (!cacheWarm) cacheWarm = isWarm(await $.session.usage(), state)
    } catch {
      route = null
    }

    const r = yield* next(route ? { ...e, model: route } : e)

    const used = tierOf(r.usage?.model)
    if (r.usage && used) {
      const usage = r.usage
      const isFirst = e.index === 0
      const routed = route !== null
      await update($, stateAtom, s =>
        addStep(normalizeState(s), { usage, used, session: session ?? used, baseline: base.baselineTier, cacheWarm, routed, isFirst }, prices),
      )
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
    return next(e)
  }).catch(($, e, next) => next(e))

  // Compactação: o plugin só registra o que o motor reporta; não compacta sozinho.
  on('session.compact', async ($, e, next) => {
    await emit($, [{ at: Date.now(), type: 'CONTEXT_COMPACTED', origin: 'compaction', reason: `compactação (${e.trigger})` }])
    return next(e)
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
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'autoswitch' }, async ($, e) => ({ text: await runAutoswitch($, base, e.args) }))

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

  // Painel lateral: só lê o estado que o motor já grava; nada é calculado aqui nem vai ao contexto.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const cfg = await effective($, base)
    const rows = panelRows(panelModel(normalizeState(await read($, stateAtom)), cfg.mode, cfg.baselineTier, await read($, eventsAtom)))
    return (
      <Box flexDirection="column">
        {rows.map(r => <Text dimColor={r.dim}>{r.text}</Text>)}
      </Box>
    )
  })

  on('tool.call', { tool: 'mcp__model-autoswitch__autoswitch' }, async ($, e) => {
    // Os argumentos vêm ao lado de `tool` no evento, não dentro de `input`.
    const { action } = e as { action?: unknown }
    return { result: await runAutoswitch($, base, typeof action === 'string' ? action : 'status') }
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
      const d = decide(
        {
          prompt: e.text,
          currentTier: current,
          sessionTier: session,
          contextTokens: usage.context.tokens ?? 0,
          cacheWarm: isWarm(usage, state),
          cacheTtl: usage.promptCache?.ttl,
          classified,
          classifierFailed,
        },
        cfg,
        state,
        prices,
      )

      const didSwitch = d.shouldSwitch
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

/** Configuração em vigor: o modo escolhido em /autoswitch vale sobre o da configuração. */
async function effective($: any, base: Config): Promise<Config> {
  const override = await read($, modeAtom)
  return override ? { ...base, mode: override } : base
}

/** Id sem o sufixo de janela (`claude-opus-4-6[1m]`). */
const plainId = (id: string): string => id.replace(/\[.*\]$/, '')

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

/** Registra só o que foi observado; nunca texto de prompt. */
const emit = ($: any, evs: LiveEvent[]) =>
  evs.length ? update($, eventsAtom, list => evs.reduce((l, ev) => appendEvent(l, ev), list)) : undefined

async function runAutoswitch($: any, base: Config, args: string): Promise<string> {
  const arg = args.trim().toLowerCase()
  // Visões só de leitura: não mudam o modo nem gravam nada.
  const views: Record<string, () => Promise<string>> = {
    stats: async () => statsText(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom)),
    estatisticas: async () => statsText(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom)),
    history: async () => historyText(await read($, eventsAtom)),
    historico: async () => historyText(await read($, eventsAtom)),
    context: async () => contextText(normalizeState(await read($, stateAtom)), await effective($, base)),
    contexto: async () => contextText(normalizeState(await read($, stateAtom)), await effective($, base)),
    config: async () => configText(await effective($, base)),
    configuracao: async () => configText(await effective($, base)),
    report: async () => reportMarkdown(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom), Date.now()),
    relatorio: async () => reportMarkdown(normalizeState(await read($, stateAtom)), await effective($, base), await read($, eventsAtom), Date.now()),
  }
  if (views[arg]) return views[arg]()
  if (arg === 'live' || arg === 'painel') {
    await $.ui.open({ id: PANE, title: 'Autoswitch' })
    return 'Painel Autoswitch aberto ao lado da conversa.'
  }
  if (arg === 'on' || arg === 'auto') await update($, modeAtom, () => 'auto')
  else if (arg === 'off') await update($, modeAtom, () => 'off')
  else if (arg === 'dry-run' || arg === 'dry') await update($, modeAtom, () => 'dry-run')

  const cfg = await effective($, base)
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
