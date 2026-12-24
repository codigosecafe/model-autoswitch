import { DEFAULT_PRICES, expectedSaving, type PriceTable } from './pricing'
import { switchKind } from './cache'
import { isContinuation, isRework, matchRules, tierForComplexity } from './rules'
import { TIERS, type Config, type Decision, type Input, type State, type Tier } from './types'

/** Nível de um id de modelo (`claude-sonnet-5-5`, `sonnet`, ...); undefined se desconhecido. */
export function tierOf(modelId: string | undefined): Tier | undefined {
  const id = (modelId ?? '').toLowerCase()
  return TIERS.find(t => id === t || id.startsWith(t + '[') || id.includes('claude-' + t) || id.includes('claude-3-5-' + t) || id.includes('claude-3-' + t))
}

const rank = (t: Tier): number => TIERS.indexOf(t)
const clamp = (t: Tier, min: Tier, max: Tier): Tier =>
  rank(t) < rank(min) ? min : rank(t) > rank(max) ? max : t
const bump = (t: Tier): Tier => TIERS[Math.min(rank(t) + 1, TIERS.length - 1)]!

const keep = (target: Tier, reason: string): Decision => ({
  target,
  shouldSwitch: false,
  wouldSwitch: false,
  reason,
  source: 'none',
  estSavingUsd: 0,
  cache: 'RETAIN',
})

/**
 * Decide o modelo para um prompt. Pura: não chama modelo, não toca em estado.
 * O adaptador roda o classificador antes (só se `needsClassifier`) e passa `classified`.
 */
export function decide(
  input: Input,
  cfg: Config,
  state: State,
  prices: PriceTable = DEFAULT_PRICES,
): Decision {
  const current = input.currentTier
  if (cfg.mode === 'off') return keep(current ?? cfg.defaultTier, 'mode off')
  if (current === undefined) return keep(cfg.defaultTier, 'current model unknown')

  const session = input.sessionTier ?? current

  // 1. alvo: regra > classificador > padrão; sem evidência nova, fica onde está
  const hit = matchRules(input.prompt, cfg.extraRules)
  // O Haiku da rota serve à consulta, não à tarefa: sem evidência nova, volta-se ao modelo dela.
  const task = taskTier(current, session, state)
  let target: Tier
  let source: Decision['source']
  let why: string
  if (!hit && (isContinuation(input.prompt) || isRework(input.prompt))) {
    target = task
    source = 'none'
    why = 'continuation: same task'
  } else if (hit) {
    target = hit.tier
    source = 'rule'
    why = hit.reason
  } else if (input.classified === 'unclear') {
    target = task
    source = 'classifier'
    why = 'depends on the conversation'
  } else if (input.classified) {
    target = tierForComplexity(input.classified)
    source = 'classifier'
    why = `classified ${input.classified}`
  } else if (input.classifierFailed) {
    target = task
    source = 'none'
    why = 'classifier unavailable'
  } else {
    target = cfg.defaultTier
    source = 'default'
    why = 'default tier'
  }

  // 2. retrabalho repetido sobe um nível
  const escalate = isRework(input.prompt) && state.strikes >= 1
  if (escalate) {
    target = bump(rank(target) < rank(current) ? current : target)
    why += ' + rework escalation'
  }
  target = clamp(target, cfg.minTier, cfg.maxTier)
  // Haiku 4.5 tem janela menor e o 5.5 custa 5x acima de 100k: com contexto grande, o piso é o Sonnet.
  if (target === 'haiku' && input.contextTokens > cfg.haikuMaxContext) {
    target = clamp('sonnet', cfg.minTier, cfg.maxTier)
    why += ` (context ${Math.round(input.contextTokens / 1000)}k too big for haiku: sonnet floor)`
  }

  if (target === current) return { ...keep(current, `${why}: already on ${current}`), source }

  const strong = hit?.strong === true
  const goingUp = rank(target) > rank(current)

  // 3. o usuário trocou na mão há pouco
  if (state.silenceLeft > 0) return { ...keep(current, 'manual /model respected'), source }

  // Voltar ao modelo que o usuário escolheu, ou subir por retrabalho, não espera nem depende de custo.
  const protectsQuality = goingUp && (strong || escalate || rank(target) <= Math.max(rank(session), rank(task)))

  // 4. cooldown
  if (state.promptsSinceSwitch < cfg.cooldown && !protectsQuality) {
    return { ...keep(current, 'cooldown'), source }
  }

  // 5. custo: descer precisa dar lucro contando a reescrita do cache; subir além do usuário, só com contexto pequeno
  const targetWarm = input.warm?.[target] ?? 0
  const kind = switchKind(true, targetWarm, input.contextTokens)
  const saving = expectedSaving(
    current,
    target,
    {
      contextTokens: input.contextTokens,
      cacheWarm: input.cacheWarm,
      cacheTtl: input.cacheTtl ?? '5m',
      // Consulta rápida: vale por um prompt, depois a tarefa volta ao modelo dela.
      turns: target === 'haiku' ? 1 : cfg.expectedTurns,
      targetWarm,
      returns: target === 'haiku',
    },
    prices,
  )
  const big = input.cacheWarm && input.contextTokens > cfg.contextLimit && kind === 'COLD_SWITCH'
  if (goingUp ? !protectsQuality && big : saving <= 0 || !Number.isFinite(saving)) {
    return { ...keep(current, `context ${Math.round(input.contextTokens / 1000)}k ${input.cacheWarm ? 'warm' : 'cold'}: switch not worth it`), source }
  }

  const wouldSwitch = true
  return {
    from: current,
    target,
    wouldSwitch,
    shouldSwitch: wouldSwitch && cfg.mode === 'auto',
    reason: why,
    source,
    estSavingUsd: saving,
    cache: kind,
  }
}

