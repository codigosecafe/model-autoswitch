# Capacidades verificadas

Conferido em 2026-12-23 com Claude Code 2.1.354 e codex-cli 0.166.0. Reverificar em versões novas; os tipos em `.claude-plugin/types/` podem estar atrasados.

## Claude Code

| Capacidade | Estado | Como foi verificado |
| --- | --- | --- |
| Trocar o modelo por requisição: `turn.step` com `next({ ...e, model })` | funciona, inclusive em turno com ferramentas; cache reaproveitado no 2º passo | sonda real |
| `$.config.set({ key: 'model' })` | funciona no prompt atual, mas **grava o padrão global** em `~/.claude/settings.json`, até em `-p` | sonda real |
| `/model <nome>` | também salva como padrão | [model-config](https://code.claude.com/docs/en/model-config.md) |
| `$.session.model()` | modelo da sessão; não reflete a rota do plugin | sonda real |
| `$.session.usage().promptCache` | `isWarm`, `ttl`, `expiresAt`; ausente em versões antigas (supor quente após a primeira resposta) | tipos e sonda |
| `turn.step` / `turn.complete` `usage` | por requisição / soma do turno | tipos |
| `$.model.classify` | só rótulos da lista ou `undefined`; rejeita em erro; sem uso de tokens no retorno | tipos e `eval/classifier.mjs` |
| Argumentos em `tool.call` | ao lado de `tool` (`e.action`), **não** em `e.input` | teste de hook |
| Troca de modelo invalida todo o cache | sim, cache é por modelo | [prompt-caching](https://code.claude.com/docs/en/prompt-caching.md) |

| `$.model.fork` com rota ativa | usa o modelo **da sessão** e reescreve tudo; nunca usar para aquecer a rota | sonda real |
| `$.model.complete({ from: {}, model })` | lê e renova o cache do modelo pedido; `expiresAt` do motor não anda; `maxTokens` 32 volta vazio, 64 funciona | sonda real |
| `$.store` com `ifVersion` | escrita condicional entre sessões | sonda real, 40 de 40 |
| `$.session.usage({ breakdown: 'summary' })` | composição do contexto, contagem local | tipos |
| Atom importado de outro arquivo | o validador recusa: declarar em cada arquivo que lê, com o mesmo valor inicial | `plugin validate` |
| `classic.SessionStart` | pode ser pulado: um plugin interno do Claude Code roda antes e passa o evento adiante. Não depender dele | sessão real, aviso no stderr |
| `$.state` após `--resume` | volta vazio | sessão real |
| `$` em função aninhada | o módulo não carrega; só função no topo do arquivo | `plugin validate` |

Consequências: a linha de modelo do app segue mostrando o da sessão, por isso o status do plugin mostra a rota. `e.model` diferente do modelo da sessão indica fallback do motor ou skill com modelo próprio: não mexer.

Não verificado: modelo bloqueado por `availableModels` na rota (o plugin volta ao da sessão se o turno terminar em erro, mas aquele turno se perde) e comportamento em Bedrock, Vertex e Foundry, onde `haiku` ainda é o 4.5.

## Codex

- Hooks **não** trocam o modelo: `UserPromptSubmit` recebe `model` só como entrada, e a saída aceita contexto ou bloqueio ([hooks](https://learn.chatgpt.com/docs/hooks.md)).
- `codex app-server`: `turn/start` aceita `model` "for this turn and subsequent turns" (tipos gerados por `codex app-server generate-ts`). Serve a um cliente próprio, não à TUI. Marcado como experimental.
- `codex exec -m <modelo>`: escolha por execução.

Logo, hoje só dá para rotear o Codex por um cliente do app-server ou por wrapper de `codex exec`. Um hook pode, no máximo, sugerir. Não simular troca.

## Painel lateral (Autoswitch Live)

- **Mecanismo oficial:** `$.ui.open({ id, title })` abre um painel, desenhado pelo hook `ui.render` em `{ component: 'Pane', requestId: id }`. É o mesmo mecanismo que o `filetree` 0.9.1 usa (`hooks/pane.tsx`), que exige Claude Code 2.1.306 ou mais novo.
- **Desktop:** o painel encaixa na lateral direita. **Terminal:** exige layout em tela cheia (`/tui fullscreen`) e no mínimo 110 colunas; abaixo disso não há painel.
- **Renderização:** o módulo é `hooks/register.tsx` (JSX com `h`). Os elementos vêm de `$.ui.resolve(e)`, então o mesmo código serve aos dois ambientes.
- **Atualização:** o hook lê `$.state` (atoms). Escritas nesses atoms redesenham o painel, sem polling.
- **Verificação:** `claude plugin test` monta o painel em `terminal` e `desktop` e confere o texto desenhado. Isso prova o hook, não a pintura. A pintura real (Desktop e terminal) **não foi verificada**: a sessão CLI abre com um diálogo de confiança que não consegui responder pela ferramenta de terminal.
- **Não verificado:** statusline (API não checada nesta rodada), eventos `MODEL_*` como stream, controles do painel, relatórios por período.

## Eventos e linha de status (Autoswitch Live, etapa 2)

- **Linha de status:** `ui.render` em `{ component: 'StatusLine' }`. Só existe na superfície **terminal**; o Desktop não a desenha. O hook compõe com a saída do seu próprio `statusLine` (`e.props.text`), sem gravar nada nas configurações. Opção `statusLine` (padrão ligada) desliga.
- **Não verificado ao vivo:** a linha não pôde ser inspecionada pelo kit de testes (o desenho volta como referência do motor). A composição é coberta só por testes de funções puras (`core/live.test.ts`). Confirmar numa sessão real de terminal.
- **Eventos observados:** `MODEL_RECOMMENDED`, `MODEL_SWITCH_REQUESTED`, `MODEL_SWITCH_CONFIRMED` (primeira requisição roteada respondida pelo modelo da rota), `MODEL_SWITCH_FAILED` (outro modelo respondeu, ou turno com erro/recusa), `MODEL_RETAINED`, `CACHE_PROTECTED` (guarda de cache), `MANUAL_OVERRIDE`, `CONTEXT_WARNING` (cruzamento do limite), `CONTEXT_COMPACTED` (hook `session.compact`), `CLASSIFICATION_COMPLETED`, `SAVINGS_UPDATED` (só quando muda).
- **Não emitidos, por falta de suporte:** `SESSION_CHECKPOINT` e `SESSION_RESTORED` (o plugin não cria nem restaura checkpoints). Confiança do classificador: a API não a expõe; o painel mostra "indisponível".
- **Pendente de verificação:** se a compactação automática do motor dispara `session.compact`. Sem essa confirmação, `CONTEXT_COMPACTED` pode não cobrir a automática.
- **Armazenamento:** os eventos ficam em `$.state` da sessão (teto de 200). Não persistem entre sessões nesta etapa.

## Subcomandos de leitura do /autoswitch

- `stats`, `history`, `context`, `config` e `report` leem só o estado e os eventos gravados. Não mudam o modo, não chamam modelo e não gravam arquivo.
- `report` devolve Markdown no próprio retorno do comando. Gravar em arquivo não foi implementado: não há confirmação de que `$.fs` aceita escrita neste build.
- Cobertos por testes puros (`core/views.test.ts`) e por teste de ferramenta (`hooks/views.test.ts`). Não verificados numa sessão real.
