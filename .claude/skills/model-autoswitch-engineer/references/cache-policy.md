# Política de cache

O prompt cache vive no servidor, por modelo e por prefixo. O registro em `state.caches` é a melhor estimativa local: só a resposta da API (`cache_read_input_tokens`) confirma. `$.store` guarda preferências e o livro do dia; não é cache.

## Decisão do ping (`decideKeep`)

Compara deixar expirar com pagar um ping e decidir de novo, até onde o orçamento alcança. Sem dado confiável, não pinga. A chance de retomada parte de um valor inicial e aprende com as pausas do usuário (só durações agrupadas).

Para em: política ou modo `off`, cache não quente, plano perto do limite, vagas ocupadas por outras sessões, ping caro demais, orçamento, ganho esperado não positivo, modelo trocado, outro plugin ativo, falha.

O teto automático cresce só com metade da economia **comprovada**; teto do usuário nunca cresce.

## Ciclo

`onIdle` (fim do turno) agenda avaliação 10% antes da expiração, com margem mínima de 45 s → `fire` decide de novo, reserva no livro do dia com escrita condicional, envia, confere o recibo → `onActivity` (primeira requisição do turno) cancela tudo → `creditPause` credita se a leitura provar.

`gen` muda a cada atividade: uma resposta atrasada não mexe na conversa nova. Com rota ativa o ping usa `complete({ from: {}, model })`. Exija leitura de pelo menos metade do prefixo e escrita abaixo de 10% da leitura. Verifique modelo, prazo original e validade na retomada. Só avance o acumulador diário após `ifVersion` aceito.

## Trocas

`RETAIN`, `WARM_SWITCH` (destino com pelo menos metade do contexto em cache) e `COLD_SWITCH`. Preaquecer grava os mesmos tokens da troca fria e soma uma leitura (`prewarmExtraUsd` é sempre positivo): não reintroduzir sem prova nova.

## Envio a frio

A pergunta vem antes de `afterPrompt`: prompt segurado não muda a rota, não gasta cooldown nem conta retrabalho (o custo do classificador e uma troca manual já foram registrados).

Numa retomada em outro processo, `$.state` volta vazio. `recall` repõe o cache a partir de `sessions` em `$.store` (modelo, tokens e hora das últimas 50 conversas). Só "Não enviar" segura; fechar, falhar ou não haver quem responda envia. Compactar depois de esfriar não evita a reescrita.
