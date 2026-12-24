// Visões de leitura do /autoswitch: stats, history, context, config e report.
// Puro e determinístico: só formata o estado e os eventos já gravados. Nenhuma chamada ao modelo.
import { pluginSavedUsd, savedUsd } from './cost'
import type { LiveEvent } from './live'
import type { Config, State } from './types'

const usd = (x: number): string => `US$ ${x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}`
const pct = (x: number | null | undefined): string => (x === null || x === undefined ? 'n/d' : `${Math.round(x * 100)}%`)
const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8)

export function statsText(s: State, cfg: Config, events: readonly LiveEvent[]): string {
  const count = (t: LiveEvent['type']) => events.filter(e => e.type === t).length
  const turns = s.turns || 0
  const rate = (n: number) => (turns > 0 ? `${Math.round((100 * n) / turns)}%` : 'n/d')
  return [
    `AUTOSWITCH · ${cfg.mode.toUpperCase()} · referência ${cfg.baselineTier}`,
    `turnos medidos: ${turns} (haiku ${s.turnsByTier.haiku}, sonnet ${s.turnsByTier.sonnet}, opus ${s.turnsByTier.opus})`,
    `trocas solicitadas: ${s.switches} (${rate(s.switches)} dos turnos)`,
    `eventos recentes (${events.length}):`,
    `trocas recomendadas e não feitas: ${count('MODEL_RECOMMENDED')}`,
    `retidas: ${count('MODEL_RETAINED')} · proteção de cache: ${count('CACHE_PROTECTED')} · trocas confirmadas: ${count('MODEL_SWITCH_CONFIRMED')} · falhas: ${count('MODEL_SWITCH_FAILED')}`,
    `escolhas suas (troca manual): ${count('MANUAL_OVERRIDE')} · compactações vistas: ${count('CONTEXT_COMPACTED')}`,
    `equivalente API: ${usd(s.costUsd)} + classificador US$ ${s.classifierUsd.toFixed(5)} + manutenção de cache US$ ${s.keep.usd.toFixed(4)} (evitou ${usd(s.keep.avoidedUsd)})`,
    `trocas com cache reaproveitado: ${s.warmSwitches} · com reescrita: ${s.coldSwitches}`,
    `efeito do plugin: ${usd(pluginSavedUsd(s))} · contra ${cfg.baselineTier} fixo: ${usd(savedUsd(s))}`,
    `subagentes à parte: ${s.agentTokens} tokens, ${usd(s.agentUsd)} · sem preço: ${s.unpriced} passos e ${s.unknownClassifications} classificações`,
    'preço de lista sobre tokens reais; não é fatura',
  ].join('\n')
}

export function historyText(events: readonly LiveEvent[], limit = 20): string {
  if (!events.length) return 'nenhum evento nesta sessão ainda.'
  const shown = events.slice(-limit)
  return [
    `últimos ${shown.length} de ${events.length} eventos:`,
    ...shown.map(e => `  ${clock(e.at)} ${e.type}${e.from ? ` ${e.from}→` : e.tier ? ' ' : ''}${e.tier ?? ''} · ${e.reason}`),
  ].join('\n')
}

export function contextText(s: State, cfg: Config): string {
  const last = s.last
  const ctx = last?.context ?? null
  const win = s.window
  const share = ctx !== null && win ? `${Math.round((100 * ctx) / win)}% da janela de ${win.toLocaleString('pt-BR')} tokens` : 'n/d'
  return [
    `última requisição: ${ctx === null ? 'n/d' : `${ctx.toLocaleString('pt-BR')} tokens`} (${share})`,
    `limite de contexto configurado: ${cfg.contextLimit.toLocaleString('pt-BR')} tokens`,
    `cache lido na última requisição: ${pct(last?.cache)}`,
    `modelo recomendado: ${s.recommended ?? 'igual ao ativo'}`,
    'com contexto acima do limite, o plugin evita subir de modelo com cache quente',
  ].join('\n')
}

export function configText(cfg: Config): string {
  return [
    `modo: ${cfg.mode}`,
    `padrão: ${cfg.defaultTier} · faixa: ${cfg.minTier} a ${cfg.maxTier} · referência: ${cfg.baselineTier}`,
    `limite de contexto: ${cfg.contextLimit} tokens · teto do Haiku: ${cfg.haikuMaxContext} tokens`,
    `intervalo entre trocas: ${cfg.cooldown} prompts · silêncio após troca manual: ${cfg.manualSilence} prompts`,
    `turnos esperados por troca: ${cfg.expectedTurns}`,
    `classificador: ${cfg.useClassifier ? 'ligado' : 'desligado'}`,
    `releituras deduplicadas: ${cfg.dedupeReads ? 'ligado' : 'desligado'}`,
    `linha de status: ${cfg.statusLine === false ? 'desligada' : 'ligada'}`,
    `regras extras: ${cfg.extraRules.length}`,
    `AutoKeepwarm (opção; o painel e o comando valem sobre ela): ${cfg.autoKeepwarm ?? 'off'}`,
    `aviso de envio a frio: ${cfg.coldGuard ?? 'warn'} a partir de US$ ${cfg.coldGuardUsd ?? 1}`,
    'mude com /autoswitch on, off ou dry-run; as demais opções são do plugin (userConfig).',
  ].join('\n')
}

/** Relatório em Markdown para copiar ou colar. Não grava arquivo. */
export function reportMarkdown(s: State, cfg: Config, events: readonly LiveEvent[], now: number): string {
  const day = new Date(now).toISOString().slice(0, 10)
  return [
    `# Relatório Autoswitch · ${day}`,
    '',
    '## Resumo',
    '```',
    statsText(s, cfg, events),
    '```',
    '',
    '## Contexto',
    '```',
    contextText(s, cfg),
    '```',
    '',
    '## Configuração',
    '```',
    configText(cfg),
    '```',
    '',
    '## Últimos eventos',
    '```',
    historyText(events, 20),
    '```',
    '',
    'Valores em US$ de preço de lista. Métricas sem medida aparecem como n/d.',
  ].join('\n')
}
