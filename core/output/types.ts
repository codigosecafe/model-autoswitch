// Contratos do motor de saída de ferramentas. Puro: não sabe de Claude Code, de shell real nem de arquivos.

export type Op = 'install' | 'update' | 'build' | 'test' | 'lint' | 'typecheck' | 'audit' | 'run' | 'resolve' | 'search' | 'ci-log'

/** Um comando simples: nome normalizado (sem caminho nem `.cmd`/`.exe`) e argumentos sem aspas. */
export type Segment = { name: string; args: string[] }

/** Uma linha só sai se casar inteira com uma regra destas. */
export type Rule = {
  /** Categoria mostrada ao modelo no resumo do que foi omitido. */
  id: string
  re: RegExp
  /**
   * O texto variável da linha é um nome (pacote, teste): "✓ devolve error 404" não é um erro.
   * Sem isto, qualquer palavra de diagnóstico mantém a linha.
   */
  named?: true
}

/** O que fazer com a saída de um comando reconhecido. Sem regras nem agrupamento, ela é preservada. */
export type Match = {
  /** Ferramenta para a contabilidade, ex.: `pnpm`, `dotnet`. */
  tool: string
  op: Op
  rules?: readonly Rule[]
  /** Tira o prefixo repetido sem perder nada; conferido por ida e volta a cada uso. */
  group?: 'path' | 'tab' | 'directory'
  /** Omite a segunda cópia idêntica de um diagnóstico. Só para ferramenta que imprime caminho absoluto. */
  dedupe?: true
  /** Só o projeto diz qual é o gerenciador (ex.: `vitest` direto, `yarn` 1 ou 2+). */
  ambiguous?: true
}

/** Um ecossistema novo é um destes, listado em `adapters/index.ts`. O motor não muda. */
export type Adapter = {
  id: string
  ecosystem: string
  /** Nomes de comando que ele atende. */
  commands: readonly string[]
  /** undefined = não reconhece esta forma do comando: a saída inteira é preservada. */
  match(seg: Segment): Match | undefined
}