/** Modelo da tarefa em andamento. No Haiku por rota do plugin, é o de antes da consulta (ou o da sessão). */
const taskTier = (current: Tier, session: Tier, state: State): Tier =>
  current === 'haiku' && session !== 'haiku' ? (state.resume ?? session) : current

/**
 * Prompt digitado com um turno rodando: só regras locais e só para cima, até o modelo da tarefa ou da sessão.
 * Devolve o novo modelo, ou undefined para não mexer.
 */
export function midTurnUpgrade(prompt: string, route: Tier, session: Tier, cfg: Config, state: State): Tier | undefined {
  const hit = matchRules(prompt, cfg.extraRules)
  const task = taskTier(route, session, state)
  const top = rank(session) > rank(task) ? session : task
  const want = hit ? clamp(hit.tier, cfg.minTier, cfg.maxTier) : task
  const target = rank(want) > rank(top) ? top : want
  return rank(target) > rank(route) ? target : undefined
}

/** O adaptador deve rodar o classificador? Só se nenhuma regra decide e ele está ligado. */
export const needsClassifier = (prompt: string, cfg: Config): boolean =>
  cfg.mode !== 'off' &&
  cfg.useClassifier && cfg.minTier !== cfg.maxTier &&
  matchRules(prompt, cfg.extraRules) === undefined &&
  !isContinuation(prompt) && !isRework(prompt)

/** A política queria trocar e uma trava segurou. */
export const isHeld = (d: Pick<Decision, 'wouldSwitch' | 'reason'>): boolean =>
  !d.wouldSwitch && /switch not worth it|^cooldown$|^manual \/model respected$/.test(d.reason)

/** Atualiza o estado depois de um prompt tratado. */
export function afterPrompt(state: State, prompt: string, d: Decision, didSwitch: boolean): State {
  return {
    ...state,
    promptsSinceSwitch: didSwitch ? 0 : state.promptsSinceSwitch + 1,
    silenceLeft: Math.max(0, state.silenceLeft - 1),
    strikes: isRework(prompt) ? state.strikes + 1 : isContinuation(prompt) ? state.strikes : 0,
    switches: state.switches + (didSwitch ? 1 : 0),
    resume: didSwitch ? (d.target === 'haiku' ? (d.from ?? null) : null) : state.resume,
    estSavedUsd: state.estSavedUsd + (didSwitch ? d.estSavingUsd : 0),
    tally: {
      ...state.tally,
      up: state.tally.up + (didSwitch && d.from && rank(d.target) > rank(d.from) ? 1 : 0),
      down: state.tally.down + (didSwitch && d.from && rank(d.target) < rank(d.from) ? 1 : 0),
      held: state.tally.held + (isHeld(d) ? 1 : 0),
      advised: state.tally.advised + (d.wouldSwitch && !didSwitch ? 1 : 0),
      reworks: state.tally.reworks + (isRework(prompt) ? 1 : 0),
      escalations: state.tally.escalations + (didSwitch && d.reason.includes('rework escalation') ? 1 : 0),
    },
  }
}

/** O usuário trocou o modelo: a rota do plugin cai e ele fica quieto por `manualSilence` prompts. */
export const onManualSwitch = (state: State, cfg: Config): State => ({
  ...state,
  silenceLeft: cfg.manualSilence,
  promptsSinceSwitch: 0,
  route: null,
  resume: null,
})
