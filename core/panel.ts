// Modelo de apresentação do painel: só lê estado e decisões já registrados pelo motor.
// Puro: não sabe de Claude Code nem de UI. Os números que não foram medidos saem como "indisponível".
import { type Mode, type State, type Tier } from './types'
import { pluginSavedUsd, savedUsd } from './cost'

export type PanelModel = {
  mode: Mode
  route: Tier | null
  sessionModel: string | null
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
  log: string[]
}

export function panelModel(s: State, mode: Mode, baselineTier: Tier, log: readonly string[]): PanelModel {
  return {
    mode,
    route: s.route,
    sessionModel: s.sessionModel,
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
    log: log.slice(0, 8),
  }
}

export type PanelRow = { text: string; dim?: boolean }

const usd = (x: number): string => `US$ ${x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}`
const tokens = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)} mil` : String(n))

/** Linhas do painel. Ausência de medida vira "indisponível", nunca zero. */
export function panelRows(m: PanelModel): PanelRow[] {
  const rows: PanelRow[] = [
    { text: `AUTOSWITCH · ${m.mode.toUpperCase()}` },
    { text: `sessão: ${m.sessionModel ?? 'indisponível'}`, dim: true },
    { text: '' },
    { text: 'ROTEAMENTO' },
    { text: `  modelo ativo: ${m.route ?? m.sessionModel ?? 'indisponível'}` },
    { text: `  trocas: ${m.switches} · turnos: ${m.turns} (haiku ${m.turnsByTier.haiku}, sonnet ${m.turnsByTier.sonnet}, opus ${m.turnsByTier.opus})` },
    { text: '' },
    { text: 'FINOPS (preço de lista, não é fatura)' },
    { text: `  custo real: ${usd(m.costUsd)} + classificador ${usd(m.classifierUsd)}` },
    { text: `  efeito do plugin: ${usd(m.pluginUsd)}` },
    { text: `  contra ${m.baselineTier} fixo: ${usd(m.baselineUsd)}` },
    { text: `  previsto nas trocas: ${usd(m.forecastUsd)}`, dim: true },
    { text: '' },
    { text: 'CONTEXTO' },
    { text: `  contexto da última requisição: ${m.context === null ? 'indisponível' : `${tokens(m.context)} tokens`}` },
  ]
  if (m.log.length) {
    rows.push({ text: '' }, { text: 'ÚLTIMAS DECISÕES' }, ...m.log.map(text => ({ text: `  ${text}`, dim: true })))
  }
  return rows
}
