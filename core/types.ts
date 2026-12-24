// Núcleo agnóstico de agente: nada aqui importa 'claude-code' nem usa `$`.
import type { CacheRegistry, Policy, Strategy, SwitchKind } from './cache'
import type { Level } from './efficiency'

export type Tier = 'haiku' | 'sonnet' | 'opus'
export const TIERS: readonly Tier[] = ['haiku', 'sonnet', 'opus']

export type Mode = 'off' | 'dry-run' | 'auto'

/** Resultado do classificador barato (ou undefined quando indisponível). */
export type Complexity = 'simple' | 'standard' | 'hard' | 'unclear'

export type Rule = {
  /** Expressão regular (sem barras), aplicada ao texto em minúsculas. */
  pattern: string
  tier: Tier
  /** Regra forte permite subir mesmo com cooldown e contexto grande. */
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
  /** Subir para o Opus só com a confirmação da pessoa. Ausente = ligado. */
  confirmOpus?: boolean
  /** Desligado por padrão: troca releituras idênticas de arquivo por uma referência curta. */
  dedupeReads?: boolean
  /** Nível das respostas; só altera o que o modelo recebe no modo auto. */
  responseEfficiency?: Level
  /** Liga a linha de status do plugin no terminal, composta com a sua. */
  statusLine?: boolean
  /** Abre o painel em toda sessão, até a pessoa escolher outra coisa no próprio painel. */
  autoOpen?: boolean
  /** Manutenção automática do cache em pausas. Desligada até o usuário escolher uma política. */
  autoKeepwarm?: Policy
  /** Tetos de manutenção em US$ de lista; 0 = calculado pelo plugin. */
  keepwarmDailyUsd?: number
  keepwarmSessionUsd?: number
  /** Antes de um envio que reescreve o cache expirado: nada, aviso ou pergunta. */
  coldGuard?: 'off' | 'warn' | 'ask'
  /** Reescrita mínima, em US$ de lista, para o aviso ou a pergunta. */
  coldGuardUsd?: number
}

/** Situação da manutenção do cache nesta sessão. */
export type KeepState = {
  pings: number
  /** Pings que o motor avaliou e não mandou. */
  skipped: number
  tokens: number
  usd: number
  /** Reescritas evitadas, só com retomada quente comprovada. */
  avoidedUsd: number
  pauseUsd: number
  pausePings: number
  /** Fim da última atividade da conversa; 0 = nunca. */
  idleSince: number
  /** Quando o cache teria expirado sem pings. */
  naturalExpiry: number
  lastPing: { usd: number; tokens: number } | null
  /** Próxima avaliação; null sem nenhuma marcada. */
  nextAt: number | null
  strategy: Strategy
  reason: string
  pingUsd: number | null
  budgetLeft: number | null
}

/** Contagens desta sessão, só para explicar o que aconteceu. Nenhuma decisão depende delas. */
export type Tally = {
  up: number
  down: number
  /** Trocas que a política quis e uma trava segurou (custo, cooldown ou silêncio). */
  held: number
  /** Trocas que o dry-run só recomendou. */
  advised: number
  /** Prompts que relataram falha da resposta anterior. */
  reworks: number
  /** Subidas por retrabalho repetido. */
  escalations: number
  /** Rota que falhou ou foi respondida por outro modelo. */
  fallbacks: number
  compactions: number
  /** Releituras trocadas por referência, e os tokens que elas trariam (tamanho do arquivo ÷ 4). */
  stubs: number
  stubTokens: number
  input: number
  output: number
  read: number
  write: number
}
/** Última troca confirmada pela API e o que ela custou no cache. */
export type SwitchRecord = { at: number; from: Tier; to: Tier; reason: string; read: number; write: number; recacheUsd: number }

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
  costByTier: Record<Tier, number>
  agentUsd: number
  agentTokens: number
  unpriced: number
  unknownClassifications: number
  recentSteps: string[]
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
  last: { sessionModel?: string; tier: Tier; context: number; routed: boolean; cache?: number | null } | null
  /** Contexto que o modelo da rota já tinha em cache ao abrir a conversa. O da sessão teria de escrevê-lo: não é custo da volta. */
  borrowed: number
  /** Janela de contexto do modelo da sessão, em tokens; null antes da primeira medida. */
  window: number | null
  /** Modelo que o motor recomendou no último prompt, quando difere do ativo (dry-run ou troca não feita). */
  recommended: Tier | null
  /** Cache observado por modelo nesta conversa. */
  caches: CacheRegistry
  keep: KeepState
  /** Trocas cuja primeira requisição leu (ou reescreveu) o cache do destino. */
  warmSwitches: number
  coldSwitches: number
  tally: Tally
  lastSwitch: SwitchRecord | null
  /** Contexto no fim de cada turno, do mais antigo ao mais novo (até TRAIL_CAP). */
  trail: number[]
}

