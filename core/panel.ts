// Modelo de apresentação do painel: só lê estado e eventos já registrados pelo motor.
// Puro: não sabe de Claude Code nem de UI. Os números que não foram medidos saem como "indisponível".
import { type Mode, type State, type Tier } from './types'
import { cacheCosts, cacheStatus, expiryOf, type DayLedger, type Policy } from './cache'
import { keepNetUsd, pluginSavedUsd, savedUsd } from './cost'
import type { PriceTable } from './pricing'
import { TIERS } from './types'
import type { LiveEvent } from './live'

export type PanelModel = {
  mode: Mode
  route: Tier | null
  sessionModel: string | null
  recommended: Tier | null
  switches: number
  turns: number
  turnsByTier: { haiku: number; sonnet: number; opus: number }
  /** Efeito do plugin contra manter o modelo da sessão, em US$ de lista. */
  pluginUsd: number
  /** Diferença para o modelo de referência, em US$ de lista. */
  baselineUsd: number
  baselineTier: Tier
  /** Previsão feita nas trocas, em US$ de lista. */
  forecastUsd: number
  costUsd: number
  classifierUsd: number
  context: number | null
  cache: number | null
  events: LiveEvent[]
  /** Linhas da seção de cache; vazio quando quem chama não passou o relógio. */
  cacheRows: PanelRow[]
}

export type CacheView = { now: number; policy: Policy; prices: PriceTable; day?: DayLedger }

export function panelModel(s: State, mode: Mode, baselineTier: Tier, events: readonly LiveEvent[], view?: CacheView): PanelModel {
  return {
    mode,
    route: s.route,
    sessionModel: s.sessionModel,
    recommended: s.recommended,
    switches: s.switches,
    turns: s.turns,
    turnsByTier: s.turnsByTier,
    pluginUsd: pluginSavedUsd(s),
    baselineUsd: savedUsd(s),
    baselineTier,
    forecastUsd: s.estSavedUsd,
    costUsd: s.costUsd,
    classifierUsd: s.classifierUsd,
    context: s.last?.context ?? null,
    cache: s.last?.cache ?? null,
    events: events.slice(-8),
    cacheRows: view ? cacheRows(s, view) : [],
  }
}

export type PanelRow = { text: string; dim?: boolean }

const usd = (x: number): string => `US$ ${x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}`
const tokens = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)} mil` : String(n))
const span = (ms: number): string => (ms < 60_000 ? 'menos de 1 min' : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${Math.floor(ms / 3_600_000)} h ${Math.round((ms % 3_600_000) / 60_000)} min`)
const fine = (x: number): string => `US$ ${x <= -0.0005 ? '−' : ''}${Math.abs(x).toFixed(3)}`
const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8)

const LABEL: Record<LiveEvent['type'], string> = {
  MODEL_RECOMMENDED: 'recomendou',
  MODEL_SWITCH_REQUESTED: 'pediu troca',
  MODEL_SWITCH_CONFIRMED: 'troca confirmada',
  MODEL_SWITCH_FAILED: 'troca falhou',
  MODEL_RETAINED: 'manteve',
  MANUAL_OVERRIDE: 'você trocou',
  CACHE_PROTECTED: 'cache protegido',
  CONTEXT_WARNING: 'contexto alto',
  CONTEXT_COMPACTED: 'compactado',
  CLASSIFICATION_COMPLETED: 'classificou',
  SAVINGS_UPDATED: 'economia',
  CACHE_PING: 'manteve o cache',
  CACHE_PING_SKIPPED: 'evitou ping',
  CACHE_PING_FAILED: 'ping falhou',
  CACHE_RECOVERED: 'reescrita evitada',
  CACHE_POLICY: 'política de cache',
  COLD_SEND: 'envio a frio',
}

const STATUS = { warm: 'quente', cold: 'nada em cache', expired: 'expirado', unknown: 'desconhecido' } as const
const POLICY_NAME: Record<Policy, string> = { off: 'inativo', adaptive: 'ativo, adaptativo', economic: 'ativo, econômico', continuity: 'ativo, continuidade' }
const STRATEGY: Record<State['keep']['strategy'], string> = {
  KEEP: 'nada a fazer', KEEPWARM: 'manter com ping', EXPIRE: 'deixar expirar', SWITCH: 'trocar de modelo', COMPACT: 'compactar antes da pausa', RENEW: 'começar conversa nova',
}

