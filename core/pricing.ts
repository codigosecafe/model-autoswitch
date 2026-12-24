import type { Tier } from './types'

/** US$ por milhão de tokens. Tabela padrão, sobrescrevível pelo usuário. */
export type Price = {
  input: number
  output: number
  cacheRead: number
  /** Escrita de cache de 5 min. */
  cacheWrite: number
  /** Escrita de cache de 1 h (o que o Claude Code pede numa assinatura, dentro do plano). */
  cacheWrite1h: number
  /** Requisição com prompt acima de `longOver` tokens paga tudo multiplicado por `longFactor`. */
  longOver?: number
  longFactor?: number
}
export type PriceTable = Record<Tier, Price>

// Lista (Opus 5.6, Sonnet 5.6, Haiku 5.5), conferida em 2026-12-23:
// https://platform.claude.com/docs/en/about-claude/pricing
export const DEFAULT_PRICES: PriceTable = {
  opus: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
  sonnet: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 },
  haiku: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2, longOver: 100_000, longFactor: 5 },
}

/** IDs observados com tarifa diferente da família atual. Sobrescrita explícita tem prioridade. */
export function pricesForModel(model: string | undefined, tier: Tier, prices: PriceTable): PriceTable {
  if (!model || prices[tier] !== DEFAULT_PRICES[tier]) return prices
  const id = model.toLowerCase()
  const input = tier === 'haiku' && /haiku-4[.-]5\b/.test(id) ? 1
    : tier === 'sonnet' && /sonnet-4(?:[.-][56])?\b/.test(id) ? 3
    : tier === 'opus' && /opus-(?:4[.-][5678]|5(?![.-]\d))\b/.test(id) ? 5
    : tier === 'opus' && /opus-4(?![.-][2-9]\b)\b/.test(id) ? 15 : 0
  if (input) return { ...prices, [tier]: { input, output: input * 5, cacheRead: input / 10, cacheWrite: input * 1.25, cacheWrite1h: input * 2 } }
  if (tier === 'sonnet' && /sonnet-5(?![.-]\d)\b/.test(id)) return { ...prices, sonnet: { ...prices.sonnet, cacheRead: 0.2 } }
  return prices
}

/** Mescla uma tabela parcial (JSON do usuário) sobre a padrão; ignora lixo. */
export function mergePrices(json: string | undefined): PriceTable {
  if (!json) return DEFAULT_PRICES
  try {
    const raw = JSON.parse(json) as Partial<Record<Tier, Partial<Price>>>
    const out = { ...DEFAULT_PRICES }
    for (const t of Object.keys(DEFAULT_PRICES) as Tier[]) {
      const p = raw?.[t]
      if (p && typeof p === 'object') {
        const merged = { ...DEFAULT_PRICES[t] }
        for (const k of ['input', 'output', 'cacheRead', 'cacheWrite', 'cacheWrite1h', 'longOver', 'longFactor'] as const) {
          const v = p[k]
          if (typeof v === 'number' && Number.isFinite(v) && v >= 0) merged[k] = v
        }
        // Tabela antiga do usuário, sem o preço de 1 h: mantém a proporção oficial (2x contra 1,25x a entrada).
        if (typeof p.cacheWrite === 'number' && Number.isFinite(p.cacheWrite) && p.cacheWrite >= 0 && p.cacheWrite1h === undefined) merged.cacheWrite1h = merged.cacheWrite * 1.6
        out[t] = merged
      }
    }
    return out
  } catch {
    return DEFAULT_PRICES
  }
}

// Volume típico de um prompt, só para estimar. Ordem de grandeza medida com eval/replay.mjs em 2026-12-23
// (mediana de 5 requisições por prompt; média de ~830 tokens de saída por requisição).
const STEPS = 5
const OUT_TOKENS = 800
const NEW_TOKENS = 3000

/** Preços de `tier` para uma requisição com `promptTokens` de entrada (lidos, escritos e novos). */
export function priceAt(tier: Tier, promptTokens: number, prices: PriceTable): Price {
  const p = prices[tier]
  if (!p.longOver || !p.longFactor || promptTokens <= p.longOver) return p
  const k = p.longFactor
  return {
    ...p,
    input: p.input * k,
    output: p.output * k,
    cacheRead: p.cacheRead * k,
    cacheWrite: p.cacheWrite * k,
    cacheWrite1h: p.cacheWrite1h * k,
  }
}

export type SwitchScenario = { contextTokens: number; cacheWarm: boolean; cacheTtl: '5m' | '1h'; turns: number; /** Tokens que o destino ainda tem em cache. */ targetWarm?: number; /** A conversa volta a `from` depois: ele ainda vai escrever o que não viu. */ returns?: boolean }

/**
 * Economia líquida esperada ao trocar de `from` para `to` por `turns` prompts (negativa = prejuízo).
 * Conta a saída, a releitura do contexto a cada requisição, a reescrita, no destino, do que ele não tem em cache
 * e, numa consulta com volta marcada, o que a origem terá de escrever ao voltar.
 */
export function expectedSaving(from: Tier, to: Tier, s: SwitchScenario, prices: PriceTable): number {
  const cost = (tier: Tier, warm: number): number => {
    const p = priceAt(tier, s.contextTokens + NEW_TOKENS, prices)
    const write = s.cacheTtl === '1h' ? p.cacheWrite1h : p.cacheWrite
    const requests = Math.max(1, s.turns * STEPS)
    const first = warm * p.cacheRead + (s.contextTokens - warm) * write
    const reads = (requests - 1) * s.contextTokens * p.cacheRead
    return (first + reads + requests * (OUT_TOKENS * p.output + NEW_TOKENS * write)) / 1e6
  }
  const requests = Math.max(1, s.turns * STEPS)
  const unseen = (s.cacheWarm ? 0 : s.contextTokens) + requests * (NEW_TOKENS + OUT_TOKENS)
  const p = priceAt(from, s.contextTokens, prices)
  const back = s.returns ? (unseen * (s.cacheTtl === '1h' ? p.cacheWrite1h : p.cacheWrite)) / 1e6 : 0
  return cost(from, s.cacheWarm ? s.contextTokens : 0) - cost(to, Math.min(s.targetWarm ?? 0, s.contextTokens)) - back
}
