# Modelo de custos

Preços em `core/pricing.ts`, conferidos em 2026-12-23 em <https://platform.claude.com/docs/en/about-claude/pricing>. Reconferir quando sair modelo novo ou a cada auditoria.

## O que domina a conta

No uso real medido, o contexto mediano passa de 250 mil tokens e 98% das requisições passam de 100 mil. Então:

- **Leitura de cache** a cada requisição pesa tanto quanto a saída. Um prompt gera cerca de 5 requisições (mediana).
- **Escrita de 1 h** custa 2x a entrada; a de 5 min, 1,25x. Em assinatura, dentro do plano, a conversa principal usa 1 h. Ler `ephemeral_1h_input_tokens`; nunca supor.
- **Haiku 5.5 acima de 100 mil tokens custa 5x**, na requisição inteira e contando cache. O corte é por requisição: medir em `turn.step`, porque `turn.complete` traz a soma do turno.
- **Cada modelo tem o seu cache.** O destino pode reaproveitar parte do prefixo. Só o recibo comprova leitura.

## Antes de trocar: `expectedSaving`

`custo(ficar) − custo(trocar)` por `expectedTurns` prompts, com 5 requisições cada: primeira leitura ou reescrita, releituras, saída e tokens novos. Com cache frio, os dois lados pagam a escrita. `STEPS`, `OUT_TOKENS` e `NEW_TOKENS` vêm do replay; recalibrar com ele.

Ir ao Haiku é consulta com volta marcada (`returns`): soma o que o modelo de origem terá de escrever ao voltar (o que a consulta acrescentou e, se ele estava frio, o contexto inteiro). Sem isso, adiar uma escrita parecia economia. Efeito: do Sonnet, com 100 a 150 mil tokens, a consulta não compensa; abaixo de 100 mil continua compensando.

## Depois: `addStep`

- `costUsd`: tokens reais no modelo que respondeu.
- `sessionUsd`: sem o plugin. Na requisição após a troca, o que estava em cache quente conta como **leitura**: a reescrita é custo da troca. Sem isso, a 0.1.1 mostrava ganho justamente na requisição que dava prejuízo.
- `borrowed`: contexto que o modelo da rota já achou em cache ao abrir a conversa (de outra sessão). Na primeira volta, o modelo da sessão teria de escrevê-lo de qualquer jeito, então não conta como custo da troca.
- `baselineUsd`: o mesmo, no modelo de referência fixo.
- `classifierUsd`: diferença de `$.session.usage().cost.usd` em volta da chamada.
- Efeito líquido estimado = `sessionUsd − costUsd − classifierUsd + keepNetUsd`. Delta de classificação ausente ou nulo fica marcado como desconhecido. Confira o preço do ID em `pricesForModel` e a tabela por família usada nas projeções.

## Manutenção de cache

`keepNetUsd = avoidedUsd − usd dos pings`, parcela separada do efeito do roteamento. A reescrita evitada só conta com ping aceito, retomada depois do prazo original e leitura confirmada na resposta. Se o cache só está quente pelos pings, `addStep` trata a requisição como fria: sem isso a economia contaria duas vezes.

## Não entra na conta

Subagentes (medidos à parte), preço negociado, taxa por assento, regiões com acréscimo, modo rápido, tokens a mais ou a menos que outro modelo gastaria e retrabalho causado por resposta pior.