/** Cache Intelligence: estado observado por modelo, próxima ação da manutenção e o que ela custou e evitou. */
export function cacheRows(s: State, v: CacheView): PanelRow[] {
  const k = s.keep
  const rows: PanelRow[] = [{ text: 'CACHE (estimado pela última resposta de cada modelo)' }]
  const seen = TIERS.filter(t => s.caches[t])
  if (!seen.length) rows.push({ text: '  estado: desconhecido até a próxima resposta' })
  for (const t of seen) {
    const e = s.caches[t]!
    const status = cacheStatus(e, v.now)
    const c = cacheCosts(e.tokens, t, e.ttl, v.prices)
    rows.push({ text: `  ${t}: ${STATUS[status]}${status === 'warm' ? `, expira em ${span(expiryOf(e) - v.now)}` : ''} · TTL ${e.ttl === '1h' ? '1 h' : '5 min'} · ${tokens(e.tokens)} tokens · reescrever ${fine(c.rewrite)}` })
  }
  rows.push(
    { text: `  trocas: ${s.warmSwitches} com cache reaproveitado, ${s.coldSwitches} com reescrita` },
    { text: '  preaquecimentos: 0 (só antecipam a escrita e custam mais uma leitura)', dim: true },
    { text: `  AutoKeepwarm: ${POLICY_NAME[v.policy]}` },
  )
  if (v.policy !== 'off') {
    rows.push(
      { text: `  próxima ação: ${STRATEGY[k.strategy]}${k.nextAt !== null && k.nextAt > v.now ? `, avaliação em ${span(k.nextAt - v.now)}` : ''}` },
      { text: `  motivo: ${k.reason}`, dim: true },
      { text: `  próximo ping: ${k.pingUsd === null ? 'n/d' : fine(k.pingUsd)} · orçamento restante: ${k.budgetLeft === null ? 'n/d' : fine(k.budgetLeft)}` },
    )
  }
  rows.push(
    { text: `  pings: ${k.pings} feitos, ${k.skipped} evitados · ${tokens(k.tokens)} tokens · ${fine(k.usd)}` },
    { text: `  economia líquida: ${fine(keepNetUsd(s))} (só retomadas comprovadas)` },
  )
  if (v.day) rows.push({ text: `  hoje, todas as sessões: ${v.day.pings} pings, ${fine(v.day.keepUsd)} gastos, ${fine(v.day.avoidedUsd)} evitados`, dim: true })
  return rows
}

/** A mesma seção em texto, para /autoswitch cache. */
export const keepText = (s: State, policy: Policy, day: DayLedger, now: number, prices: PriceTable): string =>
  cacheRows(s, { now, policy, prices, day }).map(r => r.text).join('\n')

/** Linhas do painel. Ausência de medida vira "indisponível", nunca zero. */
export function panelRows(m: PanelModel): PanelRow[] {
  const rows: PanelRow[] = [
    { text: `AUTOSWITCH · ${m.mode.toUpperCase()}` },
    { text: `sessão: ${m.sessionModel ?? 'indisponível'}`, dim: true },
    { text: '' },
    { text: 'ROTEAMENTO' },
    { text: `  modelo ativo: ${m.route ?? m.sessionModel ?? 'indisponível'}` },
    { text: `  recomendado: ${m.recommended ?? 'igual ao ativo'}` },
    { text: `  trocas: ${m.switches} · turnos: ${m.turns} (haiku ${m.turnsByTier.haiku}, sonnet ${m.turnsByTier.sonnet}, opus ${m.turnsByTier.opus})` },
    { text: '' },
    { text: 'FINOPS (preço de lista, não é fatura)' },
    { text: `  custo real: ${usd(m.costUsd)} + classificador ${usd(m.classifierUsd)}` },
    { text: `  efeito do plugin: ${usd(m.pluginUsd)}` },
    { text: `  contra ${m.baselineTier} fixo: ${usd(m.baselineUsd)}` },
    { text: `  previsto nas trocas: ${usd(m.forecastUsd)}`, dim: true },
    { text: '' },
    { text: 'CONTEXTO' },
    { text: `  última requisição: ${m.context === null ? 'indisponível' : `${tokens(m.context)} tokens`}` },
    { text: `  cache lido: ${m.cache === null ? 'indisponível' : `${Math.round(m.cache * 100)}%`}` },
  ]
  if (m.cacheRows.length) rows.push({ text: '' }, ...m.cacheRows)
  if (m.events.length) {
    rows.push({ text: '' }, { text: 'ATIVIDADE' })
    for (const ev of m.events) rows.push({ text: `  ${clock(ev.at)} ${LABEL[ev.type]}${ev.tier ? ` ${ev.tier}` : ''}`, dim: true })
  }
  return rows
}
