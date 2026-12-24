# Respostas eficientes

Política em `core/efficiency.ts` (pura) e `hooks/efficiency.ts`. Evidência e limites em `docs/respostas-eficientes-2026-12-24.md`.

## Regras que não podem regredir

- **Um texto fixo por nível.** Nada de modelo, hora, custo ou estado nele. O nível não é escolhido por prompt no plugin: mudaria o prefixo. Em `auto`, o texto descreve os três níveis e o modelo escolhe.
- **Travado na primeira requisição** (`latchGuide`). Só muda depois de compactar ou em conversa nova. Mudança no meio vira um aviso único no `context` do próximo prompt.
- **O motor grava o system prompt na primeira requisição** e o repete em toda requisição e retomada, até compactar (`--system-prompt-snapshot`). `prompt.compose` pode rodar sem que a resposta seja enviada. Por isso `$.store` guarda o que cada conversa recebeu; retomada sem registro recebe a política pelo prompt.
- **Nada em `off`, `dry-run`, `--bare` ou com estilo de saída** da pessoa. Render de análise (`/context`) não trava o nível.
- **Teto de 300 tokens** por nível, coberto por teste. Regra nova entra no lugar de outra.
- **Brevidade não decide modelo.** `core/decide.ts` não conhece o nível, e o nível não conhece a rota.
- **Uma execução por chamada.** O hook geral de `tool.call` nunca nega, guarda resultado nem chama `next` de novo.

## Ciclos

| Sinal | Condição | Aviso |
| --- | --- | --- |
| repetição | mesma chamada, mesmo resultado, leitura declarada pelo motor, nada alterado no meio | na 3ª, uma vez |
| falha | mesma chamada, mesmo erro (sem contar tempos), mesmo com edições no meio | na 3ª, uma vez |

- Recusa de permissão chega como `isError`; `isDenial` a reconhece pelo começo do texto do motor. Reconfira a cada versão do Claude Code.
- Resultado diferente zera a contagem: acompanhar uma execução não é ciclo.
- Qualquer chamada sem `isReadOnly` conta como possível mudança. Perde casos, mas não acusa quem está progredindo.
- Subagentes têm contagem própria. Compactar zera as chamadas.
- Só hashes e contagens. Títulos de etapa ficam no estado da sessão, para o painel; nunca em eventos, relatório ou `$.store`.

## Medir

Economia de saída só com `eval/ab.mjs` pago, com orçamento aprovado pela pessoa. Em 24/12/2026, 12 pares curtos no Sonnet não mostraram ganho; 15 pares longos mostraram −7,8% de saída (95%: −12,4% a −3,0%) e −3,6% de custo (−7,1% a 0,0%), sem falhas. Descarte o primeiro par: ele paga o cache frio. Custo das instruções é estimativa, já está no consumo e não é descontado do efeito líquido.
