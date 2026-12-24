// AutoKeepwarm: observa pausas, decide com core/cache.ts e mantém o cache só quando compensa.
// Adaptado de cache-tax (MIT, (c) 2026 Karan Bansal): um ping por vez, resposta descartada se a conversa andou,
// parada quando o recibo não é quente. Ver THIRD_PARTY_NOTICES.md. Não depende daquele plugin.
import { atom, read, update } from 'claude-code'
import {
  POLICIES, addPause, avoidedUsd, cacheStatus, compactAdvice, decideKeep, emptyDay, expiryOf, initialKeep, initialState, isWarmReceipt, normalizeDay, normalizeState,
  othersHolding, pingPeriod, pricesForModel, reserve, tierOf, usageCost, TTL_MS,
  type CacheEntry, type Config, type DayLedger, type KeepDecision, type KeepState, type LiveEvent, type Mode, type Pauses, type Policy, type PriceTable, type State, type Tier,
} from '../core'
import { effective, emit, plainId } from './state'

const stateAtom = atom({ plugin: 'model-autoswitch', key: 'state' } as const, initialState())
const policyAtom = atom({ plugin: 'model-autoswitch', key: 'policy' } as const, null as Policy | null)
const modeAtom = atom({ plugin: 'model-autoswitch', key: 'mode' } as const, null as Mode | null)
/** Teto diário escolhido no painel; null = vale a opção do plugin. */
const budgetAtom = atom({ plugin: 'model-autoswitch', key: 'budget' } as const, null as number | null)
const dayAtom = atom({ plugin: 'model-autoswitch', key: 'day' } as const, emptyDay() as DayLedger)

const PROMPT = 'Reply with the single word: warm'
const PAUSES = 'pauses'
const DAY = 'day:'
/** Último cache de cada conversa: é o que resta dela quando outro processo a retoma. */
const SEEN = 'sessions'
const SEEN_MAX = 50
const KEEP_DAYS = 30
const BUDGET = 'keepwarm:budget'
/** Tetos diários oferecidos no painel, em US$ de lista; 0 = calculado pelo uso. */
export const BUDGETS = [0, 0.5, 1, 2, 5] as const
const MIN = 60_000

/** Só o processo: um timer por sessão. `gen` muda a cada atividade e invalida o que estava em curso. */
const live = {
  timer: null as { cancel: () => void } | null,
  gen: 0,
  busy: false,
  inFlight: false,
  epoch: 0,
  flushing: Promise.resolve(),
  /** Totais já somados ao livro do dia. */
  flushed: null as Pick<DayLedger, 'costUsd' | 'sessionUsd' | 'classifierUsd' | 'avoidedUsd'> | null,
}

function disarm(): void {
  live.timer?.cancel()
  live.timer = null
}

const setKeep = (s: State, k: Partial<KeepState>): State => ({ ...s, keep: { ...s.keep, ...k } })
const event = (at: number, type: LiveEvent['type'], reason: string, tier?: Tier, metrics?: Record<string, number>): LiveEvent =>
  ({ at, type, origin: 'cache', reason, tier, metrics })

// ---------------------------------------------------------------- armazenamento entre sessões

/** Escrita condicional por versão: relê e refaz se outra sessão gravou antes. `undefined` de `fn` desiste. */
async function cas<T>($: any, key: string, fn: (raw: unknown) => T | undefined): Promise<T | undefined> {
  for (let i = 0; i < 25; i++) {
    const held = await $.store.get(key, { isVersioned: true })
    const next = fn(held.value)
    if (next === undefined) return undefined
    const { isSet } = await $.store.set(key, next, { ifVersion: held.version })
    if (isSet) return next
  }
  return undefined // disputa sem fim: quem chama trata como "não consegui", e não gasta
}

