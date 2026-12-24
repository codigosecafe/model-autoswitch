# Capacidades verificadas

Revisão de 24/12 em `docs/audit/model-autoswitch-audit.md`. No CLI real com transporte local, `turn.step` alterou o primeiro pedido e `complete` incluiu a conversa. Houve 48 incrementos condicionais em 48 tentativas lógicas. O servidor simulado não comprova hit. O painel abriu no terminal real e o Desktop continua validado só pelo kit. As sondas abaixo são históricas.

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

Verificado em Claude Code 2.1.354, em sessões reais de terminal (pty com emulador) e no kit de testes. No Desktop, só no kit.

- **Abrir:** `$.ui.open({ id, title })` devolve `isPlaced`; o hook `ui.render` em `{ component: 'Pane', requestId: id }` desenha. Não há opção de lado nem de largura fixa. `focus: false` é erro: para não pedir foco, omitir.
- **Onde cai:** ao lado da conversa no Desktop e no terminal em tela cheia (`/tui fullscreen`) a partir de 110 colunas; senão, `placement: 'inline'`, acima do prompt.
- **Abertura não pedida:** só é desenhada a partir de 144 colunas, ou 110 se a pessoa já pediu aquele painel antes e não o fechou na mão.
- **Sessão:** `session.start` segura o primeiro prompt, então a abertura vai para `$.clock.after(0, …)`. `/clear` e `/resume` zeram `$.state` sem novo `session.start`: repor em `session.end`. O painel aberto sobrevive ao `/clear`.
- **Fechamento:** `ui.close` traz `origin.kind` (`person`, `plugin`, `unload`). O kit de testes não levanta esse evento; conferir no terminal.
- **Elementos:** não existe `Tabs`; as abas são `Button` com `hotkey`. `flexWrap` quebra linha nos dois ambientes. Cores por chave de tema (`success`, `warning`, `error`) acompanham claro e escuro.
- **Redesenho:** escrever num atom lido pelo hook redesenha, com limite do motor (10/s; 30/s no terminal). Relógio só na aba Cache com cache quente, um por vez.
- **Composição do contexto:** `$.session.usage({ breakdown: 'summary' })` é contagem local, sem tokens; traz `messageBreakdown.toolCallsByType`. Lida só com aba que a usa aberta, no máximo a cada 15 s.
- **Vários painéis:** um id por plugin; o motor mostra um e põe os outros em abas. Conferido com o filetree.
- **Estado simulado no kit:** com `state.get`/`state.set` simulados, escrever não redesenha: remontar para ver.
- **Não existe para plugin:** checkpoints, confiança do classificador, posição do painel.

## Eventos e linha de status (Autoswitch Live, etapa 2)

- **Linha de status:** `ui.render` em `{ component: 'StatusLine' }`. Só existe na superfície **terminal**; o Desktop não a desenha. O hook compõe com a saída do seu próprio `statusLine` (`e.props.text`), sem gravar nada nas configurações. Opção `statusLine` (padrão ligada) desliga.
- **Verificação:** o kit não inspeciona a linha (o desenho volta como referência do motor); o texto é coberto em `core/live.test.ts` e foi visto em sessão real de terminal em 2026-12-23.
- **Eventos observados:** `MODEL_RECOMMENDED`, `MODEL_SWITCH_REQUESTED`, `MODEL_SWITCH_CONFIRMED` (uma vez por troca, na primeira requisição respondida pelo modelo pedido, inclusive na volta ao da sessão), `MODEL_SWITCH_FAILED` (outro modelo respondeu, ou turno com erro/recusa), `MODEL_RETAINED`, `CACHE_PROTECTED` (guarda de cache), `MANUAL_OVERRIDE`, `CONTEXT_WARNING` (cruzamento do limite), `CONTEXT_COMPACTED` (hook `session.compact`), `CLASSIFICATION_COMPLETED`, `SAVINGS_UPDATED` (só quando muda).
- **Não emitidos, por falta de suporte:** `SESSION_CHECKPOINT` e `SESSION_RESTORED` (o plugin não cria nem restaura checkpoints). Confiança do classificador: a API não a expõe; o painel mostra "indisponível".
- **Pendente de verificação:** se a compactação automática do motor dispara `session.compact`. Sem essa confirmação, `CONTEXT_COMPACTED` pode não cobrir a automática.
- **Armazenamento:** os eventos ficam em `$.state` da sessão (teto de 200). Não persistem entre sessões nesta etapa.

## Subcomandos de leitura do /autoswitch

- `stats`, `history`, `context`, `config` e `report` leem só o estado e os eventos gravados. Não mudam o modo, não chamam modelo e não gravam arquivo.
- `report` devolve Markdown no próprio retorno do comando. Exportação para arquivo não implementada. A sonda local escreveu via `$.fs.write` apenas em pasta descartável.
- Cobertos por testes puros (`core/views.test.ts`) e por teste de ferramenta (`hooks/views.test.ts`). Não verificados numa sessão real.
