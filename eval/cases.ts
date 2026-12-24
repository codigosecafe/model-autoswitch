import type { Tier } from '../core'

/**
 * Conjunto SINTÉTICO de roteamento (nenhum texto real de usuário).
 * `want`: níveis aceitáveis. `keep`: o certo é manter o modelo em uso.
 * `ask`: ambíguo por texto; o certo localmente é não decidir (classificador ou manter).
 */
export type Case = { cat: string; lang: 'pt' | 'en'; prompt: string; want: Tier | 'keep' | 'ask' }

export const CASES: readonly Case[] = [
  { cat: 'simples', lang: 'pt', prompt: 'liste os arquivos alterados', want: 'haiku' },
  { cat: 'simples', lang: 'en', prompt: 'git status', want: 'haiku' },
  { cat: 'simples', lang: 'pt', prompt: 'traduza este texto para inglês', want: 'haiku' },
  { cat: 'simples', lang: 'en', prompt: 'what does this function return?', want: 'haiku' },
  { cat: 'continuação', lang: 'pt', prompt: 'sim', want: 'keep' },
  { cat: 'continuação', lang: 'pt', prompt: 'ok, pode continuar', want: 'keep' },
  { cat: 'continuação', lang: 'pt', prompt: 'faz isso', want: 'keep' },
  { cat: 'continuação', lang: 'en', prompt: 'yes, go ahead', want: 'keep' },
  { cat: 'continuação', lang: 'en', prompt: 'continue', want: 'keep' },
  { cat: 'código', lang: 'pt', prompt: 'implemente o endpoint de cadastro com validação', want: 'ask' },
  { cat: 'código', lang: 'en', prompt: 'add pagination to the orders endpoint', want: 'ask' },
  { cat: 'refatoração', lang: 'pt', prompt: 'refatore o módulo de pagamentos em camadas', want: 'opus' },
  { cat: 'refatoração', lang: 'en', prompt: 'refactor the auth module to remove the cycle', want: 'opus' },
  { cat: 'code review', lang: 'pt', prompt: 'revise esse PR antes do merge', want: 'opus' },
  { cat: 'code review', lang: 'en', prompt: 'review this pull request', want: 'opus' },
  { cat: 'debugging', lang: 'pt', prompt: 'explique o root cause do deadlock na fila', want: 'opus' },
  { cat: 'debugging', lang: 'pt', prompt: 'quais as causas do vazamento de memória no worker?', want: 'opus' },
  { cat: 'debugging', lang: 'en', prompt: 'show me the root cause of this race condition', want: 'opus' },
  { cat: 'arquitetura', lang: 'pt', prompt: 'projete a arquitetura do serviço de notificações', want: 'opus' },
  { cat: 'arquitetura', lang: 'en', prompt: 'what are the tradeoffs between these two designs?', want: 'opus' },
  { cat: 'segurança', lang: 'pt', prompt: 'faça uma auditoria de segurança no login', want: 'opus' },
  { cat: 'segurança', lang: 'en', prompt: 'run a security audit on the upload flow', want: 'opus' },
  { cat: 'documentação', lang: 'pt', prompt: 'escreva o README do módulo de relatórios', want: 'ask' },
  { cat: 'documentação', lang: 'en', prompt: 'document the public API of this package', want: 'ask' },
  { cat: 'ferramentas', lang: 'pt', prompt: 'git log dos últimos commits', want: 'haiku' },
  { cat: 'ferramentas', lang: 'pt', prompt: 'git status e depois corrija os testes que falham', want: 'ask' },
  { cat: 'ferramentas', lang: 'en', prompt: 'list the failing tests and then fix them all', want: 'ask' },
  { cat: 'ambíguo', lang: 'pt', prompt: 'melhora isso', want: 'ask' },
  { cat: 'ambíguo', lang: 'en', prompt: 'make it better', want: 'ask' },
]

