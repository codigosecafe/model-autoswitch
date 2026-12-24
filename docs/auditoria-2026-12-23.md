# Auditoria de 2026-12-23

Base: 0.1.1 (`9785113`). Ambiente: Claude Code 2.1.354, codex-cli 0.166.0. Valores de uso real aparecem só em percentual.

## Estado real

| Funcionalidade | 0.1.1 | Agora |
| --- | --- | --- |
| Troca afeta o prompt pretendido | sim, mas sobrescrevia o modelo padrão global do usuário | sim, por requisição, sem gravar nada |
| `/autoswitch on\|off` pela ferramenta (Desktop) | **não funcionava**: sempre mostrava o status | funciona |
| Regras, dry-run, limites, silêncio manual | funcionavam, com falhas de classificação | corrigidas |
| Classificador | funcionava, mas mandava prompt ambíguo ao Haiku | corrigido |
| Proteção de cache | supunha 5 min de vida e ignorava leituras | usa o estado real do cache |
| Economia medida | inflada | contrafactual correto e custo do classificador |
| Adaptador Codex | não existe | não existe; viabilidade documentada |

## Problemas comprovados e corrigidos

| # | Problema | Evidência |
| --- | --- | --- |
| 1 | `$.config.set('model')` altera `~/.claude/settings.json` | sonda real: padrão foi de `opus` a `haiku` |
| 2 | A ferramenta lia `e.input.action`; o motor entrega `e.action` | teste de hook falha na 0.1.1 |
| 3 | A reescrita de cache da troca entrava também na referência e virava "economia" | `core/cost.test.ts`: a 250 mil tokens, a primeira requisição Opus → Sonnet perde cerca de US$ 0,95 |
| 4 | Cache dado como frio após 5 min; o TTL real é de 1 h | cerca de 99% dos tokens de escrita observados são de 1 h |
| 5 | Preços: leitura do Sonnet em dobro (0,20 por 0,10), escrita de 1 h ausente, Haiku sem o 5x acima de 100 mil | página oficial; 98% das requisições passam de 100 mil |
| 6 | "Explique o root cause do deadlock" ia para o Haiku; "segurança" e "memória" não casavam | `eval/cases.ts` |
| 7 | Classificador: prompt sem contexto virava `simple` | 29 de 81 chamadas |
| 8 | Classificador fora do ar rebaixava para o padrão | teste de hook |
| 9 | Notificações e agendamentos também decidiam o modelo | teste de hook |
| 10 | Depois de uma consulta no Haiku, "pode continuar" retomava a tarefa no Haiku | teste de hook, defeito do novo desenho, achado na revisão e corrigido nesta rodada |
| 11 | Fallback do motor na mesma família (Opus 5.6 → 4.8) seria roteado por cima | teste de hook, defeito introduzido e corrigido nesta rodada |
| 12 | Retrabalho e volta ao modelo do usuário barrados com contexto grande | `core/decide.test.ts` |

## Resultados

**Observado**

| Medida | 0.1.1 | Agora |
| --- | --- | --- |
| Testes | 21 (nenhum de hook) | 50, todos passando |
| Regras, conjunto de regressão (ajustado a ele) | 18/29 | 29/29 |
| Regras, conjunto separado | 15/26, 2 graves | 21/26, 0 graves |
| Classificador, prompts usados para escolher os rótulos: não simples indo ao Haiku | 29 em 63 | 0 em 63 |
| Idem: difíceis reconhecidos | 3/9 | 4/9 a 6/9 (três execuções) |
| Idem: simples reconhecidos | 18/18 | 18/18 |
| Classificador, prompts inéditos: não simples indo ao Haiku | não medido | 0 em 33 |
| Idem: difíceis e simples reconhecidos | não medido | 10/12 e 12/12 |
| Classificador: latência por prompt sem regra | não comparável | p50 0,9 s, p95 2,7 s |
| Classificador: custo por chamada | US$ 0,000025 | US$ 0,00004 a 0,00006 |

