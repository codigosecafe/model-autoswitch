# Cache Intelligence: auditoria e resultados (2026-12-23)

Referências analisadas: model-autoswitch `8d2d119` (0.2.0) e cache-tax `6fddfeb` (2.7.1, MIT). Ambiente: Claude Code 2.1.354. Números de uso em % do custo de lista; "observado" veio da API, "estimado" veio de replay.

## Resumo

- A manutenção de cache agora é do próprio plugin, sem depender de outro. Começa **desligada**; o usuário autoriza uma vez.
- O ganho estimado em cache de 1 h é **pequeno**: 1,2% a 5,6% na política adaptativa. É maior com cache de 5 min.
- Considerar o cache do destino na troca **não mudou nenhuma decisão** no replay: sem ganho medido e sem regressão.
- Preaquecer o destino antes de trocar **nunca economiza**. Foi medido e não foi implementado.

## O que veio da referência

| Mecanismo do cache-tax | Classificação | Destino |
| --- | --- | --- |
| Ping com o prefixo da conversa | reaproveitável | `hooks/keepwarm.ts`; com rota ativa usa outra chamada (ver sondas) |
| Um ping por vez, descarte se a conversa andou, recibo quente | reaproveitável | `hooks/keepwarm.ts` |
| Janela fixa, `/keepwarm <horas>` manual | aprimorável | trocado por decisão calculada a cada ping |
| Aviso ou bloqueio de envio a frio | aprimorável | `coldGuard`: avisa por padrão, pergunta se pedido |
| Nova tentativa após falha | incompatível | para até o próximo prompt; não insiste em 429 |
| Tabela de preços, histórico e telemetria próprios | desnecessária | já existiam em `core/pricing.ts` e `core/cost.ts` |
| Linha de status e página externa | desnecessária | o painel já existia |
| Adaptador Codex | incompatível | só leitura; ver `adapters/codex/README.md` |

## Sondas reais (centavos, sessões isoladas)

| Pergunta | Observado |
| --- | --- |
| `fork` com rota ativa aquece o modelo da rota? | Não: usa o da sessão, leu 0 e escreveu 46.561 |
| `complete({ from: {}, model })` lê o cache da rota? | Sim: leu 46.557, escreveu 4. O `expiresAt` do motor não anda, então o plugin mantém o próprio relógio |
| Caches de modelos diferentes convivem? | Sim: na volta A→B→A, leu 60.065 e escreveu 87 |
| Troca direta × preaquecer e trocar | Preaquecer escreveu os mesmos 32 mil tokens e ainda pagou a leitura; ganhou cerca de 0,4 s |
| `$.store` com `ifVersion` serve de trava? | Sim: 2 sessões × 20 incrementos, 40 de 40 |
| Ping automático, sem rota e com rota, no plugin final | Os dois foram aceitos como leitura do cache; o turno seguinte leu 47 mil tokens. Duas sessões simultâneas somaram 2 pings no mesmo livro do dia |

A última linha usou uma cópia descartável com intervalo de 20 s e decisão forçada: prova o caminho até a API, não a espera de 54 min. No plugin sem alteração, com cache de 5 min, o plano foi deixar expirar (8% de chance de retomada).

Outras confirmações em sessões reais:

- Depois de 6,5 min parada em cache de 5 min, a sessão leu 0 e reescreveu 48 mil tokens.
- Com o cache-tax ativo, o plugin o detecta e o AutoKeepwarm fica parado.
- `$.state` volta vazio em `--resume`, e o Claude Code pulou nosso hook `classic.SessionStart`. O cache da conversa passou a ser reposto de um registro local (modelo, tokens e hora), e a retomada em outro processo o mostrou correto. Conversa anterior à instalação não tem registro, então não recebe aviso na primeira mensagem.

`$.store` é estado local do plugin. Não é o prompt cache, que vive no servidor e só se confirma pelos tokens lidos.

## Manutenção de cache (estimado, `eval/cache.mjs`)

Economia líquida, já sem os pings. Os dois valores são os limites: sessão abandonada continua aberta / é fechada.

