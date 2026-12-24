# model-autoswitch

**PT-BR** | [English](#english)

Plugin para o Claude Code que troca o modelo (haiku, sonnet, opus) a cada prompt para reduzir custo, sem você precisar lembrar do `/model`. Foi pensado para qualquer pessoa ou time: nada nele é específico de um fluxo de trabalho.

## Como funciona

1. **Regras locais** (gratuitas, em português e inglês) resolvem os casos óbvios: pedidos simples vão para o Haiku; investigação, arquitetura e depuração difícil vão para o Opus. Respostas como "sim" ou "pode continuar" mantêm o modelo da tarefa.
2. **Classificador Haiku** decide só o que nenhuma regra cobriu (cerca de US$ 0,00005 por prompt). Se ele falhar, demorar ou o prompt depender da conversa, vale o modelo da tarefa: o atual ou, depois de uma consulta rápida no Haiku, o de antes dela. A chamada soma cerca de 1 s ao prompt. Pode ser desligado.
3. **Proteção do cache:** cada modelo tem o seu cache, e trocar reescreve o contexto inteiro. O plugin só desce de modelo se a economia esperada superar esse custo. Há também intervalo mínimo entre trocas.
4. **Respeita você:** a troca vale por requisição e nunca altera o modelo da sessão nem o seu padrão salvo. Se você mudar o modelo, o plugin solta a rota e fica quieto por alguns prompts.
5. **Qualidade primeiro:** voltar ao modelo que você escolheu, ou subir um nível quando a resposta falha duas vezes seguidas, não espera intervalo nem depende de custo.

Com uma rota ativa, a linha de modelo do app continua mostrando o da sessão; o status do plugin mostra o que está rodando.

Começa em **dry-run**: só mostra na linha de status o que faria. Quando confiar, ligue o modo `auto`.

## Instalação (via GitHub)

No prompt do Claude Code:

```
/plugin install model-autoswitch --marketplace codigosecafe/model-autoswitch
```

Responda `y` para adicionar o marketplace e escolha o escopo. Depois ajuste as opções em `/config` (linhas `model-autoswitch.*`).

### Atualizar uma instalação existente

Instalar de novo não atualiza. Depois que a versão nova estiver no `main` do GitHub, rode no terminal:

```bash
claude plugin marketplace update model-autoswitch
claude plugin update model-autoswitch@model-autoswitch
```

Reinicie o Claude Code depois. Para confirmar a versão, veja `version` em `~/.claude/plugins/cache/model-autoswitch/model-autoswitch/`.

## Uso

```
/autoswitch status     # modo, trocas, economia estimada e últimas decisões
/autoswitch dry-run    # só avisa
/autoswitch on         # troca sozinho
/autoswitch off        # desliga
/autoswitch live       # abre o painel (ao lado da conversa no Desktop e no terminal em tela cheia com 110 colunas; senão, acima do prompt)
/autoswitch live auto  # abre o painel sozinho em toda sessão; `live manual` desfaz
/autoswitch stats      # resumo: trocas, recomendações, retenções, custo e economia
/autoswitch history    # últimos eventos MODEL_* da sessão (até 20)
/autoswitch context    # última requisição, cache lido e o que ocupa o contexto (memória, skills, MCPs)
/autoswitch config     # configuração efetiva, sem alterar nada
/autoswitch output     # o que saiu da saída de comandos, por ferramenta
/autoswitch report     # relatório em Markdown para copiar (não grava arquivo)
```

A linha de status do terminal mostra o estado depois da sua, por exemplo `⚡ AUTO | Opus → Haiku | CTX 24% | CACHE 92% | SAVE ~68%`. A opção `statusLine` desliga. Ela não aparece no Desktop, que só tem o painel. A economia é a estimativa de lista contra manter o modelo da sessão; `n/d` quer dizer que ainda não há medida.

### Painel

![Aba Overview depois de uma troca real](docs/img/painel-overview.svg)

| Aba | Responde |
| --- | --- |
| Overview | em amarelo, o autoswitch conta as últimas decisões e o motivo de cada uma; em barras, o custo com e sem o plugin, a janela de contexto, o cache e os turnos por modelo |
| Routing | decisão atual, contagens da sessão e histórico com motivo |
| Cache | cache de cada modelo, prazo, custo de reconstruir, AutoKeepwarm, impacto da última troca |
| Context | uso da janela, crescimento por turno, o que é enviado, memória permanente, desperdícios |
| Tools | ferramentas que mais ocupam o contexto, saída de comandos reduzida, releituras evitadas, rotas que falharam |
| FinOps | custo equivalente, economia por estratégia, gasto do próprio plugin, sinais de qualidade |
| Settings | modo, AutoKeepwarm, orçamento diário, abrir sozinho, modo compacto |

No terminal, `ctrl+x tab` leva o teclado ao painel, `1` a `7` trocam de aba e `Esc` volta ao prompt. O painel nunca pede o foco. A plataforma mostra um painel de plugin por vez: com outro aberto (o filetree, por exemplo), cada um vira uma aba no topo do painel. Ele começa fechado; `/autoswitch live auto`, o botão em Settings ou a opção `autoOpen` fazem abrir em toda sessão. Se você o fechar na mão, ele não reabre sozinho naquela sessão. Aberto sozinho e sem lugar ao lado da conversa, ele some em vez de ocupar a tela.

O painel só lê o que o motor já grava: não chama modelo e não entra no contexto. O que não foi medido aparece como indisponível.

## Cache Intelligence

O cache da conversa expira depois de um tempo parado (1 h ou 5 min), e o envio seguinte reescreve o contexto inteiro. O plugin acompanha o cache de cada modelo e age em três pontos:

- **Troca de modelo:** se o destino ainda está em cache, a volta sai barata, e a decisão conta com isso.
- **Envio a frio:** avisa quanto custa antes de reescrever um contexto grande. Com `coldGuard: ask`, pergunta.
- **AutoKeepwarm:** numa pausa, manda uma mensagem mínima que renova o cache, só quando a economia esperada paga a mensagem.

O AutoKeepwarm **gasta tokens e começa desligado**. Autorize uma vez, pelo painel ou por comando, e ele cuida do resto (intervalo, quantidade, orçamento e hora de parar):

```
/autoswitch keepwarm adaptive            # recomendado; vale para todas as sessões
/autoswitch keepwarm economic projeto    # só neste projeto
/autoswitch keepwarm herdar projeto      # volta a usar a preferência global
/autoswitch keepwarm off
/autoswitch cache                        # estado, próxima ação, custo e economia
```

| Política | Quando usar |
| --- | --- |
| `economic` | só pinga quando um único ping se paga; uma sessão por vez |
| `adaptive` | equilibra custo e chance de retomada; até duas sessões |
| `continuity` | aceita gastar mais para retomar quente; até quatro sessões |

Ele nunca age durante um turno, para no fim da sessão, no limite do orçamento, perto do limite do plano ou depois de uma falha, e se cala se outro plugin já faz isso. Funciona também em `dry-run`; com o modo `off`, para tudo.

O ganho estimado é modesto: 1% a 6% do custo de lista com cache de 1 h, no uso medido. Veja [a auditoria](docs/auditoria-2026-12-23-cache.md).

## Saída de comandos

No modo `auto`, o plugin encurta a saída de comandos conhecidos antes de ela entrar na conversa: progresso, avisos de versão nova, testes aprovados, diagnósticos idênticos e o caminho repetido do `grep`. O comando roda como você escreveu. Erros, avisos e vulnerabilidades ficam, e um resumo diz o que saiu. Comando com falha, ou que o plugin não entende com certeza, passa intacto. É local, sem LLM e sem depender do RTK.

| Suporte testado | Versões capturadas | O que sai |
| --- | --- | --- |
| npm, npx | 9.9, 10.9, 12.2 | aviso de versão, financiamento, testes aprovados (Vitest, Jest) |
| Yarn Classic | 1.22 | testes aprovados |
| Yarn Berry | 3.8, 4.5 | uma linha por download, etapas |
| pnpm, pnpx | 8.15, 12.5 | progresso, aviso de versão, store, testes aprovados |
| Bun, bunx | 1.1, 1.5 | testes aprovados |
| Corepack | com Yarn 4.5 | o do gerenciador chamado |
| .NET (`restore`, `build`, `test`) | SDK 8, inglês e português | restauração, artefatos, diagnóstico repetido |
| Cargo (`build`, `check`, `clippy`, `test`) | 1.98 | crates compiladas, testes aprovados |
| `grep`, `rg`, `git grep` com número de linha | BSD grep | nada: só agrupa por arquivo |
| `gh run view --log` | formato atual, fixture sintética | nada: só agrupa por job e passo |

Outras ferramentas passam sem alteração. O ganho depende do uso: no uso medido foi de 1,2% do texto de Bash, com o RTK também ativo. Detalhes em `docs/motor-de-saida-2026-12-23.md`.

## Economia medida

O plugin mede cada requisição da conversa principal, e o `/autoswitch status` mostra:

- **custo real**, no modelo que respondeu, mais o classificador;
- **efeito do plugin**, contra manter o modelo da sessão. A reescrita de cache causada por uma troca conta como custo, então pode ser negativo;
- **diferença para o modelo de referência** (`baselineModel`), que inclui a sua própria escolha de modelo.

São preços de lista aplicados aos tokens que a API reporta, então a fatura pode diferir (preço negociado, taxa por assento). As comparações supõem que o outro modelo gastaria os mesmos tokens. Subagentes ficam fora da conta.

## Configuração

| Opção | Padrão | O que faz |
| --- | --- | --- |
| `mode` | `dry-run` | `off`, `dry-run` ou `auto` |
| `defaultModel` | `sonnet` | quando nada decide |
| `baselineModel` | `opus` | modelo de referência: a economia é medida contra ele |
| `minModel` / `maxModel` | `haiku` / `opus` | faixa permitida |
| `contextLimit` | `120000` | acima disso, com cache quente, não sobe além do modelo que você escolheu (salvo regra forte ou retrabalho) |
| `cooldown` | `4` | prompts entre trocas |
| `manualSilence` | `6` | prompts de silêncio após `/model` manual |
| `expectedTurns` | `8` | turnos assumidos na estimativa de economia |
| `haikuMaxContext` | `150000` | acima disso o piso é o Sonnet |
| `useClassifier` | `true` | usar o Haiku nos casos em dúvida |
| `filterOutput` | `true` | omite progresso e repetição da saída de comandos conhecidos (só em `auto`; em `dry-run` mede) |
| `extraRules` | vazio | uma por linha, `modelo[!]: regex` (`!` = regra forte) |
| `autoOpen` | `false` | abre o painel em toda sessão; a escolha feita no painel ou por comando vale sobre ela |
| `autoKeepwarm` | `off` | política inicial: `off`, `adaptive`, `economic` ou `continuity`; o painel e o comando valem sobre ela |
| `keepwarmDailyUsd` / `keepwarmSessionUsd` | `0` | tetos do AutoKeepwarm em preço de lista; `0` calcula pelo seu uso |
| `coldGuard` | `warn` | envio com cache expirado: `off`, `warn` ou `ask` |
| `coldGuardUsd` | `1` | reescrita mínima, em US$, para avisar |
| `prices` | tabela padrão | JSON opcional com preços em US$ por milhão |

Exemplo de `extraRules`:

```
haiku: ^(status|deploy log)\b
opus!: \bprod(uction)? incident\b
```

## Estrutura

- `core/`: lógica de decisão pura (regras, preços, histerese), sem dependência do Claude. É o que um futuro adaptador reaproveita.
- `hooks/` e `.claude-plugin/`: adaptador do Claude Code.
- `THIRD_PARTY_NOTICES.md`: origem e licença dos mecanismos adaptados. O plugin funciona sozinho, sem exigir outro.
- `eval/`: conjunto sintético de roteamento, replay local de custo e medição do classificador.
- `adapters/codex/`: não implementado; o README explica o que o Codex permite hoje.
- `.claude/skills/model-autoswitch-engineer/`: skill para quem evolui este repositório.

## Limites

- A economia mostrada é uma **estimativa** (preços de lista e volumes típicos), não a fatura.
- O plugin troca o modelo da sessão principal, não de subagentes.
- Se o modelo escolhido der erro (bloqueio da organização, limite de uso), aquele turno falha e o plugin volta ao modelo da sessão nos próximos.
- Sessões em modelos fora de haiku, sonnet e opus (como o Fable) não são alteradas.
- A qualidade das respostas por modelo não é medida.
- As versões até a 0.1.1 gravavam o modelo escolhido como seu padrão global. Ao atualizar, confira a linha Modelo em `/config`.

---

## English

Claude Code plugin that switches the model (haiku, sonnet, opus) per prompt to cut cost, without you remembering `/model`. It is workflow-agnostic.

**How it works:** free local rules (English and Portuguese) handle obvious cases; a cheap Haiku classifier handles the rest (optional); a cache guard only steps down when the expected saving beats the re-cache cost; the switch applies per request and never changes your session model or saved default; changing the model yourself silences the plugin for a few prompts; repeated rework escalates one tier. It starts in **dry-run**.

**Install:**

```
/plugin install model-autoswitch --marketplace codigosecafe/model-autoswitch
```

**Use:** `/autoswitch status | dry-run | on | off`. Options are listed in the table above and appear in `/config` as `model-autoswitch.*`.

**Cache:** the plugin tracks each model's prompt cache, warns before a costly cold resend, and can keep the cache warm during pauses (`/autoswitch keepwarm adaptive`). Keep-warm spends tokens, so it is **off until you allow it**.

**Command output:** in `auto` mode the plugin also trims known command output (npm, Yarn, pnpm, Bun, .NET, Cargo, `grep -n`) before it enters the conversation: progress, passing tests, repeated paths. Commands run exactly as typed; failures and anything it does not recognise pass through untouched. Local, no LLM call. Turn it off with `filterOutput`.

**Limits:** measured savings use list prices on the tokens the API reports (your invoice may differ), the per-switch figure is an estimate; only the main session model is switched; the `core/` folder is agent-agnostic so a Codex adapter can reuse it later.