/** Escrito depois das regras e nunca usado para ajustá-las: mede generalização. Não corrija regra por causa dele; troque o conjunto. */
export const HOLDOUT: readonly Pick<Case, 'prompt' | 'want'>[] = [
  { prompt: 'quantos testes temos no projeto?', want: 'haiku' },
  { prompt: 'mostre o conteúdo do package.json', want: 'haiku' },
  { prompt: 'renomeie a variável x para total', want: 'haiku' },
  { prompt: 'how many files import lodash?', want: 'haiku' },
  { prompt: 'which branch am I on?', want: 'haiku' },
  { prompt: 'beleza, manda ver', want: 'keep' },
  { prompt: 'pode seguir', want: 'keep' },
  { prompt: 'sim, por favor', want: 'keep' },
  { prompt: 'ok do it', want: 'keep' },
  { prompt: 'isso, continue assim', want: 'keep' },
  { prompt: 'prossiga com o plano', want: 'keep' },
  { prompt: 'ok, mas troque o banco para postgres', want: 'ask' },
  { prompt: 'sim, e também adicione testes', want: 'ask' },
  { prompt: 'por que o worker trava de madrugada?', want: 'opus' },
  { prompt: 'investigue o aumento de latência', want: 'opus' },
  { prompt: 'find out why the memory leak happens', want: 'opus' },
  { prompt: 'compare as opções e diga os prós e contras', want: 'opus' },
  { prompt: 'analise a segurança do fluxo de login', want: 'opus' },
  { prompt: 'the build hangs randomly, figure out why', want: 'opus' },
  { prompt: 'desenhe a arquitetura de eventos', want: 'opus' },
  { prompt: 'crie um componente de botão', want: 'ask' },
  { prompt: 'write unit tests for the parser', want: 'ask' },
  { prompt: 'liste os endpoints e crie testes para cada um', want: 'ask' },
  { prompt: 'show the config and update the timeout', want: 'ask' },
  { prompt: 'atualize o changelog', want: 'ask' },
  { prompt: 'não gostei, tenta de outro jeito', want: 'ask' },
]

/** Perguntas simples que nenhuma regra cobre: só o classificador as leva ao Haiku. */
export const LOOKUPS: readonly Pick<Case, 'prompt' | 'want'>[] = [
  { prompt: 'qual a porta padrão do postgres?', want: 'haiku' },
  { prompt: 'what does HTTP 409 mean?', want: 'haiku' },
  { prompt: 'converte 3 KB em bytes', want: 'haiku' },
  { prompt: "what's the syntax for a TypeScript enum?", want: 'haiku' },
  { prompt: 'em que fuso fica Manaus?', want: 'haiku' },
  { prompt: 'is there a shorter word for approximately?', want: 'haiku' },
]

/** Escrito depois dos rótulos do classificador e das regras; nunca usado para ajustá-los. */
export const FRESH: readonly Pick<Case, 'prompt' | 'want'>[] = [
  { prompt: 'quanto é 15% de 240?', want: 'haiku' },
  { prompt: 'what year did Node.js first ship?', want: 'haiku' },
  { prompt: 'qual o atalho para comentar linha no VS Code?', want: 'haiku' },
  { prompt: 'is JSON case sensitive?', want: 'haiku' },
  { prompt: 'coloque um campo de telefone no formulário', want: 'ask' },
  { prompt: 'bump the timeout to 30 seconds', want: 'ask' },
  { prompt: 'gere os tipos a partir do schema', want: 'ask' },
  { prompt: 'hook the button up to the save action', want: 'ask' },
  { prompt: 'o checkout às vezes cobra duas vezes, descubra a razão', want: 'opus' },
  { prompt: 'requests slow down after a few hours, why?', want: 'opus' },
  { prompt: 'como dividir esse monólito em serviços sem parar a operação?', want: 'opus' },
  { prompt: 'could an attacker bypass this token check?', want: 'opus' },
  { prompt: 'agora o outro', want: 'ask' },
  { prompt: 'same thing for the second one', want: 'ask' },
  { prompt: 'volta como estava', want: 'ask' },
]

export type Local = Tier | 'keep' | 'ask'

/** Acerto do que a camada local decide sozinha. `severe`: pedido que não era simples indo para o Haiku. */
export function score(route: (prompt: string) => Local, cases: readonly Pick<Case, 'prompt' | 'want'>[] = CASES) {
  const wrong = cases.map(c => ({ ...c, got: route(c.prompt) })).filter(c => c.got !== c.want)
  return {
    hits: cases.length - wrong.length,
    total: cases.length,
    severe: wrong.filter(c => c.got === 'haiku').length,
    misses: wrong.map(c => `"${c.prompt}": quer ${c.want}, deu ${c.got}`),
  }
}
