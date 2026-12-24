// Ciclo de vida do cache: estado por modelo, custo de reconstruir ou manter e decisão econômica. Puro.
// Mecanismos adaptados de cache-tax (MIT, (c) 2026 Karan Bansal), ver THIRD_PARTY_NOTICES.md:
// recibo de ping (leu muito, escreveu pouco), orçamento por pausa e crédito só com retomada quente comprovada.
import { priceAt, type PriceTable } from './pricing'
import type { Tier } from './types'

const MIN = 60_000
export const TTL_MS = { '5m': 5 * MIN, '1h': 60 * MIN } as const
export type Ttl = keyof typeof TTL_MS

// ---------------------------------------------------------------- registro por modelo

/** Último uso observado do cache de um modelo nesta conversa. Os caches de modelos diferentes coexistem. */
export type CacheEntry = { model: string; tokens: number; at: number; ttl: Ttl; read: number; write: number }
export type CacheRegistry = Partial<Record<Tier, CacheEntry>>
/** `cold`: a última requisição não deixou cache. `expired`: deixou, e o prazo passou. */
export type CacheStatus = 'warm' | 'cold' | 'expired' | 'unknown'

type CacheUsage = {
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  ephemeral_1h_input_tokens?: number
  ephemeral_5m_input_tokens?: number
}

/** Registra o que a API reportou. `at` é o envio da requisição: erra para menos na validade. */
export function observeCache(reg: CacheRegistry, tier: Tier, model: string, u: CacheUsage, at: number, reported?: Ttl): CacheRegistry {
  if ((reg[tier]?.at ?? -Infinity) > at) return reg
  const ttl: Ttl =
    (u.ephemeral_5m_input_tokens ?? 0) > 0 ? '5m' : (u.ephemeral_1h_input_tokens ?? 0) > 0 ? '1h' : (reported ?? (reg[tier]?.model === model ? reg[tier]?.ttl : undefined) ?? '5m')
  const read = u.cache_read_input_tokens
  const write = u.cache_creation_input_tokens
  return { ...reg, [tier]: { model, tokens: read + write, at, ttl, read, write } }
}

export const expiryOf = (e: CacheEntry): number => e.at + TTL_MS[e.ttl]

export function cacheStatus(e: CacheEntry | undefined, now: number): CacheStatus {
  if (!e) return 'unknown'
  if (!Number.isFinite(e.tokens) || !Number.isFinite(e.at) || e.at > now || !Object.hasOwn(TTL_MS, e.ttl)) return 'unknown'
  if (e.tokens <= 0) return 'cold'
  return now < expiryOf(e) ? 'warm' : 'expired'
}

/** Tokens do modelo que a próxima requisição ainda leria do cache; 0 sem evidência. `model` diferente não conta. */
export function warmTokens(reg: CacheRegistry, tier: Tier, now: number, model?: string): number {
  const e = reg[tier]
  return e && cacheStatus(e, now) === 'warm' && (!model || e.model === model) ? e.tokens : 0
}

// ---------------------------------------------------------------- custos

export type Price4 = { rewrite: number; warm: number; ping: number }
const PING_IN = 80
const PING_OUT = 64
const PING_WRITE = 200

/** Custo de reescrever o contexto, de lê-lo quente e do próximo ping (conservador: o maior entre a conta e o último recibo). */
export function cacheCosts(tokens: number, tier: Tier, ttl: Ttl, prices: PriceTable, lastPing?: { usd: number; tokens: number } | null): Price4 {
  const p = priceAt(tier, tokens, prices)
  const w = ttl === '1h' ? p.cacheWrite1h : p.cacheWrite
  const warm = (tokens * p.cacheRead) / 1e6
  const computed = warm + (PING_WRITE * w + PING_IN * p.input + PING_OUT * p.output) / 1e6
  const seen = lastPing && lastPing.tokens > 0 ? (lastPing.usd * tokens) / lastPing.tokens : 0
  return { rewrite: (tokens * w) / 1e6, warm, ping: Math.max(computed, seen) }
}

