# Respostas eficientes (24/12/2026)

## O que foi feito

- Seção fixa no fim do system prompt, com cinco opções de nível. Ativa só no modo `auto` do plugin.
- Aviso único ao modelo quando a mesma chamada se repete sem progresso.
- Painel: progresso, etapa atual, próxima ação, chamadas, erros e bloqueio na Overview; repetições em Tools; custo das instruções em FinOps.
- Botões de nível na aba Settings, `/autoswitch respostas [nível]` e a opção `responseEfficiency`.

Referência de comportamento: i-have-adhd (MIT, ver `THIRD_PARTY_NOTICES.md`). Ficaram de fora as regras que contrariam o objetivo daqui: repetir o estado a cada turno, estimar tempo sempre, limitar listas a cinco itens e terminar sempre com uma próxima ação.

## Evidência

**Claude Code 2.1.355 real, com provedor falso local** (cinco requisições, quatro leituras iguais, sem gasto):

| Configuração | Seção presente | Versões do system prompt | Avisos |
| --- | --- | --- | --- |
| `auto` | 5 de 5 | 1 | 1 |
| `auto` com `responseEfficiency: off` | 0 de 5 | 1 | 0 |
| `dry-run` | 0 de 5 | 1 | 0 |

Outros cenários na mesma sonda:

| Cenário | Resultado |
| --- | --- |
| 4 leituras iguais, 4 falhas iguais de `node`, 4 `grep` sem achado | um aviso em cada, junto do 3º resultado |
| comando recusado por permissão | nenhum aviso; chega como erro, não como `deny` |
| mudar para `compact` no meio | system prompt igual, um aviso |
| compactar depois disso | system prompt novo em `compact`, sem aviso repetido |
| começar em `dry-run` e retomar em `auto` | o motor repete o prompt antigo; a política chega uma vez pelo prompt |

O último caso falhava na primeira versão: a política nunca chegava e o painel dizia que sim. Tudo isso prova o que é enviado, não o acerto de cache no provedor.

**Custo das instruções** (calculado, preço de lista, 245 tokens estimados em `auto`): no Opus, US$ 0,0068 a cada 100 requisições em cache. Elas se pagam com 98 tokens de saída a menos na primeira requisição e 2,5 em cada uma das seguintes.

**Repetições nos transcripts locais de 30 dias** (observado, 51.485 chamadas em 1.965 conversas com ferramentas):

- 59 chamadas repetidas com o mesmo resultado (0,11%), cerca de 64 mil tokens de resultado.
- 2 ciclos chegariam ao aviso, os dois de falha.

É um limite inferior: o replay deduz pelo nome o que é leitura, trata comando composto como alteração (o que zera a contagem) e pode perder releituras já encurtadas por `dedupeReads`. O ganho do aviso não foi determinado. Sem disparar, ele não gasta tokens.

## Comparação paga: sem ganho observado

`eval/ab.mjs`, Sonnet, 4 tarefas sintéticas, 3 repetições, 12 pares, US$ 1,55 de lista. Médias por execução:

| Medida | Sem | Com |
| --- | --- | --- |
| Concluídas e corretas | 12 de 12 | 12 de 12 |
| Tokens de saída | 953 | 1.009 (+6%) |
| Tamanho da resposta final (caracteres) | 843 | 808 (−4%) |
| Chamadas de ferramenta | 2,9 | 3,3 |
| Erros de ferramenta | 0,50 | 0,58 |
| Chamadas repetidas | 0 | 0 |
| Leitura / escrita de cache | 95.919 / 12.166 | 106.941 / 10.113 |
| Custo | US$ 0,0678 | US$ 0,0612 |
| Custo sem o primeiro par | US$ 0,0609 | US$ 0,0628 (+3%) |

- O custo menor da linha "Custo" é artefato: a primeira execução de todas, sem a política, pagou US$ 0,143 pelo cache ainda frio. Tirando esse par, a política custou um pouco mais.
- A saída foi menor com a política em 5 de 12 pares. Com esta amostra, a diferença não se distingue do acaso.
- As tarefas são curtas e as verificações, simples: não dizem nada sobre conversas longas, Opus ou perda fina de qualidade.
- Nenhuma tarefa gerou ciclo, então o aviso não foi avaliado.

## Conversas longas: menos saída, custo no limite

`eval/ab.mjs --set longas`, Sonnet, 3 conversas de 5 prompts, 5 repetições, 15 pares completos, US$ 6,57 de lista, com aquecimento fora da conta.

| Medida | Sem | Com | Diferença média por par (95%) |
| --- | --- | --- | --- |
| Verificações aprovadas | 95 de 95 | 95 de 95 | sem diferença |
| Tokens de saída | 9.001 | 8.311 | −7,8% (−12,4% a −3,0%) |
| Tamanho das respostas (caracteres) | 6.943 | 6.351 | −9,4% (−12,8% a −5,8%) |
| Custo | US$ 0,2173 | US$ 0,2089 | −3,6% (−7,1% a 0,0%) |
| Chamadas de ferramenta | 13,9 | 13,8 | sem diferença clara |
| Erros de ferramenta | 1,67 | 1,67 | sem diferença |

- A queda de saída aparece em 12 de 15 pares. A do custo fica no limite do acaso.
- Custo por conversa: construção −3,7%, depuração −6,2%, análise −0,8%. Com 5 pares cada, nenhum isolado é conclusivo.
- Todas as execuções passaram em tudo, então as verificações não distinguem perda fina de qualidade.
- Não houve repetição nem ciclo: o efeito vem do texto, não de menos trabalho.
- Leitura e escrita de cache não mudaram de forma clara.

## Não medido

- Opus, Haiku e retrabalho depois da resposta.
- Efeito do aviso de ciclo.
- Aparência do painel numa sessão real. O conteúdo é coberto por testes.

## Limites

- Subagentes, planejamento e documentação em excesso, e confirmações desnecessárias, dependem só da instrução.
- O plugin não sabe que nível o modelo escolheu em `auto`; mostra só o configurado.
- Progresso exige uma lista de tarefas (`TodoWrite`, `TaskCreate`/`TaskUpdate` ou a lista do app Desktop).

## Reverter

`responseEfficiency: off` desliga instruções e avisos. A contagem de chamadas para o painel continua.
