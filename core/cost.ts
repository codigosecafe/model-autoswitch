import { DEFAULT_PRICES, priceAt, pricesForModel, type PriceTable } from './pricing'
import { TRAIL_CAP, type State, type SwitchRecord, type Tier } from './types'
import { cacheShare } from './live'

/** Contagem de tokens de uma requisição (ou turno), como a API reporta. */
export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
  /** Parte de `cache_creation_input_tokens` gravada por 1 h; o resto é 5 min. */
  ephemeral_1h_input_tokens?: number
}

const promptTokens = (u: Usage): number =>
  u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens

/** Custo em US$. O preço por tamanho de prompt é por requisição: passe uma requisição, não a soma do turno. */
export function usageCost(u: Usage, tier: Tier, prices: PriceTable = DEFAULT_PRICES): number {
  const p = priceAt(tier, promptTokens(u), prices)
  const w1h = Math.min(u.ephemeral_1h_input_tokens ?? 0, u.cache_creation_input_tokens)
  return (
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      u.cache_read_input_tokens * p.cacheRead +
      w1h * p.cacheWrite1h +
      (u.cache_creation_input_tokens - w1h) * p.cacheWrite) /
    1e6
  )
}

const safe = (n: number): number => (Number.isFinite(n) && n > 0 ? n : 0)

const clean = (u: Usage): Usage => ({
  input_tokens: safe(u.input_tokens),
  output_tokens: safe(u.output_tokens),
  cache_read_input_tokens: safe(u.cache_read_input_tokens),
  cache_creation_input_tokens: safe(u.cache_creation_input_tokens),
  ephemeral_1h_input_tokens: safe(u.ephemeral_1h_input_tokens ?? 0),
})

/** O mesmo uso sem a troca de modelo: o contexto que já estava em cache teria sido lido, não reescrito. */
export function withoutRecache(u: Usage, cachedTokens: number): Usage {
  const cached = u.cache_read_input_tokens + u.cache_creation_input_tokens
  const read = Math.max(u.cache_read_input_tokens, Math.min(cachedTokens, cached))
  const write = cached - read
  return {
    ...u,
    cache_read_input_tokens: read,
    cache_creation_input_tokens: write,
    ephemeral_1h_input_tokens: Math.min(u.ephemeral_1h_input_tokens ?? 0, write),
  }
}

export type Step = {
  usage: Usage
  model?: string
  sessionModel?: string
  /** Modelo que respondeu. */
  used: Tier
  /** Modelo que o usuário escolheu na sessão. */
  session: Tier
  baseline: Tier
  /** O cache da conversa estava quente quando a requisição saiu. */
  cacheWarm: boolean
  /** O plugin trocou o modelo desta requisição. */
  routed: boolean
  /** Primeira requisição do turno: conta um turno. */
  isFirst: boolean
}

/** Contexto que `to` teria em cache se a conversa nunca tivesse saído dele. Só vale descontar o emprestado na primeira volta. */
const ownPrefix = (s: State, to: Tier): number => Math.max(0, (s.last ? s.caches[s.last.tier]?.tokens ?? s.last.context : 0) - (s.caches[to] ? 0 : s.borrowed))