export const TRAIL_CAP = 24

export type Input = {
  prompt: string
  /** Modelo em uso agora (a rota do plugin, se houver; senão o da sessão). */
  currentTier: Tier | undefined
  /** Modelo que o usuário escolheu na sessão; ausente = igual a `currentTier`. */
  sessionTier?: Tier
  contextTokens: number
  cacheWarm: boolean
  cacheTtl?: '5m' | '1h'
  /** Tokens que cada modelo ainda leria do próprio cache. */
  warm?: Partial<Record<Tier, number>>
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
  /** Como a troca encontra o cache do destino. */
  cache?: SwitchKind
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
  useClassifier: false,
  extraRules: [],
  confirmOpus: true,
  responseEfficiency: 'auto',
  autoKeepwarm: 'off',
  keepwarmDailyUsd: 0,
  keepwarmSessionUsd: 0,
  coldGuard: 'warn',
  coldGuardUsd: 1,
}

export const initialKeep = (): KeepState => ({
  pings: 0, skipped: 0, tokens: 0, usd: 0, avoidedUsd: 0, pauseUsd: 0, pausePings: 0, idleSince: 0, naturalExpiry: 0,
  lastPing: null, nextAt: null, strategy: 'KEEP', reason: 'aguardando a primeira resposta', pingUsd: null, budgetLeft: null,
})

export const initialTally = (): Tally => ({
  up: 0, down: 0, held: 0, advised: 0, reworks: 0, escalations: 0, fallbacks: 0, compactions: 0, stubs: 0, stubTokens: 0, input: 0, output: 0, read: 0, write: 0,
})

export const initialState = (): State => ({
  promptsSinceSwitch: 99,
  silenceLeft: 0,
  strikes: 0,
  switches: 0,
  estSavedUsd: 0,
  turns: 0,
  costUsd: 0,
  baselineUsd: 0,
  costByTier: { haiku: 0, sonnet: 0, opus: 0 },
  agentUsd: 0, agentTokens: 0, unpriced: 0, unknownClassifications: 0, recentSteps: [],
  turnsByTier: { haiku: 0, sonnet: 0, opus: 0 },
  sessionUsd: 0,
  classifierUsd: 0,
  route: null,
  resume: null,
  sessionModel: null,
  last: null,
  borrowed: 0,
  window: null,
  recommended: null,
  caches: {},
  keep: initialKeep(),
  warmSwitches: 0,
  coldSwitches: 0,
  tally: initialTally(),
  lastSwitch: null,
  trail: [],
})

/** Estado salvo por uma versão anterior pode não ter os campos novos: completa com os iniciais. */
export const normalizeState = (raw: Partial<State> | undefined): State => {
  const d = initialState()
  const s = { ...d, ...raw, turnsByTier: { ...d.turnsByTier, ...(raw?.turnsByTier ?? {}) }, keep: { ...d.keep, ...(raw?.keep ?? {}) }, tally: { ...d.tally, ...(raw?.tally ?? {}) } }
  // Sessão medida por versão anterior: sem o contrafactual, assume efeito zero até aqui.
  if (raw && raw.sessionUsd === undefined) s.sessionUsd = s.costUsd
  return s
}
