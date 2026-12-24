// Modelo de apresentação do painel: só lê estado e eventos já registrados pelo motor.
// Puro: não sabe de Claude Code nem de UI. Os números que não foram medidos saem como "indisponível".
import { type Mode, type State, type Tier } from './types'
import { pluginSavedUsd, savedUsd } from './cost'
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
}

export function panelModel(s: State, mode: Mode, baselineTier: Tier, events: readonly LiveEvent[]): PanelModel {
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
  }
}

export type PanelRow = { text: string; dim?: boolean }

const usd = (x: number): string => `US$ ${x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}`
const tokens = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)} mil` : String(n))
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
}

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
  if (m.events.length) {
    rows.push({ text: '' }, { text: 'ATIVIDADE' })
    for (const ev of m.events) rows.push({ text: `  ${clock(ev.at)} ${LABEL[ev.type]}${ev.tier ? ` ${ev.tier}` : ''}`, dim: true })
  }
  return rows
}