/** Um ping que manteve o cache lê o prefixo e grava quase nada; senão ele pagou a reescrita que devia evitar. */
export const isWarmReceipt = (u: { cache_read_input_tokens: number; cache_creation_input_tokens: number }): boolean =>
  u.cache_read_input_tokens > 0 && u.cache_creation_input_tokens < 0.1 * u.cache_read_input_tokens

// ---------------------------------------------------------------- probabilidade de retomada

/** Fim de cada faixa de pausa, em minutos. A última contagem é de sessões que não voltaram. */
export const PAUSE_EDGES = [30, 50, 60, 100, 150, 200, 250, 300, 360, 480, 600, 720, 1440, 2880, 10080] as const
export const PAUSE_MIN = 5
/** Ponto de partida, em % das pausas: 30 dias de um usuário. Vale 40 pausas e cede lugar ao histórico local. */
const PRIOR = [47.7, 13.6, 2.2, 3.7, 1.8, 0.8, 0.8, 0.6, 0.9, 1.3, 1.5, 0.5, 4.6, 1.5, 3.5, 15]
const PRIOR_WEIGHT = 40

export type Pauses = number[]
export const noPauses = (): Pauses => PRIOR.map(() => 0)

/** Soma uma pausa ao histórico; `null` = a sessão terminou sem retomada. Só guarda contagens. */
export function addPause(h: Pauses | undefined, minutes: number | null): Pauses {
  const next = PRIOR.map((_, i) => h?.[i] ?? 0)
  if (minutes !== null && minutes < PAUSE_MIN) return next
  const i = minutes === null ? PAUSE_EDGES.length : PAUSE_EDGES.findIndex(e => minutes <= e)
  next[i < 0 ? PAUSE_EDGES.length : i]!++
  return next
}

/** Fração das pausas que ainda não terminou depois de `min` minutos. */
function survival(h: Pauses | undefined, min: number): number {
  const weight = PRIOR.map((p, i) => (p * PRIOR_WEIGHT) / 100 + (h?.[i] ?? 0))
  const total = weight.reduce((a, b) => a + b, 0)
  let left = 0
  let from = PAUSE_MIN
  weight.forEach((n, i) => {
    const to = PAUSE_EDGES[i]
    if (to === undefined || min <= from) left += n
    else if (min < to) left += (n * (to - min)) / (to - from)
    from = to ?? from
  })
  return left / total
}

/** Chance de a pessoa voltar entre `a` e `b` minutos, dado que está parada há `idle`. */
export function returnChance(h: Pauses | undefined, idle: number, a: number, b: number): number {
  const s = survival(h, idle)
  return s > 0 ? Math.max(0, survival(h, Math.max(a, idle)) - survival(h, Math.max(b, idle))) / s : 0
}

// ---------------------------------------------------------------- políticas e decisão

export const POLICIES = ['off', 'adaptive', 'economic', 'continuity'] as const
export type Policy = (typeof POLICIES)[number]

/**
 * O que cada política muda. `trust`: peso dado à economia esperada (abaixo de 1 desconta a incerteza).
 * `pause`: parte da reescrita que uma pausa pode gastar. `day`: parte do gasto diário médio. `reserve`: % livre exigida no plano.
 */
const POLICY = {
  economic: { trust: 0.6, pause: 0.15, day: 0.01, reserve: 30, sessions: 1 },
  adaptive: { trust: 0.8, pause: 0.35, day: 0.02, reserve: 20, sessions: 2 },
  continuity: { trust: 1, pause: 0.7, day: 0.05, reserve: 10, sessions: 4 },
} as const

/** Tempo entre pings: o maior que ainda deixa folga para o ping chegar antes do fim. */
export const pingPeriod = (ttl: Ttl): number => TTL_MS[ttl] - Math.max(45_000, TTL_MS[ttl] * 0.1)

export type Budget = { pause: number; session: number; day: number; request: number; sessions: number }

