// Núcleo agnóstico de agente: nada aqui importa 'claude-code' nem usa `$`.

export type Tier = 'haiku' | 'sonnet' | 'opus'
export const TIERS: readonly Tier[] = ['haiku', 'sonnet', 'opus']

export type Mode = 'off' | 'dry-run' | 'auto'

/** Resultado do classificador barato (ou undefined quando indisponível). */
export type Complexity = 'simple' | 'standard' | 'hard' | 'unclear'

export type Rule = {
  /** Expressão regular (sem barras), aplicada ao texto em minúsculas. */
  pattern: string
  tier: Tier
  /** Regra forte: vale mesmo com cooldown e contexto grande. */
  strong?: boolean
}

export type Config = {
  mode: Mode
  defaultTier: Tier
  minTier: Tier
  maxTier: Tier
  /** Acima deste contexto (tokens) com cache quente, não sobe além do modelo do usuário sem regra forte ou retrabalho. */
  contextLimit: number
  /** Modelo de referência para medir a economia (o que você usaria sem o plugin). */
  baselineTier: Tier
  /** Prompts mínimos entre duas trocas. */
  cooldown: number
  /** Prompts em silêncio depois de o usuário trocar o modelo na mão. */
  manualSilence: number
  /** Turnos futuros assumidos para estimar a economia de uma troca. */
  expectedTurns: number
  /** Acima deste contexto o piso é o Sonnet (janela do Haiku 4.5, usado em Bedrock/Vertex/Foundry). */
  haikuMaxContext: number
  useClassifier: boolean
  extraRules: Rule[]
  /** Desligado por padrão: troca releituras idênticas de arquivo por uma referência curta. */
  dedupeReads?: boolean
  /** Liga a linha de status do plugin no terminal, composta com a sua. */
  statusLine?: boolean
}

export type State = {
  promptsSinceSwitch: number
  silenceLeft: number
  strikes: number
  switches: number
  /** Economia estimada acumulada, em US$ (estimativa, não é fatura). */
  estSavedUsd: number
  /** Medição real por turno: custo no modelo usado e na referência. */
  turns: number
  costUsd: number
  baselineUsd: number
  turnsByTier: Record<Tier, number>
  /** Os mesmos turnos se o plugin não tivesse mexido no modelo da sessão. */
  sessionUsd: number
  /** Custo do classificador, já fora de `costUsd`. */
  classifierUsd: number
  /** Modelo que o plugin aplica às requisições; null = o da sessão. */
  route: Tier | null
  /** Modelo da tarefa antes de uma consulta rápida no Haiku; é para ele que se volta. */
  resume: Tier | null
  /** Último modelo de sessão visto; mudou = o usuário trocou. */
  sessionModel: string | null
  /** Última requisição medida, para achar a recriação de cache causada por troca. */
  last: { tier: Tier; context: number; routed: boolean; cache?: number | null } | null
  /** Janela de contexto do modelo da sessão, em tokens; null antes da primeira medida. */
  window: number | null
  /** Modelo que o motor recomendou no último prompt, quando difere do ativo (dry-run ou troca não feita). */
  recommended: Tier | null
}

export type Input = {
  prompt: string
  /** Modelo em uso agora (a rota do plugin, se houver; senão o da sessão). */
  currentTier: Tier | undefined
  /** Modelo que o usuário escolheu na sessão; ausente = igual a `currentTier`. */
  sessionTier?: Tier
  contextTokens: number
  cacheWarm: boolean
  cacheTtl?: '5m' | '1h'
  classified?: Complexity
  /** O classificador foi chamado e não respondeu: sem evidência, não troca. */
  classifierFailed?: boolean
}

export type Decision = {
  /** Modelo em uso quando a decisão foi tomada. */
  from?: Tier
  target: Tier
  /** Verdadeiro quando o plugin quer trocar (e o modo permite). */
  shouldSwitch: boolean
  /** O que ele faria ignorando o modo (usado em dry-run). */
  wouldSwitch: boolean
  reason: string
  source: 'rule' | 'classifier' | 'default' | 'none'
  estSavingUsd: number
}

export const DEFAULT_CONFIG: Config = {
  mode: 'dry-run',
  defaultTier: 'sonnet',
  baselineTier: 'opus',
  minTier: 'haiku',
  maxTier: 'opus',
  contextLimit: 120_000,
  cooldown: 4,
  manualSilence: 6,
  expectedTurns: 8,
  haikuMaxContext: 150_000,
  useClassifier: true,
  extraRules: [],
}

export const initialState = (): State => ({
  promptsSinceSwitch: 99,
  silenceLeft: 0,
  strikes: 0,
  switches: 0,
  estSavedUsd: 0,
  turns: 0,
  costUsd: 0,
  baselineUsd: 0,
  turnsByTier: { haiku: 0, sonnet: 0, opus: 0 },
  sessionUsd: 0,
  classifierUsd: 0,
  route: null,
  resume: null,
  sessionModel: null,
  last: null,
  window: null,
  recommended: null,
})

/** Estado salvo por uma versão anterior pode não ter os campos novos: completa com os iniciais. */
export const normalizeState = (raw: Partial<State> | undefined): State => {
  const d = initialState()
  const s = { ...d, ...raw, turnsByTier: { ...d.turnsByTier, ...(raw?.turnsByTier ?? {}) } }
  // Sessão medida por versão anterior: sem o contrafactual, assume efeito zero até aqui.
  if (raw && raw.sessionUsd === undefined) s.sessionUsd = s.costUsd
  return s
}
