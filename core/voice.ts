// A voz do autoswitch: cada decisão vira uma frase em primeira pessoa. Puro, sem LLM e sem texto de prompt.
import type { Config, State, Tier } from './types'
import type { EventType, LiveEvent } from './live'

const NAME: Record<Tier, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }
const prompts = (n: number): string => (n === 1 ? '1 pedido' : `${n} pedidos`)

/** O que levou à escolha, por trecho do motivo da política. */
const CAUSE: readonly [RegExp, string][] = [
  [/classified simple|simple request/, 'esse pedido é simples'],
  [/classified standard/, 'é uma tarefa comum'],
  [/classified hard|hard reasoning keyword/, 'esse pedido exige raciocínio mais forte'],
  [/high risk operation/, 'essa operação é de alto risco'],
  [/stack trace/, 'veio um erro com pilha de chamadas para investigar'],
  [/continuation: same task/, 'é continuação da mesma tarefa'],
  [/depends on the conversation/, 'esse pedido sozinho não diz o quanto é difícil'],
  [/classifier unavailable/, 'o classificador não respondeu e eu não troco sem evidência'],
  [/default tier/, 'nenhuma regra decidiu, então sigo o modelo padrão'],
  [/^rule \//, 'uma regra sua manda assim'],
]

function cause(reason: string): string {
  if (/rework escalation/.test(reason)) return 'você relatou falha de novo e a qualidade pesa mais que o custo'
  return CAUSE.find(([re]) => re.test(reason))?.[1] ?? reason
}

function stayed(e: LiveEvent, s: State, cfg: Config, isLatest: boolean): string {
  const at = e.tier ? `Fiquei no ${NAME[e.tier]}` : 'Não mexi no modelo'
  const refused = '; opus not approved'
  if (e.reason.endsWith(refused)) return e.tier === 'opus' ? stayed({ ...e, reason: e.reason.slice(0, -refused.length) }, s, cfg, isLatest) : `${at}: o Opus depende do seu sim, e ele não veio.`
  const { reason } = e
  if (reason === 'mode off') return 'Estou desligado.'
  if (reason === 'current model unknown') return 'Não conheço o modelo desta sessão, então não mexo nele.'
  if (reason === 'cooldown') return `${at}: troquei há pouco e espero ${prompts(cfg.cooldown)} entre uma troca e outra.`
  if (reason === 'manual /model respected') {
    return `${at} porque você escolheu esse modelo.${isLatest && s.silenceLeft > 0 ? ` Volto a opinar daqui a ${prompts(s.silenceLeft)}.` : ''}`
  }
  const costly = /^context (\d+)k (warm|cold): switch not worth it$/.exec(reason)
  if (costly) {
    return costly[2] === 'warm'
      ? `${at}: trocar agora reescreveria ${costly[1]} mil tokens de cache e sairia mais caro.`
      : `${at}: com ${costly[1]} mil tokens de conversa, a troca não se paga.`
  }
  const big = /\(context (\d+)k too big for haiku/.exec(reason)
  if (big) return `${at}: ${cause(reason)}, mas com ${big[1]} mil tokens de conversa eu não uso o Haiku. Mudou de assunto? Um /clear me deixa descer.`
  return `${at}: ${cause(reason)}.`
}

const SPOKEN: readonly EventType[] = ['MODEL_RECOMMENDED', 'MODEL_SWITCH_REQUESTED', 'MODEL_SWITCH_FAILED', 'MODEL_RETAINED', 'MANUAL_OVERRIDE']

function say(e: LiveEvent, i: number, all: readonly LiveEvent[], s: State, cfg: Config, isLatest: boolean): string {
  const path = e.from && e.tier ? `do ${NAME[e.from]} para o ${NAME[e.tier]}` : e.tier ? `para o ${NAME[e.tier]}` : 'de modelo'
  switch (e.type) {
    case 'MODEL_SWITCH_REQUESTED': {
      // Só digo que passei depois que a API respondeu com o modelo pedido.
      const later = all.slice(i + 1).find(x => x.type.startsWith('MODEL_SWITCH_'))
      return `${later?.type === 'MODEL_SWITCH_CONFIRMED' && later.tier === e.tier ? 'Passei' : 'Pedi para passar'} ${path}: ${cause(e.reason)}.`
    }
    case 'MODEL_RECOMMENDED': return `Eu passaria ${path}: ${cause(e.reason)}. Estou só avisando; /autoswitch on me deixa trocar.`
    case 'MODEL_SWITCH_FAILED': return `A troca não deu certo: ${e.reason}.`
    case 'MANUAL_OVERRIDE': return /^você /.test(e.reason) ? `${e.reason[0]!.toUpperCase()}${e.reason.slice(1)}.` : `Você mudou o modelo${e.tier ? ` para o ${NAME[e.tier]}` : ''}; quem manda é você.`
    default: return stayed(e, s, cfg, isLatest)
  }
}

export type Speech = { at: number | null; text: string }

/** As últimas decisões, da mais nova para a mais antiga. Frases iguais seguidas contam uma vez, com a hora da mais nova. */
export function speech(s: State, cfg: Config, events: readonly LiveEvent[], cap: number): Speech[] {
  if (cfg.mode === 'off') return [{ at: null, text: 'Estou desligado nesta sessão. Com /autoswitch on eu volto a escolher o modelo.' }]
  const out: Speech[] = []
  for (let i = events.length - 1; i >= 0 && out.length < cap; i--) {
    const e = events[i]!
    if (!SPOKEN.includes(e.type)) continue
    const text = say(e, i, events, s, cfg, out.length === 0)
    if (out.at(-1)?.text !== text) out.push({ at: e.at, text })
  }
  return out.length ? out : [{ at: null, text: 'Ainda não avaliei nenhum pedido. Depois do próximo eu conto o que decidi e por quê.' }]
}