Ponta a ponta em `claude -p`, sessão em Opus com ferramentas: consulta no Haiku, "pode continuar" de volta ao Opus, edição no Sonnet pelo classificador e investigação no Opus, sem erro e com `settings.json` intacto. Nessa sessão curta, com cooldown zerado para forçar trocas, o efeito medido foi **negativo** (US$ −0,03): alternar modelo a cada prompt custa mais do que economiza.

**Estimado** (`eval/replay.mjs`: preço de lista, mesmos tokens, só regras; custo contra manter o modelo inicial)

| Política | Todo o histórico | Difíceis em Opus | Últimos 30 dias | Difíceis em Opus |
| --- | --- | --- | --- | --- |
| Opus fixo | +38,4% | 57/57 | +57,7% | 40/40 |
| Sonnet fixo | −30,8% | 0/57 | −21,2% | 0/40 |
| 0.1.1 | −22,2% | 40/57 | −13,6% | 30/40 |
| Agora | −22,6% | 44/57 | −13,0% | 28/40 |

**Leitura honesta**

- No custo, as duas versões empatam. O ganho desta rodada é de correção, segurança e classificação, não de economia.
- Quase toda a redução vem de ir para o Sonnet por padrão, e o efeito disso na qualidade não foi medido.
- O replay roda sem classificador. Na configuração padrão, com ele e com `unclear` mantendo o modelo, a economia real é desconhecida e pode ser menor.
- Nos últimos 30 dias o atendimento de pedidos difíceis em Opus **piorou** (30 para 28 de 40). Causa provável: com a vida real do cache (1 h), o bloqueio de subir acima de `contextLimit` vale quase sempre em sessões de Sonnet. Antes, uma pausa de 5 min o liberava por engano. Quem prefere qualidade pode aumentar `contextLimit`.

## Roadmap

| Prioridade | Item | Impacto | Risco | Esforço |
| --- | --- | --- | --- | --- |
| 1 | Medir qualidade: tarefas com teste objetivo, por modelo | alto: sem isso a economia não se sustenta | baixo, custa tokens | médio |
| 2 | Acumular 2 semanas de efeito medido entre sessões (`$.store`, só números) | alto | baixo | baixo |
| 3 | Rotear também o esforço (`effort`), que preserva o cache nos modelos atuais | alto, dado o tamanho dos contextos | médio | médio |
| 4 | Dar ao classificador um resumo mínimo do contexto | médio | médio: privacidade e custo | médio |
| 5 | Calibração adaptativa por categoria, só com sinais explícitos, limites fixos e volta | médio | alto sem os itens 1 e 2 | alto |
| 6 | Adaptador Codex pelo app-server | baixo hoje | médio: API experimental | alto |

O roteamento adaptativo ficou fora de propósito: sem medida de qualidade ele aprenderia a baratear, não a acertar.

## Limitações

- Conjuntos sintéticos pequenos, escritos e rotulados por quem ajustou as regras.
- As regras reconhecem cerca de 2% dos prompts reais como difíceis; o resto depende do classificador, que o replay não simula.
- Erro na rota (modelo bloqueado, limite de uso) perde aquele turno antes de voltar.
- A subida no meio de um turno só foi testada com motor simulado.
- Não testado: TUI interativa, app Desktop, Bedrock, Vertex, Foundry e rota com `availableModels`.

## Reverter

`mode: off` ou `dry-run` desliga o efeito na hora. As opções existentes continuam valendo e o estado antigo é completado ao carregar. A mudança está só no diretório de trabalho; depois de commitada, sai com um `git revert`.

## Consumo e desperdício (30 dias, `node eval/waste.mjs --days 30`)

Medido nos transcripts locais, sem chamadas à API. Preço de lista, escrita de 1 h. Não é fatura.

| Fonte | Participação do custo | Controlável? |
| --- | --- | --- |
| Leitura de cache (o contexto carregado a cada pedido) | 47% | parcial: depende do tamanho do contexto |
| Escrita por crescimento normal | 23% | parcial |
| Retomada após mais de 1 h (reescrita fria) | 11% | parcial: aviso antes de expirar |
| Primeira requisição da sessão | 4% | parcial: MCPs, skills e CLAUDE.md |
| Saída | 13% | parcial: `effort` |
| Possível invalidação de cache | 1,2% | sim, se for bug |
| Troca de modelo | 0,2% | sim, mas já é pequeno |
| Subagentes (fora da conta acima) | US$ 255 | parcial |