const dayKey = (now: number): string => {
  const d = new Date(now)
  return `${DAY}${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Média de custo dos últimos 7 dias com uso, sem contar hoje. */
async function dailyAverage($: any, now: number): Promise<number> {
  const costs: number[] = []
  for (let i = 1; i <= 7; i++) {
    const d = normalizeDay(await $.store.get(dayKey(now - i * 1440 * MIN)))
    if (d.costUsd > 0) costs.push(d.costUsd)
  }
  return costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : 0
}

/** Soma ao livro do dia o que esta sessão gastou desde a última vez. */
async function flush($: any, s: State, now: number): Promise<void> {
  const total = { costUsd: s.costUsd, sessionUsd: s.sessionUsd, classifierUsd: s.classifierUsd, avoidedUsd: s.keep.avoidedUsd }
  const epoch = live.epoch
  const previous = live.flushing
  let unlock!: () => void
  live.flushing = new Promise<void>(done => { unlock = done })
  await previous
  try {
    if (epoch !== live.epoch) return
    const from = live.flushed ?? { costUsd: 0, sessionUsd: 0, classifierUsd: 0, avoidedUsd: 0 }
    const day = await cas($, dayKey(now), raw => {
      const d = normalizeDay(raw)
      for (const k of Object.keys(total) as (keyof typeof total)[]) d[k] += Math.max(0, total[k] - from[k])
      return d
    })
    if (day && epoch === live.epoch) {
      live.flushed = total
      await update($, dayAtom, () => day)
    }
  } finally { unlock() }
}

/** O estado da sessão pode vir de um processo anterior: só o que vier depois conta para o dia. */
export async function startKeep($: any, base: Config): Promise<void> {
  disarm()
  live.gen++
  live.epoch++
  live.busy = false
  const s = normalizeState(await read($, stateAtom))
  live.flushed = { costUsd: s.costUsd, sessionUsd: s.sessionUsd, classifierUsd: s.classifierUsd, avoidedUsd: s.keep.avoidedUsd }
  await policyOf($, base)
  const now = await $.clock.now()
  const day = normalizeDay(await $.store.get(dayKey(now)))
  await update($, dayAtom, () => day)
  await recall($)
  const oldest = dayKey(now - KEEP_DAYS * 1440 * MIN)
  for (const key of await $.store.keys()) if (key.startsWith(DAY) && key < oldest) await $.store.delete(key)
}

/** Guarda modelo, tamanho e hora do cache desta conversa. Nada de texto. */
async function remember($: any, s: State): Promise<void> {
  const entry = s.last && s.caches[s.last.tier]
  if (!entry) return
  const id: string = await $.session.id()
  await cas($, SEEN, raw => {
    if (((raw as Record<string, CacheEntry> | undefined)?.[id]?.at ?? -Infinity) > entry.at) return undefined
    const all = Object.entries({ ...(raw as Record<string, CacheEntry> | undefined), [id]: entry })
    return Object.fromEntries(all.sort((a, b) => b[1].at - a[1].at).slice(0, SEEN_MAX))
  })
}

/** Conversa retomada em outro processo: o estado da sessão não volta, então o cache vem do que foi guardado. */
export async function recall($: any): Promise<void> {
  if (normalizeState(await read($, stateAtom)).last) return
  const entry = ((await $.store.get(SEEN)) as Record<string, CacheEntry> | undefined)?.[await $.session.id()]
  const tier = entry && typeof entry.model === 'string' && tierOf(entry.model)
  if (!entry || !tier || cacheStatus(entry, await $.clock.now()) === 'unknown') return
  await update($, stateAtom, raw => {
    const s = normalizeState(raw)
    return s.last ? s : { ...s, caches: { ...s.caches, [tier]: entry }, last: { tier, context: entry.tokens, routed: false } }
  })
}

// ---------------------------------------------------------------- política

const asPolicy = (v: unknown): Policy | undefined => (POLICIES as readonly unknown[]).includes(v) ? (v as Policy) : undefined

/** Chave da preferência do projeto: só um resumo do caminho, nunca o caminho. */
async function prefKey($: any, scope: 'global' | 'project'): Promise<string> {
  if (scope === 'global') return 'keepwarm:global'
  const root: string = await $.session.root()
  let h = 5381
  for (let i = 0; i < root.length; i++) h = (Math.imul(h, 33) ^ root.charCodeAt(i)) >>> 0
  return `keepwarm:project:${h.toString(36)}:${root.length}`
}

/** Projeto > global > opção do plugin. Com o plugin em `off`, nada roda. */
async function policyOf($: any, base: Config): Promise<Policy> {
  const chosen = asPolicy(await $.store.get(await prefKey($, 'project'))) ?? asPolicy(await $.store.get(await prefKey($, 'global'))) ?? base.autoKeepwarm ?? 'off'
  const policy = (await effective($, base)).mode === 'off' ? 'off' : chosen
  await update($, policyAtom, () => policy)
  const budget = await $.store.get(BUDGET)
  await update($, budgetAtom, () => (typeof budget === 'number' && budget >= 0 ? budget : null))
  return policy
}

/** Grava a escolha do usuário e reavalia na hora. `null` apaga a preferência do projeto. */
export async function setPolicy($: any, base: Config, prices: PriceTable, policy: Policy | null, scope: 'global' | 'project'): Promise<Policy> {
  const key = await prefKey($, scope)
  if (policy === null) await $.store.delete(key)
  else await $.store.set(key, policy)
  live.gen++
  const now = await policyOf($, base)
  await emit($, [event(await $.clock.now(), 'CACHE_POLICY', `AutoKeepwarm: ${now} (${scope === 'global' ? 'global' : 'projeto'})`)])
  if (!live.busy) await plan($, base, prices)
  return now
}

/** Modo do plugin mudou: relê a política e refaz o plano, sem tocar num turno em execução. */
export async function refresh($: any, base: Config, prices: PriceTable): Promise<void> {
  live.gen++
  disarm()
  await policyOf($, base)
  if (!live.busy) await plan($, base, prices)
}

/** Liga, desliga ou deixa só avisando, nesta sessão. Fora do auto não há rota: religar começa do modelo da sessão. */
export async function setMode($: any, base: Config, prices: PriceTable, mode: Mode): Promise<void> {
  await update($, modeAtom, () => mode)
  if (mode !== 'auto') {
    const { route } = normalizeState(await read($, stateAtom))
    if (route) await emit($, [{ at: await $.clock.now(), type: 'MANUAL_OVERRIDE', origin: 'user', reason: `você passou o autoswitch para ${mode}` }])
    await update($, stateAtom, s => ({ ...normalizeState(s), route: null, resume: null }))
    $.ui.status(undefined)
  }
  await refresh($, base, prices).catch(() => undefined)
}

export async function setBudget($: any, base: Config, prices: PriceTable, usd: number): Promise<void> {
  await $.store.set(BUDGET, usd)
  await refresh($, base, prices)
}

/** Outro plugin já mantém o cache nesta sessão: dois ao mesmo tempo pagariam em dobro. */
export async function hasRival($: any): Promise<boolean> {
  try {
    return (await $.command.list()).some((c: { name: string }) => c.name === 'keepwarm')
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- decisão

type View = { policy: Policy; state: State; entry: CacheEntry | undefined; tier: Tier | undefined; now: number; d: KeepDecision; day: DayLedger }

async function evaluate($: any, base: Config, prices: PriceTable, planning = false): Promise<View> {
  const policy = await policyOf($, base)
  const state = normalizeState(await read($, stateAtom))
  const now: number = await $.clock.now()
  const tier = state.last?.tier
  const entry = tier && state.caches[tier]
  if (policy === 'off' || !entry || !tier || cacheStatus(entry, now) !== 'warm') {
    const day = emptyDay()
    const d = decideKeep({ policy, entry, tier, now, idleSince: state.keep.idleSince, prices, dailyAvg: 0, spent: { pause: 0, session: 0, day: 0 } })
    return { policy, state, entry, tier, now, d, day }
  }
  prices = pricesForModel(entry.model, tier, prices)
  const usage = await $.session.usage()
  const day = normalizeDay(await $.store.get(dayKey(now)))
  const limits = (usage.rateLimits ?? [])
    .filter((l: any) => !l.resetsAt || Date.parse(l.resetsAt) > now)
    .map((l: any) => l.percentUsed)
  const k = state.keep
  const d = decideKeep({
    policy, entry, tier, now, at: planning ? Math.max(now + 1000, entry.at + pingPeriod(entry.ttl)) : undefined, idleSince: k.idleSince, prices, limits,
    pauses: (await $.store.get(PAUSES)) as Pauses | undefined,
    dailyAvg: await dailyAverage($, now),
    spent: { pause: k.pauseUsd, session: k.usd, day: day.keepUsd },
    proven: { session: k.avoidedUsd, day: day.avoidedUsd },
    userBudget: { day: (await read($, budgetAtom)) ?? base.keepwarmDailyUsd, session: base.keepwarmSessionUsd },
    lastPing: k.lastPing,
    others: othersHolding(day, await $.session.id(), now),
  })
  return { policy, state, entry, tier, now, d, day }
}

const left = (d: KeepDecision, k: KeepState, day: DayLedger): number =>
  Math.max(0, Math.min(d.budget.pause - k.pauseUsd, d.budget.session - k.usd, d.budget.day - day.keepUsd))

/** Marca a próxima avaliação e mostra o que o plugin pretende. Nada é enviado aqui. */
async function plan($: any, base: Config, prices: PriceTable): Promise<void> {
  disarm()
  const gen = live.gen
  const { policy, entry, tier, now, d, state, day } = await evaluate($, base, prices, true)
  if (live.gen !== gen || live.busy) return
  if (policy === 'off' || !entry || !tier || cacheStatus(entry, now) !== 'warm') {
    await update($, stateAtom, s => setKeep(normalizeState(s), { nextAt: null, strategy: 'KEEP', reason: d.reason, pingUsd: null, budgetLeft: null }))
    return
  }
  const at = Math.max(now + 1000, entry.at + pingPeriod(entry.ttl))
  // Pausa longa e contexto grande: resumir enquanto está quente pode custar menos. Só sugestão, porque resumir perde detalhe.
  const compact = d.ping ? undefined : compactAdvice(entry.tokens, tier, entry.ttl, base.contextLimit, d.chance, prices)
  await update($, stateAtom, s => setKeep(normalizeState(s), {
    nextAt: at, pingUsd: d.pingUsd || null, budgetLeft: left(d, state.keep, day),
    strategy: compact ? 'COMPACT' : d.strategy,
    reason: compact ? `${d.reason}; /compact antes da pausa economizaria cerca de US$ ${compact.savesUsd.toFixed(2)}` : d.reason,
  }))
  if (live.gen !== gen || live.busy) return
  disarm()
  live.timer = $.clock.after(at - now, () => { void fire($, base, prices, gen).catch(() => undefined) })
}

/** Hora do ping: decide de novo com os dados de agora, reserva o orçamento e só então envia. */
async function fire($: any, base: Config, prices: PriceTable, gen: number): Promise<void> {
  live.timer = null
  if (live.gen !== gen || live.busy || live.inFlight) return
  const epoch = live.epoch
  const { state, entry, tier, now, d } = await evaluate($, base, prices)
  const session: string = await $.session.model()
  const routed = state.route !== null && state.route === tier
  let stop = d.ping ? '' : d.reason
  if (!stop && !routed && tierOf(session) !== tier) stop = 'o modelo mudou: o cache deste não serve mais'
  if (!stop && !routed && entry && plainId(session) !== entry.model) stop = 'o modelo mudou: o cache deste não serve mais'
  if (!stop && (await hasRival($))) stop = 'outro plugin já mantém o cache nesta sessão'
  if (live.gen !== gen || live.busy) return
  if (stop || !entry || !tier) return skip($, now, stop, tier)

  const me: string = await $.session.id()
  const until = now + TTL_MS[entry.ttl]
  const held = await cas($, dayKey(now), raw => reserve(normalizeDay(raw), me, d.pingUsd, until, d.budget, now, expiryOf(entry)))
  if (!held) return skip($, now, 'orçamento do dia ou vaga já usados por outra sessão', tier)
  if (live.gen !== gen || live.busy || live.inFlight) return settle($, now, me, d.pingUsd, 0, false)

  live.inFlight = true
  let reply: any
  try {
    // Com rota, `fork` usaria o modelo da sessão e reescreveria tudo; `complete` com `from` lê o cache da rota.
    reply = routed
      ? await $.model.complete({ from: {}, model: entry.model, prompt: PROMPT, maxTokens: 64 })
      : await $.model.fork({ prompt: PROMPT })
  } catch {
    reply = { isAnswered: false, reason: 'recusado pelo motor' }
  } finally {
    live.inFlight = false
  }

  const receipt = reply?.usage
  const u = receipt && [receipt.input_tokens, receipt.output_tokens, receipt.cache_read_input_tokens, receipt.cache_creation_input_tokens]
    .every(n => Number.isFinite(n) && n >= 0) ? receipt : undefined
  const usage = u && { ...u, ephemeral_1h_input_tokens: entry.ttl === '1h' ? u.cache_creation_input_tokens : 0 }
  const cost = usage ? usageCost(usage, tier, pricesForModel(entry.model, tier, prices)) : reply?.isAnswered ? d.pingUsd : 0
  const tokens = u ? u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens : 0
  // Resposta vazia com leitura do prefixo também renovou o cache.
  const warm = Boolean(u) && isWarmReceipt(u) && u.cache_read_input_tokens >= entry.tokens / 2 &&
    (!u.model || plainId(u.model) === entry.model)
  await settle($, now, me, d.pingUsd, cost, warm && live.gen === gen).catch(() => undefined)
  if (epoch !== live.epoch) return
  await update($, stateAtom, raw => {
    const s = normalizeState(raw)
    const moved = live.gen !== gen
    return {
      ...setKeep(s, {
        pings: s.keep.pings + (tokens > 0 ? 1 : 0), usd: s.keep.usd + cost, tokens: s.keep.tokens + tokens,
        ...(moved ? {} : { pauseUsd: s.keep.pauseUsd + cost, pausePings: s.keep.pausePings + (warm ? 1 : 0) }),
        ...(warm && !moved ? { lastPing: { usd: cost, tokens: entry.tokens } } : {}),
      }),
      caches: warm && !moved ? { ...s.caches, [tier]: { ...entry, tokens: Math.min(entry.tokens, u.cache_read_input_tokens), at: now } } : s.caches,
    }
  })
  if (!warm) {
    const why = u ? 'o ping não encontrou o cache' : `o ping falhou (${reply?.reason ?? 'sem resposta'}${reply?.status ? ` ${reply.status}` : ''})`
    await emit($, [event(now, 'CACHE_PING_FAILED', why, tier, { usd: cost })])
    if (live.gen === gen) await halt($, `${why}; parado até o próximo prompt`)
    return
  }
  await emit($, [event(now, 'CACHE_PING', d.reason, tier, { usd: cost, tokens })])
  if (live.gen === gen && !live.busy) await plan($, base, prices)
}

/** Troca a reserva pelo custo real; sem cache mantido, devolve a vaga. */
async function settle($: any, now: number, me: string, reserved: number, cost: number, holding: boolean): Promise<void> {
  const day = await cas($, dayKey(now), raw => {
    const d = normalizeDay(raw)
    const holders = { ...d.holders }
    if (!holding) delete holders[me]
    return { ...d, keepUsd: Math.max(0, d.keepUsd - reserved + cost), pings: d.pings - (cost > 0 ? 0 : 1), holders }
  })
  if (day) await update($, dayAtom, () => day)
}

/** Devolve a vaga sem mexer nos valores do dia. */
async function release($: any, now: number, me: string): Promise<void> {
  await cas($, dayKey(now), raw => {
    const d = normalizeDay(raw)
    if (!(me in d.holders)) return undefined
    const { [me]: _, ...holders } = d.holders
    return { ...d, holders }
  })
}

async function halt($: any, reason: string): Promise<void> {
  disarm()
  await update($, stateAtom, s => setKeep(normalizeState(s), { nextAt: null, strategy: 'EXPIRE', reason }))
}

async function skip($: any, now: number, reason: string, tier?: Tier): Promise<void> {
  await update($, stateAtom, raw => { const s = normalizeState(raw); return setKeep(s, { skipped: s.keep.skipped + 1 }) })
  await emit($, [event(now, 'CACHE_PING_SKIPPED', reason, tier)])
  await halt($, reason)
}

// ---------------------------------------------------------------- ciclo da conversa

export type Pause = { sentAt: number; naturalExpiry: number; pings: number; entry: CacheEntry | undefined; tier: Tier | undefined }

/** Primeira requisição de um turno: fim da pausa. Cancela tudo e guarda o que ela mostrou. */
export async function onActivity($: any): Promise<Pause> {
  live.gen++
  live.busy = true
  disarm()
  const sentAt: number = await $.clock.now()
  const s = normalizeState(await read($, stateAtom))
  const { idleSince, naturalExpiry, pausePings } = s.keep
  const tier = s.last?.tier
  if (idleSince > 0 && sentAt - idleSince >= 5 * MIN) await cas($, PAUSES, raw => addPause(raw as Pauses | undefined, (sentAt - idleSince) / MIN))
  if (pausePings > 0) await release($, sentAt, await $.session.id())
  await update($, stateAtom, raw => setKeep(normalizeState(raw), { idleSince: 0, nextAt: null, pauseUsd: 0, pausePings: 0, strategy: 'KEEP', reason: 'conversa ativa' }))
  return { sentAt, naturalExpiry, pings: pausePings, entry: tier && s.caches[tier], tier }
}

/** Resposta depois da pausa: credita a reescrita evitada só se ela foi lida do cache. */
export async function creditPause($: any, p: Pause, used: Tier, read_: number, prices: PriceTable): Promise<void> {
  if (!p.entry || p.tier !== used || cacheStatus(p.entry, p.sentAt) !== 'warm') return
  const won = avoidedUsd({ pings: p.pings, naturalExpiry: p.naturalExpiry, sentAt: p.sentAt, tokens: p.entry.tokens, read: read_, tier: used, ttl: p.entry.ttl }, prices)
  if (won <= 0) return
  await update($, stateAtom, raw => { const s = normalizeState(raw); return setKeep(s, { avoidedUsd: s.keep.avoidedUsd + won }) })
  await emit($, [event(p.sentAt, 'CACHE_RECOVERED', 'retomada quente depois do prazo original', used, { usd: won })])
}

/** Fim do turno: começa a pausa. */
export async function onIdle($: any, base: Config, prices: PriceTable, allowPing = true): Promise<void> {
  live.busy = false
  const now: number = await $.clock.now()
  await update($, stateAtom, raw => {
    const s = normalizeState(raw)
    const entry = s.last ? s.caches[s.last.tier] : undefined
    return setKeep(s, { idleSince: now, naturalExpiry: entry ? expiryOf(entry) : 0, pauseUsd: 0, pausePings: 0 })
  })
  const s = normalizeState(await read($, stateAtom))
  await flush($, s, now)
  await remember($, s)
  if (!allowPing) return halt($, 'turno interrompido ou com erro')
  await plan($, base, prices)
}

/** Prefixo novo (compactação): nenhum cache conhecido serve mais. */
export async function onPrefixGone($: any, reason: string): Promise<void> {
  live.gen++
  disarm()
  await update($, stateAtom, raw => setKeep({ ...normalizeState(raw), caches: {} }, { nextAt: null, strategy: 'KEEP', reason, pausePings: 0, naturalExpiry: 0 }))
  await forget($, await $.session.id())
}

async function forget($: any, sessionId: string): Promise<void> {
  await cas($, SEEN, raw => {
    const entries = raw as Record<string, CacheEntry> | undefined
    if (!entries?.[sessionId]) return undefined
    const { [sessionId]: _, ...rest } = entries
    return rest
  })
}

/** Modelo trocado na mão: o ping marcado era para o outro cache. */
export async function onModelChange($: any): Promise<void> {
  live.gen++
  await halt($, 'modelo trocado; reavalia no próximo prompt')
}

/** Fim da conversa: nada fica rodando nem ocupando vaga. */
export async function onEnd($: any, reason: string, sessionId: string): Promise<void> {
  live.gen++
  live.busy = false
  disarm()
  const now: number = await $.clock.now()
  const s = normalizeState(await read($, stateAtom))
  await flush($, s, now)
  const { idleSince, pausePings } = s.keep
  if (reason !== 'unload' && reason !== 'resume' && idleSince > 0 && now - idleSince >= 5 * MIN) await cas($, PAUSES, raw => addPause(raw as Pauses | undefined, null))
  if (pausePings > 0) await release($, now, sessionId)
  live.epoch++
  if (reason === 'clear') {
    await forget($, sessionId)
    await update($, stateAtom, raw => {
      const n = normalizeState(raw)
      return { ...n, caches: {}, last: null, keep: { ...initialKeep(), pings: n.keep.pings, skipped: n.keep.skipped, tokens: n.keep.tokens, usd: n.keep.usd, avoidedUsd: n.keep.avoidedUsd } }
    })
  }
}
