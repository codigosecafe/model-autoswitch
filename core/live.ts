// Eventos e linha de status do Autoswitch Live. Puro: só formata o que o motor já observou.
// Nada aqui chama LLM, lê arquivo ou entra no contexto da conversa.
import type { Decision, Mode, Tier } from './types'

export const EVENT_TYPES = [
  'MODEL_RECOMMENDED', 'MODEL_SWITCH_REQUESTED', 'MODEL_SWITCH_CONFIRMED', 'MODEL_SWITCH_FAILED', 'MODEL_RETAINED',
  'MANUAL_OVERRIDE', 'CACHE_PROTECTED', 'CONTEXT_WARNING', 'CONTEXT_COMPACTED',
  'CLASSIFICATION_COMPLETED', 'SAVINGS_UPDATED',
  'CACHE_PING', 'CACHE_PING_SKIPPED', 'CACHE_PING_FAILED', 'CACHE_RECOVERED', 'CACHE_POLICY', 'COLD_SEND',
] as const
// SESSION_CHECKPOINT e SESSION_RESTORED ficam de fora: o plugin ainda não cria nem restaura checkpoints.
export type EventType = (typeof EVENT_TYPES)[number]

/** Origem da informação: quem observou o fato. */
export type Origin = 'decision' | 'request' | 'user' | 'classifier' | 'compaction' | 'usage' | 'cache'

export type LiveEvent = {
  at: number
  type: EventType
  origin: Origin
  /** Motivo curto, sem texto de prompt. */
  reason: string
  from?: Tier
  tier?: Tier
  metrics?: Record<string, number>
}

export const EVENT_CAP = 200

/** Acrescenta e corta: o log não cresce sem limite. */
export function appendEvent(list: readonly LiveEvent[], ev: LiveEvent, cap = EVENT_CAP): LiveEvent[] {
  const next = [...list, ev]
  return next.length > cap ? next.slice(next.length - cap) : next
}

/** Eventos observados numa decisão. `current` é o modelo em uso quando ela foi tomada. */
export function decisionEvents(d: Decision, current: Tier | undefined, at: number): LiveEvent[] {
  const out: LiveEvent[] = []
  if (d.shouldSwitch) out.push({ at, type: 'MODEL_SWITCH_REQUESTED', origin: 'decision', reason: d.reason, from: current, tier: d.target })
  else if (d.wouldSwitch) out.push({ at, type: 'MODEL_RECOMMENDED', origin: 'decision', reason: d.reason, from: current, tier: d.target })
  else out.push({ at, type: 'MODEL_RETAINED', origin: 'decision', reason: d.reason, tier: current ?? d.target })
  if (/switch not worth it/.test(d.reason)) out.push({ at, type: 'CACHE_PROTECTED', origin: 'decision', reason: d.reason, tier: current })
  return out
}

/** Quanto do que o modelo leu veio do cache: leitura / (entrada + leitura + escrita). */
export function cacheShare(u: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }): number | null {
  const read = u.cache_read_input_tokens ?? 0
  const all = (u.input_tokens ?? 0) + read + (u.cache_creation_input_tokens ?? 0)
  return all > 0 ? read / all : null
}

export type LineInput = {
  mode: Mode
  sessionTier: Tier | null
  route: Tier | null
  recommended: Tier | null
  contextPct: number | null
  cachePct: number | null
  /** Economia líquida em % do custo contrafactual; negativa quando o plugin custou mais. */
  savePct: number | null
  ansi: boolean
}

const NAME: Record<Tier, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }
const PAINT: Record<Tier, string> = { haiku: '36', sonnet: '34', opus: '35' }
const MODE_LABEL: Record<Mode, string> = { auto: 'AUTO', 'dry-run': 'DRY-RUN', off: 'OFF' }
const MODE_PAINT: Record<Mode, string> = { auto: '32', 'dry-run': '33', off: '90' }

/**
 * Uma linha: `⚡ AUTO | Opus → Haiku | CTX 24% | CACHE 92% | SAVE ~68%`.
 * Medida ausente aparece como n/d; nunca vira zero.
 */
export function statusLine(s: LineInput): string {
  const paint = (code: string, text: string) => (s.ansi ? `\x1b[${code}m${text}\x1b[0m` : text)
  const name = (t: Tier) => paint(PAINT[t], NAME[t])
  const active = s.route ?? s.sessionTier
  let model = active ? name(active) : 'n/d'
  if (s.route && s.sessionTier && s.route !== s.sessionTier) model = `${name(s.sessionTier)} → ${name(s.route)}`
  if (s.recommended && s.recommended !== active) model += ` (rec ${name(s.recommended)})`
  const ctx = s.contextPct === null ? 'CTX n/d' : `CTX ${Math.round(s.contextPct)}%`
  const cache = s.cachePct === null ? 'CACHE n/d' : `CACHE ${Math.round(s.cachePct * 100)}%`
  let save = 'SAVE n/d'
  if (s.savePct !== null) {
    const v = Math.round(s.savePct)
    save = v < 0 ? paint('31', `SAVE −${-v}%`) : `SAVE ~${v}%`
  }
  return [paint(MODE_PAINT[s.mode], `⚡ ${MODE_LABEL[s.mode]}`), model, ctx, cache, save].join(' | ')
}

/** Economia em % do custo que a sessão teria sem o plugin; null sem medida. */
export const savePercent = (pluginUsd: number, sessionUsd: number): number | null =>
  sessionUsd > 0 ? (100 * pluginUsd) / sessionUsd : null
