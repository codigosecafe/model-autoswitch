# Redução da saída de comandos

Motor em `core/output/`, puro e determinístico: nenhuma chamada a LLM, processo ou rede. O hook (`hooks/output.ts`) só encurta o texto que entra na conversa; o comando roda como veio.

## Fluxo

1. `command.ts` lê o comando. Laço, subshell, heredoc, `$(...)`, `&` ou aspas abertas: não lê, e a saída passa intacta.
2. O registro (`adapters/index.ts`) acha o adaptador de cada comando. Comando desconhecido: intacta.
3. `engine.ts` tira linhas que casam **inteiras** com uma regra do adaptador, ou agrupa prefixo repetido sem perda (`group.ts`).
4. Se o ganho for menor que 120 caracteres ou 5%, devolve o original. Senão, acrescenta um resumo do que saiu.

## Invariantes (cada uma com teste)

- Erro (exit ≠ 0), interrupção, segundo plano, imagem e saída gravada em arquivo passam intactos. Na sonda (2.1.354), devolver erro com `result` em texto foi recusado; outras formas não foram testadas.
- Exit 0 não prova sucesso (`npm test | tail`): nada de atalho do tipo "ok".
- Linha com palavra de diagnóstico (inglês ou português) fica. Exceção só com `named: true`, quando a palavra faz parte de um nome de teste ou pacote.
- Conteúdo de arquivo (`cat`, `sed`, `git diff`, `git show`) nunca perde nem muda linha: o agente edita a partir dele.
- `| grep` e afins, `--json`, `--verbose`: o agente escolheu o que quer ver. No máximo agrupamento sem perda.
- Omitir diagnóstico repetido só onde o caminho é absoluto (MSBuild). Em monorepo JS, a mesma linha relativa pode ser de dois arquivos.
- Regra curta (`---`, `+++`) só em instalação: qualquer script pode imprimir isso.
- Agrupamento só vale se `expand(group(x)) === x` naquela saída. Para listagens, confira diretórios, mudanças de pasta, mensagens soltas, NUL e pipelines.
- Auditoria e resolução (`audit`, `ls`, `why`, `outdated`) não perdem linha.
- O filtro nunca chama `next` de novo: isso rodaria o comando duas vezes.
- Só o resultado novo muda; o prefixo em cache não é tocado.
- Economia em caracteres é **observada**; tokens (÷4) e US$ (uma escrita de cache) são **estimados** e ficam fora de `pluginSavedUsd`.

## Novo ecossistema

1. Medir antes: `node eval/output.mjs --days 30`. Volume real decide a prioridade, não a lista de integrações.
2. Capturar saída real, inclusive de falha, e anonimizar. Nunca usar transcript.
3. Criar `adapters/<nome>.ts`, pôr uma linha em `adapters/index.ts` e as fixtures em `fixtures.ts`. O motor não muda.
4. Regra ancorada em `^...$`. Mensagem traduzível (MSBuild) precisa de cada idioma testado.
5. Sem fixture não há suporte: o teste do registro falha, e a tabela do README não o lista.

## RTK

Auditado em 2026-12-23 (0.43.0 instalado; licença e motor conferidos na 1.4.0, Apache-2.0). O plugin não depende dele e convive com ele. Nenhum código foi copiado. Ideia aproveitada: regras declarativas por linha com exemplos testados. Rejeitados por perderem informação: descartar `npm WARN`, responder "ok" quando um padrão de sucesso aparece, cortar por número máximo de linhas ou colunas, injetar `run` no comando.

## Armadilhas da plataforma

- Um módulo de hooks por plugin. `$` só atravessa arquivos para `function` declarada, nunca arrow nem propriedade de objeto.
- Devolver o objeto com `ref` faz o motor usar a mensagem original: devolver objeto novo.
- `stderr` chega misturado em `stdout`.