| Braço | 1 h, últimos 30 dias | 1 h, período anterior | 5 min, 30 dias | 5 min, anterior |
| --- | --- | --- | --- | --- |
| sem manutenção | 0 | 0 | 0 | 0 |
| regra padrão do cache-tax | 1,0 / 1,2 | 0,5 / 0,9 | 17,9 / 19,5 | 11,5 / 15,0 |
| janela fixa de 6 h | 1,6 / 2,8 | 3,7 / 6,2 | 21,4 / 23,9 | 13,9 / 18,5 |
| econômica | 0,8 / 1,2 | 2,5 / 2,9 | 4,2 / 5,1 | 5,1 / 7,8 |
| **adaptativa** | **1,2 / 1,9** | **4,3 / 5,6** | 4,3 / 6,6 | 10,0 / 11,4 |
| continuidade | 1,1 / 2,6 | 3,8 / 5,8 | 7,3 / 9,8 | 12,5 / 15,4 |

- A janela fixa de 6 h **ganha** da adaptativa em três das quatro colunas. A adaptativa gasta cerca de metade dos pings em 1 h e tem teto; é troca de ganho por risco menor, não superioridade.
- Em 5 min as políticas ficam bem atrás das regras fixas, porque o orçamento as segura. O uso local é quase todo de 1 h (99,4% das escritas), então não ajustei para esse caso.
- A chance inicial de retomada veio dos últimos 30 dias; o período anterior é o teste fora da amostra.

## Roteamento (estimado, `eval/replay.mjs --days 30`, só regras)

| Política | Custo contra manter o modelo | Difíceis em Opus |
| --- | --- | --- |
| antes (`8d2d119`) | −12,6% | 32 de 45 |
| agora | −12,6% | 32 de 45 |

36 trocas, 4 com o destino ainda em cache. Em todo o histórico, −22,3% nas duas. O caso que muda (voltar a um modelo ainda quente) tem teste, mas quase não aparece neste uso.

## Cenários pedidos

| Braço | Situação |
| --- | --- |
| A, sem plugins | baseline do replay. O histórico não é puro: o cache-tax estava instalado e pingando desde 23/11/2026 |
| B, autoswitch atual | replay e 79 testes |
| C, só cache-tax | regra reproduzida no replay; o plugin em si não foi executado para comparação |
| D, autoswitch com cache | parcelas acima, medidas em separado; a soma **não** foi simulada em conjunto |
| E, versão completa | 124 testes e sondas; sem comparação de custo ponta a ponta, que exigiria tarefas pagas |

Troca de modelo: ficar, trocar direto, preaquecer e trocar, trocar e voltar foram medidos com chamadas reais; alternar com caches quentes foi inferido da volta A→B→A. Compactar e trocar, e manter durante a pausa e depois trocar, têm só cálculo e testes.

## Não implementado, e por quê

- **Preaquecer antes de trocar:** antecipa uma escrita inevitável e soma uma leitura. O painel mostra sempre zero.
- **Compactar sozinho:** perde detalhe, e depois de esfriar não evita a reescrita. Só vira sugestão, com o cache ainda quente.
- **CHECKPOINT e RESTORE:** não há API confirmada para restaurar uma conversa. Quem quer recomeçar usa `/clear` ou `/resume`.
- **COMBINED:** as estratégias já se somam (rota, manutenção e aviso); um estado próprio não decidiria nada novo.
- **Codex:** não informa validade nem deixa um hook trocar modelo ou aquecer.
- **Editar CLAUDE.md, MEMORY.md, skills ou MCPs:** o plugin só aponta o peso de cada um em `/autoswitch context`.

## Não verificado

- Pintura real do painel e dos botões no Desktop e no terminal. Os testes conferem a árvore desenhada nos dois.
- Ping depois de 54 min numa sessão real, e com o computador suspenso: o relógio atrasa, e o plugin trata como cache expirado.
- Pergunta de envio a frio num terminal real (`ask`), Bedrock, Vertex e Foundry.
- Efeito sobre a qualidade das respostas e sobre a cota de assinatura. Os valores são de lista, não economia na fatura.

## Problema antigo encontrado

`eval/waste.mjs` mostra sempre 0 em "após compactação nativa": o marcador nunca é preenchido. Não foi corrigido aqui.

## Como voltar atrás

`/autoswitch keepwarm off` e `coldGuard: off` devolvem o comportamento da 0.2.0, fora a consideração do cache do destino, que só sai revertendo o commit.