- Pedidos da conversa principal: 25.226 em 154 sessões; contexto médio de 266 mil tokens; 99% acima de 100 mil.
- **Compactação nativa já existe:** 249 eventos na conversa principal (automáticos e manuais), mediana de 368 mil para 51 mil tokens. Um motor próprio precisa superar isso.
- **Releituras:** 1.398 releituras do mesmo arquivo na mesma sessão, cerca de 71% dos bytes lidos. Cada leitura repetida fica no contexto e é lida de novo a cada pedido seguinte. Hipótese de maior alavanca, ainda não medida em custo.
- **Resultados de ferramenta:** Bash 41% do texto, Read 21%, consultas ao Amplitude e ao Jira menores. Imagens de Read e navegador somam 1.298 e ficam fora da conta de bytes.
- **Reconciliação com `eval/replay.mjs`:** o replay reporta 16.556 pedidos e 2.125 prompts porque descarta sessões que usam Fable, por ser uma régua de modelos de 3 níveis. Essas sessões somam cerca de 8.700 pedidos. A estimativa de política vale para o subconjunto sem Fable, não para o total.

## Decisões de contexto (pendentes)

- Nenhum motor de compactação próprio foi construído. A compactação nativa e a leitura de cache dominam, e o ganho líquido de uma compactação antecipada não foi medido.
- Aviso de retomada fria e deduplicação de releituras são candidatos. Só valem se o custo de teste compensar, e exigem autorização antes de tocar em ferramentas ou mensagens.

## Deduplicação de releituras (protótipo, desligada por padrão)

- Implementação: `core/reads.ts` (lógica pura, 3 testes) e hook `tool.call` em `Read` em `hooks/register.tsxx`. Opção `dedupeReads` (padrão `false`).
- Só age sobre leitura completa (sem `offset`, `limit` ou `pages`), com arquivo que mudou em tamanho ou mtime igual ao da leitura anterior, e com a leitura anterior ainda presente em `$.session.messages({ as: 'api' })`. Compactada, sai do contexto e não gera referência.
- A referência é um resultado de texto curto no lugar do conteúdo. Não muda mensagens antigas, então não quebra o prefixo do cache.
- **Testes:** 5 de hook com motor simulado (`hooks/reads.test.ts`): deduplica com a leitura no contexto, não deduplica depois da compactação, nem com arquivo alterado, nem em leitura parcial, e fica desligada por padrão. Total: 58 passando.
- **Ao vivo (Haiku, `claude -p`, cópia isolada do plugin com a opção ligada, sem a 0.1.1 instalada):**
  - Arquivo de 1.200 linhas (~233 KB), lido duas vezes e pergunta sobre a linha 600. Duas rodadas com a opção ligada e duas desligadas, em ordens diferentes:
    - ligada: custo US$ 0,0159 e 0,0162; 229 mil a 230 mil tokens processados no total; respostas corretas;
    - desligada: custo US$ 0,0722 e 0,0737; 274 mil a 277 mil tokens; respostas corretas.
  - A diferença de cerca de 45 mil tokens processados é o tamanho da segunda leitura. Ela deixa de entrar no contexto, e a escrita de cache cai de 118 mil para 69 mil tokens.
  - Amostra pequena: quatro sessões, três pedidos cada, uma tarefa simples. Não mede qualidade em tarefas longas nem o efeito de compactação.
- Estimativa para o histórico de 30 dias, ainda não medida em sessões reais: as releituras somam cerca de 20 MB de texto, perto de 5 milhões de tokens. Pelo teste controlado, cada releitura evitada economiza a escrita dela uma vez e a sua leitura nos pedidos seguintes. A economia real depende de quantos pedidos vêm depois; trate o intervalo de 2% a 5% como hipótese até medir com `eval/waste.mjs` antes e depois de ativar.
- Risco: o modelo pode precisar do conteúdo literal e aceitar a referência. Mitigação: a referência aponta para a leitura que está na conversa; se o modelo errar, a opção pode ser desligada.
