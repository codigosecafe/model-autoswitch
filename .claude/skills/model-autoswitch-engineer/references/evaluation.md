# Avaliação

| Ferramenta | Mede | Tipo |
| --- | --- | --- |
| `claude plugin test .` | regressão de política, custo, regras e hooks | observado, determinístico |
| `eval/cases.ts` `CASES` | regras locais, por categoria, PT e EN | regressão (as regras foram ajustadas a ele) |
| `eval/cases.ts` `HOLDOUT` | generalização das regras | observado, amostra pequena |
| `eval/cases.ts` `FRESH` | generalização do classificador | observado, amostra pequena |
| `hooks/register.test.ts` | sequências de prompts (consulta, continuação, meio do turno) | regressão |
| `eval/classifier.mjs` | acerto, latência e custo do classificador real | observado, varia entre execuções |
| `node eval/benchmark.mjs --check` | A–G, ablações, volume, trocas, cache, chamadas, p95, dependências, instruções | sintético, sem acesso a transcripts |
| `node eval/evidence.mjs 30` | retornos com leitura por ID e TTL reportado nas escritas | observado local |
| `node eval/efficiency.mjs 30` | custo das instruções de resposta e chamadas repetidas nos transcripts | calculado e observado local |
| `node eval/ab.mjs` | tarefas iguais com e sem respostas eficientes; só gasta com `--run --max-usd`. `--set longas` usa conversas de 5 prompts (24/12: 15 pares, −7,8% de saída, custo no limite); `--selftest` confere as verificações sem gastar | observado, pago; 24/12: 12 pares no Sonnet, sem ganho |
| `eval/replay.mjs` | custo de cada política sobre o uso real local | **estimado** |

## Replay

Lê os transcripts em `~/.claude/projects`, imprime só agregados e não envia nada. Simula um cache de 1 h por modelo e compara: manter o modelo inicial, Opus fixo, Sonnet fixo e as políticas passadas em `--policy nome=dir[@ttl]`. Para obter o core antigo: `git archive <commit> core | tar x -C <dir>`.

Limites: supõe os mesmos tokens em qualquer modelo; roda apenas as regras locais em auto, com preços por família. O classificador requer autorização e o teste pago usa apenas casos sintéticos; "difíceis em opus" conta apenas os prompts que as regras reconhecem. Percentual menor de custo **não** é melhora se "difíceis em opus" cai.

## Replay de cache

`eval/cache.mjs` refaz as pausas reais com `decideKeep()` de produção, aprendendo só com o passado, e mostra dois limites: sessão abandonada aberta ou fechada. Ajustar nos últimos 30 dias (`--from 30`) e conferir no período anterior (`--to 30`). A soma de roteamento e manutenção ainda não é simulada em conjunto.

Teste relógio e conflitos com `hooks/keepwarm.test.ts`. Para o CLI, use perfil descartável e servidor local sem credenciais. Uma resposta simulada prova o transporte. Hits do provedor exigem recibos reais.

## Ainda não medido

Qualidade por modelo e categoria, taxa de conclusão, retrabalho por modelo e roteamento adaptativo. Para medir qualidade é preciso um conjunto de tarefas com verificação objetiva (testes que passam ou falham), executado por modelo, com orçamento aprovado pelo usuário.

## Regras

- Prompt real de usuário nunca entra no repositório. Casos versionados são sintéticos.
- Repetir medições de LLM (3x ou mais) e comparar com a mesma amostra.
- Relatar também o que piorou e o tamanho da amostra.