/** Soma uma requisição: custo real, no modelo da sessão (sem o plugin) e no modelo de referência. */
export function addStep(s: State, step: Step, prices: PriceTable = DEFAULT_PRICES): State {
  const u = clean(step.usage)
  const { used } = step
  const cost = usageCost(u, used, pricesForModel(step.model, used, prices))
  // Trocou de modelo com o cache quente: a reescrita é custo da troca, e a referência não a pagaria.
  const switched = s.last !== null && s.last.tier !== used && step.cacheWarm
  const kept = switched ? withoutRecache(u, ownPrefix(s, used)) : u
  // Observado, não previsto: a troca reaproveitou o cache do destino?
  const moved = s.last !== null && s.last.tier !== used
  const hit = moved && s.last!.context > 0 && u.cache_read_input_tokens >= 0.5 * s.last!.context
  const plugin = step.routed || (switched && s.last!.routed && used === step.session && s.last!.sessionModel === step.sessionModel)
  return {
    ...s,
    turns: s.turns + (step.isFirst ? 1 : 0),
    turnsByTier: step.isFirst ? { ...s.turnsByTier, [used]: s.turnsByTier[used] + 1 } : s.turnsByTier,
    costUsd: s.costUsd + cost,
    costByTier: { ...s.costByTier, [used]: s.costByTier[used] + cost },
    baselineUsd: s.baselineUsd + usageCost(kept, step.baseline, prices),
    sessionUsd: s.sessionUsd + (plugin ? usageCost(kept, step.session, pricesForModel(step.sessionModel, step.session, prices)) : cost),
    warmSwitches: s.warmSwitches + (moved && hit ? 1 : 0),
    coldSwitches: s.coldSwitches + (moved && !hit ? 1 : 0),
    borrowed: s.last === null ? (step.routed ? u.cache_read_input_tokens : 0) : s.borrowed,
    last: { tier: used, sessionModel: step.sessionModel, context: promptTokens(u), routed: step.routed, cache: cacheShare(u) },
    tally: {
      ...s.tally,
      input: s.tally.input + u.input_tokens, output: s.tally.output + u.output_tokens,
      read: s.tally.read + u.cache_read_input_tokens, write: s.tally.write + u.cache_creation_input_tokens,
    },
    // Um ponto por turno: os passos seguintes atualizam o último.
    trail: step.isFirst ? [...s.trail, promptTokens(u)].slice(-TRAIL_CAP) : [...s.trail.slice(0, -1), promptTokens(u)],
  }
}

/** O que a troca custou no cache: a diferença entre o que foi pago e o mesmo pedido com o contexto anterior já em cache. */
export function switchRecord(before: State, usage: Usage, to: Tier, at: number, reason: string, prices: PriceTable = DEFAULT_PRICES): SwitchRecord | null {
  if (!before.last || before.last.tier === to) return null
  const u = clean(usage)
  return {
    at, from: before.last.tier, to, reason, read: u.cache_read_input_tokens, write: u.cache_creation_input_tokens,
    recacheUsd: usageCost(u, to, prices) - usageCost(withoutRecache(u, ownPrefix(before, to)), to, prices),
  }
}

/** De onde vem o efeito do plugin. As parcelas somam `pluginSavedUsd`: nada é contado duas vezes. */
export const savingsByStrategy = (s: State) => ({
  routing: s.sessionUsd - s.costUsd,
  classifier: -s.classifierUsd,
  cacheAvoided: s.keep.avoidedUsd,
  cachePings: -s.keep.usd,
})
/** Quanto o próprio plugin gastou em chamadas. */
export const overheadUsd = (s: Pick<State, 'classifierUsd' | 'keep'>): number => s.classifierUsd + s.keep.usd

/** Manutenção do cache: reescritas evitadas menos os pings. Parcela separada: não entra em `costUsd` nem em `sessionUsd`. */
export const keepNetUsd = (s: Pick<State, 'keep'>): number => s.keep.avoidedUsd - s.keep.usd

/** Efeito líquido do plugin: o que a sessão custaria sem ele, menos o real, o classificador e a manutenção do cache. */
export const pluginSavedUsd = (s: State): number => s.sessionUsd - s.costUsd - s.classifierUsd + keepNetUsd(s)

/** Diferença para o modelo de referência (inclui a escolha do próprio usuário, não só o plugin). */
export const savedUsd = (s: Pick<State, 'baselineUsd' | 'costUsd'> & { classifierUsd?: number; keep?: State['keep'] }): number =>
  s.baselineUsd - s.costUsd - (s.classifierUsd ?? 0) + (s.keep ? keepNetUsd({ keep: s.keep }) : 0)
