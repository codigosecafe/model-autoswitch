# Auditoria do painel lateral, 2026-12-23

Painel analisado: model-autoswitch `b673fff`. Referência: claude-code-filetree `b9066ff` (0.15.1, MIT). Ambiente: macOS, Claude Code 2.1.354.

## Comparação

| Ponto | filetree 0.15.1 | Antes | Agora |
| --- | --- | --- | --- |
| Abrir | sozinho, ligado por padrão | só `/autoswitch live` | sozinho se a pessoa ligar; sem foco |
| `/clear` | repõe | mostrava a política da configuração, não a escolhida, até o próximo turno | repõe política e preferências; o cache da conversa antiga não volta |
| Fechado na mão | não reabre na sessão | não se aplicava | não reabre no processo |
| Sem lugar ao lado | fecha sozinho | ocupava a conversa | fecha se abriu sozinho, fica se foi pedido |
| Navegação | teclas próprias e mouse | nenhuma | sete abas, `1` a `7` ou clique |
| Largura | esconde ícones | ignorava | nomes inteiros, curtos em duas linhas, uma por vez |
| Atualização | consulta o git a cada 2 s | por evento, mais 30 s fixos | por evento; relógio só na aba Cache com cache quente |
| Lista longa | só linhas visíveis | últimas 8 | limitada pela altura |
| Preferências | opção e comando | nenhuma | aba, compacto e abertura, em `$.store` |

O painel foi evoluído, não reescrito: o estado e os eventos são os mesmos, e o desenho saiu de `hooks/register.tsx` para `hooks/pane.tsx`.

## Correções

Achadas lendo o código ou usando o painel numa sessão real:

1. `MODEL_SWITCH_CONFIRMED` era repetido a cada turno roteado e nunca saía na volta ao modelo da sessão. Agora sai uma vez por troca, nos dois sentidos.
2. O painel tinha uma lista única que passava da altura visível, com os motivos em inglês.
3. O modelo ativo aparecia como indisponível antes do primeiro prompt.
4. "Recomendado" repetia o modelo que já estava em uso.
5. O painel pedia redesenho a cada 30 s mesmo sem nada para contar.
6. `MODEL_SWITCH_FAILED` saía a cada requisição de um turno em que outro modelo respondia. Agora é um registro por troca.
7. A subida no meio do turno não gerava evento, então o histórico não a explicava. O mesmo valia para desligar o plugin com uma rota ativa.

## Contas

A soma das parcelas de "economia por estratégia" é igual ao efeito líquido por teste. O custo da troca no cache usa a mesma função da medição (`withoutRecache`). `core/panel.ts` só formata.

## Medição

Montagem das linhas, sem o motor (`node --expose-gc eval/panel.mjs [core]`, 20 mil desenhos, estado cheio):

| | p50 | p99 | linhas | bytes |
| --- | --- | --- | --- | --- |
| Antes, painel único | 3,8 µs | 9,7 µs | 40 | 1915 |
| Overview | 0,8 µs | 1,3 µs | 14 | 620 |
| Routing (a mais pesada) | 13,1 µs | 49,9 µs | 38 | 1582 |
| Demais abas | até 1,5 µs | até 1,9 µs | 7 a 23 | 342 a 1112 |

Routing ficou mais lenta que o painel antigo porque traduz motivos e mostra mais histórico; são microssegundos. Nenhuma versão retém memória entre desenhos.

Processo real, terminal de 180 colunas, painel aberto e parado por 22 s, uma execução de cada:

| | CPU | saída no terminal | memória |
| --- | --- | --- | --- |
| Sem o plugin | 3,2 ms/s | 0 bytes | 181 MB |
| Antes | 3,2 ms/s | 0 bytes | 217 MB |
| Agora | 2,7 ms/s | 0 bytes | 222 MB |

As diferenças de CPU estão dentro do ruído. A memória de 5 MB a mais que antes também pode ser ruído. Da tecla até a aba na tela: mediana de 18 ms, pior caso de 19 ms, em 14 trocas.

## Compatibilidade

| Cenário | Situação |
| --- | --- |
| Terminal em tela cheia, 180 e 120 colunas | visto em sessão real |
| 90 e 60 colunas | visto: painel pedido vai para cima do prompt |
| 24 a 200 colunas | kit de testes |
| Tema escuro e claro | visto |
| Junto com o filetree e o cache-tax | visto: dois painéis em abas do motor |
| Sem o filetree | visto: todas as demais sessões rodaram com ele desligado |
| Abrir sozinho, `/clear`, fechar na mão, pedir de novo | visto |
| Troca real sonnet, haiku, sonnet | vista nas abas Overview, Routing e FinOps |
| Desktop | só no kit de testes; **pintura real não verificada** |
| Windows e Linux | **não verificado** |

Evidência visual, capturada de sessões reais: [Overview](img/painel-overview.svg), [Routing](img/painel-routing.svg) e [Settings no tema claro](img/painel-settings-claro.svg).

## Limitações

- Aberto sozinho, o painel fecha se a janela estreitar e não volta quando ela alargar; `/autoswitch live` reabre.
- O orçamento diário escolhido no painel vale sobre `keepwarmDailyUsd`.
- O Claude Code escolhe lado e lugar do painel. Sem pedido, ele só aparece com 144 colunas (110 se você já o pediu antes).
- Sem confiança do classificador e sem checkpoints: a plataforma não os oferece a plugins.
- Tokens de ferramentas são a estimativa do Claude Code e cobrem só o que ainda está na conversa.
- "Releituras evitadas" vale tamanho do arquivo dividido por 4, e não vira US$.
- Os sinais de qualidade contam falhas que você relatou. A qualidade das respostas não é medida.
- As contagens começam na 0.3.0 e valem por sessão.
