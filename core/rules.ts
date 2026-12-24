import type { Complexity, Rule, Tier } from './types'

// Regras padrão, genéricas, em inglês e português. Aplicadas ao texto em minúsculas.
// Letras acentuadas: usar \p{L} (o \w do JS é só ASCII e perde "segurança", "memória").
// Leves só valem em prompts curtos e começando pela intenção, para não errar em prompts longos.
const LIGHT_MAX_CHARS = 220

const LIGHT: string[] = [
  '^\\s*(git\\s+(status|log|diff|branch|stash)|ls|pwd)\\b',
  '^\\s*(status|list|liste|listar|show|mostre|mostrar|quais|which|how many|quantos|quantas)\\b',
  '^\\s*(rename|renomeie|renomear|format|formate|formatar|translate|traduza|traduzir)\\b',
  '^\\s*(commit message|mensagem de commit|what does this (line|function)|o que (faz|significa))\\b',
  '^\\s*(explain|explique|explica)\\s+(this|esse|essa|isto|o)\\b',
]

// Uma ação irreversível não vira consulta simples só porque começa com "show" ou "liste".
const HIGH_RISK = /\b(?:drop\s+(?:table|database)|data loss|perda de dados|privilege escalation|escalada de privil[eé]gios)\b/iu
const PRODUCTION = /\b(?:prod(?:uction)?|produ[cç][aã]o)\b/iu
const MUTATION = /\b(?:rollback|migration|migra[cç][aã]o|delet\p{L}*|apag\p{L}*|exclu\p{L}*)\b/iu

const HEAVY: string[] = [
  '\\b(root[- ]cause|causa[- ]raiz)\\b',
  '\\binvestig\\p{L}*',
  '\\b(debug\\w*|depur\\w*)\\b',
  '\\b(architect\\w*|arquitetur\\w*)\\b',
  '\\b(design (a|the|an)|projete|projetar|desenhe a)\\b',
  '\\b(refactor\\w*|refator\\w*)\\b',
  '\\b(security (review|audit)|auditoria de seguran\\p{L}+)',
  '\\b(race condition|deadlock|memory leak|vazamento de mem\\p{L}+)',
  '\\b(review (the|this) (pr|pull request|diff)|revis\\w+ (o|esse|este) (pr|pull request|diff))\\b',
  '\\b(trade-?offs?|prós e contras|pros and cons)\\b',
]

// Pedido leve seguido de outra ação ("git status e depois corrija..."): não é só leitura.
const COMPOUND =
  /\b(e depois|e ent[ãa]o|em seguida|and then|then|e (corrij|implement|cri|ajust|refa|alter|adicion|remov)\p{L}*|and (fix|implement|create|update|change|add|remove|refactor|write)\b)/iu

// Resposta curta que só autoriza seguir: o certo é manter o modelo da tarefa em andamento.
const CONTINUATION =
  /^\s*(?:(?:sim|ok(?:ay)?|certo|beleza|perfeito|isso|yes|yep|sure|please|por favor|pode|ent[ãa]o|agora|now|and|e)[\s,.!]*)*(?:(?:pode )?(?:continu(?:e|a|ar)|prosseguir|prossiga|seguir|siga|segue|fazer|mandar|aplicar)|manda(?: ver)?|(?:faz|fa[çc]a|aplique|aplica) (?:isso|assim)|go ahead|go on|keep going|proceed|do (?:it|that))?[\s,.!]*$/iu

export const isContinuation = (prompt: string): boolean =>
  prompt.trim().length > 0 && prompt.length <= 60 && CONTINUATION.test(prompt)

const STACK_TRACE = /(traceback \(most recent|exception in thread|^\s+at .+\(.+:\d+:\d+\)|^\s+at .+:\d+)/m

export type RuleHit = { tier: Tier; strong: boolean; reason: string }

function matches(pattern: string, text: string, flags = 'i'): boolean {
  try {
    return new RegExp(pattern, flags).test(text)
  } catch {
    return false // padrão inválido do usuário é ignorado, nunca quebra o hook
  }
}

/** Trecho do pedido que casou uma regra pesada padrão. Só para mostrar à pessoa; nunca é registrado. */
export function heavyWord(prompt: string): string | undefined {
  for (const p of HEAVY) {
    const m = new RegExp(p, 'iu').exec(prompt)
    if (m) return m[0].slice(0, 40)
  }
  return undefined
}

/** Primeira regra que casa: as do usuário, depois as padrão. */
export function matchRules(prompt: string, extra: readonly Rule[]): RuleHit | undefined {
  const text = prompt.toLowerCase()
  for (const r of extra) {
    if (matches(r.pattern, text)) {
      return { tier: r.tier, strong: r.strong === true, reason: `rule /${r.pattern}/` }
    }
  }
  if (HIGH_RISK.test(text) || (PRODUCTION.test(text) && MUTATION.test(text))) return { tier: 'opus', strong: true, reason: 'high risk operation' }
  // Pesadas antes das leves: "explique o root cause do deadlock" não é pergunta simples.
  for (const p of HEAVY) {
    if (matches(p, text, 'iu')) return { tier: 'opus', strong: false, reason: 'hard reasoning keyword' }
  }
  if (STACK_TRACE.test(prompt)) return { tier: 'opus', strong: false, reason: 'stack trace' }
  if (text.length <= LIGHT_MAX_CHARS && !COMPOUND.test(text)) {
    for (const p of LIGHT) {
      if (matches(p, text, 'iu')) return { tier: 'haiku', strong: false, reason: 'simple request' }
    }
  }
  return undefined
}

/**
 * O que o classificador escolhe -> complexidade. Rótulos descritivos e uma saída "não dá para saber" porque,
 * com simple/standard/hard, prompts sem contexto ("melhora isso") viravam simple (eval/classifier.mjs).
 */
export const CLASSIFIER_LABELS: Readonly<Record<string, Complexity>> = {
  'quick factual question or lookup': 'simple',
  'write or change something': 'standard',
  'hard diagnosis, design or security analysis': 'hard',
  'unclear without the earlier conversation': 'unclear',
}

export const tierForComplexity = (c: Exclude<Complexity, 'unclear'>): Tier =>
  c === 'simple' ? 'haiku' : c === 'hard' ? 'opus' : 'sonnet'

const REWORK =
  /(n[ãa]o funcionou|continua (errado|falhando|quebrado)|ainda (falha|quebra|erra)|est[áa] errado|didn'?t work|still (fails|failing|broken|wrong)|that'?s wrong|not working)/i

export const isRework = (prompt: string): boolean => REWORK.test(prompt)
