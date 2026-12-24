// Subir para o Opus é decisão da pessoa: aqui ficam a regra e o texto da pergunta. Puro.
import { why } from './panel'
import { priceAt, type PriceTable } from './pricing'
import type { Config, Decision, Tier } from './types'

/** `ask` pergunta a cada subida; `never` foi escolhido pela pessoa nesta conversa. */
export type OpusAnswer = 'ask' | 'never'

/** Quem escolheu o Opus na sessão já decidiu; e com o mínimo em Opus não há alternativa a oferecer. */
export const needsApproval = (target: Tier, session: Tier | undefined, cfg: Config): boolean =>
  cfg.confirmOpus !== false && target === 'opus' && session !== 'opus' && cfg.minTier !== 'opus'

/** A mesma configuração sem o Opus, para decidir de novo quando a pessoa não o quer. */
export const withoutOpus = (cfg: Config): Config => ({ ...cfg, maxTier: cfg.maxTier === 'opus' ? 'sonnet' : cfg.maxTier })

export const OPUS_OPTIONS = { yes: 'Usar o Opus', no: 'Não usar agora', never: 'Não perguntar mais nesta conversa' } as const

const times = (x: number): string => (Math.round(x * 10) / 10).toString().replace('.', ',')

/** Por que o plugin quer subir e quanto isso custa a mais. `word` é o trecho do pedido que disparou a regra. */
export function opusQuestion(d: Decision, from: Tier, contextTokens: number, cfg: Config, prices: PriceTable, word?: string): string {
  const a = priceAt(from, contextTokens, prices), b = priceAt('opus', contextTokens, prices)
  const extra = -d.estSavingUsd
  return [
    `Subir do ${from === 'haiku' ? 'Haiku' : 'Sonnet'} para o Opus?`,
    `Motivo: ${why(d.reason)}${word ? ` ("${word}" no texto)` : ''}.`,
    `Preço de lista: ${times(b.output / a.output)}x na saída e ${times(b.cacheRead / a.cacheRead)}x na leitura do cache${extra > 0 ? `; cerca de US$ ${extra.toFixed(2)} a mais em ${cfg.expectedTurns} turnos (estimativa)` : ''}.`,
    'Enviar com o Opus?',
  ].join(' ')
}