/** Parte da economia comprovada que volta a ser gasta: o teto automático cresce só com resultado, e a perda fica limitada à base. */
const REINVEST = 0.5
export type Proven = { day: number; session: number }

/** Tetos em US$ de lista. `dailyAvg` é o custo diário médio observado; valores do usuário (> 0) mandam e não crescem. */
export function budgetOf(policy: Policy, rewrite: number, dailyAvg: number, user: { day?: number; session?: number } = {}, proven: Proven = { day: 0, session: 0 }): Budget {
  if (policy === 'off') return { pause: 0, session: 0, day: 0, request: 0, sessions: 0 }
  const k = POLICY[policy]
  const base = Math.max(rewrite * k.pause, dailyAvg * k.day)
  const day = user.day || base + REINVEST * proven.day
  const session = Math.min(day, user.session || (base + rewrite * k.pause) / 2 + REINVEST * proven.session)
  // Ping que custe mais de 10% da reescrita não é leitura de cache: algo está errado com a estimativa.
  return { day, session, pause: Math.min(session, rewrite * k.pause), request: rewrite * 0.1, sessions: k.sessions }
}

export type Strategy = 'KEEP' | 'KEEPWARM' | 'EXPIRE' | 'SWITCH' | 'COMPACT' | 'RENEW'

export type KeepInput = {
  policy: Policy
  entry: CacheEntry | undefined
  tier: Tier | undefined
  now: number
  /** Fim da última atividade da conversa. */
  idleSince: number
  /** Quando o ping sairia; ausente = agora. */
  at?: number
  prices: PriceTable
  pauses?: Pauses
  dailyAvg: number
  spent: { pause: number; session: number; day: number }
  userBudget?: { day?: number; session?: number }
  /** Reescritas comprovadamente evitadas hoje e nesta sessão. */
  proven?: Proven
  lastPing?: { usd: number; tokens: number } | null
  /** % usada das janelas do plano que ainda correm. */
  limits?: readonly number[]
  /** Outras sessões que mantêm cache agora. */
  others?: number
}
export type KeepDecision = {
  ping: boolean
  strategy: 'KEEPWARM' | 'EXPIRE'
  reason: string
  /** Economia esperada do ping, já sem o custo dele. */
  gainUsd: number
  pingUsd: number
  rewriteUsd: number
  budget: Budget
  /** Chance estimada de retomada dentro do prazo que o ping compra. */
  chance: number
}

const usd = (n: number): string => `US$ ${n.toFixed(n < 0.1 ? 3 : 2)}`

/**
 * Vale mandar um ping? Parada ótima: compara deixar expirar com pagar o ping e decidir de novo no próximo,
 * até onde o orçamento alcança. Sem dado confiável, não pinga.
 */
