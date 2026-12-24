# Política de roteamento

## Ordem da decisão (`decide()`)

1. Modo `off` ou modelo de sessão desconhecido: manter.
2. Regra do usuário (`extraRules`), depois as pesadas, stack trace e as leves.
3. Sem regra e o texto só autoriza seguir ("sim", "pode continuar"): modelo da tarefa.
4. Classificador opcional e pago (`useClassifier` começa falso). Sem chamada em retrabalho, continuação ou intervalo min=max. Rótulos disponíveis: `simple` → haiku, `standard` → sonnet, `hard` → opus, `unclear` → modelo da tarefa. Sem resposta em 4 s ou com erro: idem.
5. Classificador desligado: `defaultTier`.
6. Segundo retrabalho seguido: sobe um nível.
7. Limites `minTier`/`maxTier` e piso do Sonnet acima de `haikuMaxContext`.
8. Travas: silêncio após escolha manual, cooldown, custo.

**Modelo da tarefa** é o que está em uso, exceto no Haiku por rota do plugin: aí é o de antes da consulta (`state.resume`) ou o da sessão. Por isso a economia de ir ao Haiku é prevista para 1 prompt, não para `expectedTurns`.

Prompt digitado com um turno rodando (`turnId`): só regras locais e só para cima (`midTurnUpgrade`).

A rota é fixa até a próxima decisão. Trocar só por um turno pagaria a reescrita do cache duas vezes.

## Travas

| Movimento | Cooldown | Custo |
| --- | --- | --- |
| Descer | sim | só com `expectedSaving > 0` |
| Subir até o modelo do usuário | não | não |
| Subir por retrabalho repetido | não | não |
| Subir além do modelo do usuário | sim | barrado com cache quente acima de `contextLimit`, salvo se o destino também está em cache |
| Regra forte (`!`) para cima | não | não |
| Regra forte para baixo | sim | só com ganho positivo |

O silêncio manual vale para todos.

## Lições validadas (2026-12-23)

- **Pesadas antes das leves.** "Explique o root cause do deadlock" ia para o Haiku pelo verbo inicial.
- **`\w` e `\b` do JS são ASCII.** Em português usar `\p{L}` com a flag `u`; "segurança" e "memória" nunca casavam. As regras do usuário seguem sem `u`, por compatibilidade.
- **Leve com segunda ação não é leve** ("git status e depois corrija...").
- **Rótulos do classificador importam mais que o modelo.** Com `simple/standard/hard`, prompts sem contexto viravam `simple` (29 idas indevidas ao Haiku em 81 chamadas). Com rótulos descritivos e `unclear`, 0; em prompts inéditos, 0 de 33.
- **"Manter o atual" não é neutro.** Depois de `git status` no Haiku, "pode continuar" retomava a tarefa pesada no Haiku. O benchmark por prompt isolado não enxerga isso; testar sequências em `hooks/register.test.ts`.
- Novo requisito não é retrabalho: `REWORK` só casa afirmação de falha.

## Ao mudar uma regra

Adicionar o caso em `CASES`. Nunca ajustar regra olhando `HOLDOUT`: se ele precisar mudar, trocar o conjunto e registrar.

## Confirmação do Opus

- `core/approve.ts` decide quando perguntar; `approveOpus` em `hooks/register.tsx` pergunta. `decide()` não sabe da confirmação.
- Só um "sim" exato sobe. Fechar, texto livre, `-p` ou "não perguntar mais" refazem a decisão com teto no Sonnet.
- Sessão em Opus ou `minModel: opus` não pergunta: a pessoa já escolheu. Meio do turno não pergunta e para no Sonnet.
- A palavra que disparou a regra aparece só na pergunta. Nunca em evento, log ou estado.
- Caso real de 24/12/2026: "investigação" e "arquitetura" num texto colado levaram uma sessão Sonnet ao Opus, e os prompts ambíguos seguintes a mantiveram lá, ao dobro do custo.
