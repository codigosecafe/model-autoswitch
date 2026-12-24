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