export function decideKeep(i: KeepInput): KeepDecision {
  const no = (reason: string, rest: Partial<KeepDecision> = {}): KeepDecision => ({
    ping: false, strategy: 'EXPIRE', reason, gainUsd: 0, pingUsd: 0, rewriteUsd: 0, chance: 0, budget: budgetOf('off', 0, 0), ...rest,
  })
  if (i.policy === 'off') return no('AutoKeepwarm desligado')
  if (!i.tier || !i.entry) return no('sem dados confiáveis de modelo ou cache')
  const at = i.at ?? i.now
  const status = cacheStatus(i.entry, at)
  if (status !== 'warm') return no(status === 'expired' ? 'cache já expirou' : 'nada em cache')

  const { ttl, tokens } = i.entry
  const cost = cacheCosts(tokens, i.tier, ttl, i.prices, i.lastPing)
  const budget = budgetOf(i.policy, cost.rewrite, i.dailyAvg, i.userBudget, i.proven)
  const k = POLICY[i.policy]
  const about = { pingUsd: cost.ping, rewriteUsd: cost.rewrite, budget }
  const used = Math.max(0, ...(i.limits ?? []))
  if (used > 100 - k.reserve) return no(`limite do plano em ${Math.round(used)}%`, about)
  if ((i.others ?? 0) >= budget.sessions) return no('outras sessões já mantêm cache', about)
  if (!(cost.ping > 0) || cost.ping > budget.request) return no('ping caro demais para o contexto atual', about)
  const room = Math.min(budget.pause - i.spent.pause, budget.session - i.spent.session, budget.day - i.spent.day)
  const pings = Math.floor(room / cost.ping + 1e-9)
  if (pings < 1) return no('orçamento atingido', about)

  const gain = (cost.rewrite - cost.warm) * k.trust
  const period = pingPeriod(ttl) / MIN
  const life = TTL_MS[ttl] / MIN
  const p = (idle: number, until: number) => returnChance(i.pauses, idle, idle, until)
  // Valor de estar em `idle` com o cache vivo até `end` e `n` pings no bolso.
  const best = (idle: number, end: number, n: number): { value: number; ping: number; stay: number } => {
    const stay = p(idle, end) * gain
    if (n < 1) return { value: stay, ping: -Infinity, stay }
    const back = p(idle, idle + period)
    const ping = -cost.ping + back * gain + (1 - back) * best(idle + period, idle + life, n - 1).value
    return { value: Math.max(stay, ping), ping, stay }
  }
  const idle = (at - i.idleSince) / MIN
  // Econômica não aposta no longo prazo: cada ping precisa se pagar sozinho.
  const b = best(idle, (expiryOf(i.entry) - i.idleSince) / MIN, i.policy === 'economic' ? 1 : Math.min(pings, 60))
  const net = b.ping - b.stay
  const chance = returnChance(i.pauses, idle, (expiryOf(i.entry) - i.idleSince) / MIN, idle + life)
  const rest = { ...about, gainUsd: net, chance }
  if (net <= 0) return no(`chance de retomada só no prazo extra (${Math.round(chance * 100)}%) não paga um ping de ${usd(cost.ping)}`, rest)
  return { ping: true, strategy: 'KEEPWARM', reason: `ping de ${usd(cost.ping)} protege reescrita de ${usd(cost.rewrite)}`, ...rest }
}

// ---------------------------------------------------------------- troca de modelo e envio a frio

/** Como a troca encontra o cache do destino. Preaquecer grava o mesmo que a troca fria e ainda paga outra leitura: nunca compensa. */
export type SwitchKind = 'RETAIN' | 'WARM_SWITCH' | 'COLD_SWITCH'
export const switchKind = (switches: boolean, targetWarm: number, context: number): SwitchKind =>
  !switches ? 'RETAIN' : context > 0 && targetWarm >= 0.5 * context ? 'WARM_SWITCH' : 'COLD_SWITCH'

/** Custo extra de preaquecer o destino e depois trocar, contra trocar direto (sempre positivo). */
export function prewarmExtraUsd(tokens: number, tier: Tier, prices: PriceTable): number {
  const p = priceAt(tier, tokens, prices)
  return (tokens * p.cacheRead + PING_IN * p.input + PING_OUT * p.output) / 1e6
}

export type ColdSend = { rewriteUsd: number; warmUsd: number; strategy: Strategy; advice: string }

/** Prompt prestes a reescrever o contexto. Undefined quando não é caro, está quente ou não há evidência. */
export function coldSend(e: CacheEntry | undefined, tokens: number, tier: Tier | undefined, target: Tier | undefined, now: number, floorUsd: number, prices: PriceTable): ColdSend | undefined {
  if (!e || !tier || tokens <= 0 || cacheStatus(e, now) !== 'expired') return undefined
  const c = cacheCosts(tokens, target ?? tier, e.ttl, prices)
  if (c.rewrite < floorUsd) return undefined
  // Compactar depois de esfriar relê tudo a preço de escrita: não é alternativa aqui.
  return target && target !== tier
    ? { rewriteUsd: c.rewrite, warmUsd: c.warm, strategy: 'SWITCH', advice: `já indo para ${target}, cujo cache também será escrito agora` }
    : { rewriteUsd: c.rewrite, warmUsd: c.warm, strategy: 'RENEW', advice: 'se o assunto mudou, /clear começa sem esse contexto' }
}

const SUMMARY_OUT = 4000
const SUMMARY_LEFT = 0.12

/** Compactar agora, com o cache quente, custaria menos que deixar expirar e reconstruir? Só recomendação: resumir perde detalhe. */
export function compactAdvice(tokens: number, tier: Tier, ttl: Ttl, limit: number, chance: number, prices: PriceTable): { usd: number; savesUsd: number } | undefined {
  if (tokens <= limit) return undefined
  const p = priceAt(tier, tokens, prices)
  const c = cacheCosts(tokens, tier, ttl, prices)
  const after = cacheCosts(tokens * SUMMARY_LEFT, tier, ttl, prices)
  const cost = c.warm + (SUMMARY_OUT * p.output) / 1e6
  const saves = chance * (c.rewrite - after.rewrite) - cost
  return saves > 0 ? { usd: cost, savesUsd: saves } : undefined
}

// ---------------------------------------------------------------- contabilidade

/**
 * Economia que os pings renderam numa retomada: só quando, sem eles, o cache teria expirado
 * e a resposta provou que ele foi lido. Vários pings na mesma pausa contam uma vez.
 */
export function avoidedUsd(o: { pings: number; naturalExpiry: number; sentAt: number; tokens: number; read: number; tier: Tier; ttl: Ttl }, prices: PriceTable): number {
  if (o.pings < 1 || o.sentAt < o.naturalExpiry || o.tokens <= 0 || o.read < 0.5 * o.tokens) return 0
  const c = cacheCosts(Math.min(o.read, o.tokens), o.tier, o.ttl, prices)
  return c.rewrite - c.warm
}

/** Livro do dia, comum a todas as sessões. Só números. */
export type DayLedger = {
  costUsd: number; sessionUsd: number; classifierUsd: number
  keepUsd: number; avoidedUsd: number; pings: number
  /** Sessões que mantêm cache: id → até quando. */
  holders: Record<string, number>
}
export const emptyDay = (): DayLedger => ({ costUsd: 0, sessionUsd: 0, classifierUsd: 0, keepUsd: 0, avoidedUsd: 0, pings: 0, holders: {} })

export function normalizeDay(raw: unknown): DayLedger {
  const d = emptyDay()
  if (!raw || typeof raw !== 'object') return d
  const r = raw as Record<string, unknown>
  for (const k of ['costUsd', 'sessionUsd', 'classifierUsd', 'keepUsd', 'avoidedUsd', 'pings'] as const) {
    const v = r[k]
    if (typeof v === 'number' && Number.isFinite(v)) d[k] = v
  }
  if (r.holders && typeof r.holders === 'object') {
    for (const [id, until] of Object.entries(r.holders)) if (typeof until === 'number') d.holders[id] = until
  }
  return d
}

export const othersHolding = (d: DayLedger, me: string, now: number): number =>
  Object.entries(d.holders).filter(([id, until]) => id !== me && until > now).length

/** Reserva o custo do ping antes de enviá-lo; undefined quando outra sessão já usou o orçamento ou a vaga. */
export function reserve(d: DayLedger, me: string, cost: number, until: number, b: Budget, now: number, previousExpiry = now): DayLedger | undefined {
  // Só quem viu a última renovação pode prolongar uma reserva desta mesma sessão.
  if ((d.holders[me] ?? 0) > Math.max(now, previousExpiry)) return undefined
  if (d.keepUsd + cost > b.day + 1e-9 || othersHolding(d, me, now) >= b.sessions) return undefined
  const holders = Object.fromEntries(Object.entries(d.holders).filter(([, t]) => t > now))
  return { ...d, keepUsd: d.keepUsd + cost, pings: d.pings + 1, holders: { ...holders, [me]: until } }
}
