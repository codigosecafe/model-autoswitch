---
name: model-autoswitch-engineer
description: Audite ou evolua o model-autoswitch no Claude Code. Use para roteamento, cache, custos, redução de saídas, respostas eficientes, hooks, painel, regressões e viabilidade de adaptadores.
---

# Engenharia do model-autoswitch

Minimize custo por tarefa correta. Meça qualidade e continuidade antes de atribuir ganho. Separe observação, hipótese e dado ausente.

## Ciclo de trabalho

1. Confira alterações locais, instruções, manifests e versões. Siga o fluxo de `hooks/register.tsx` até o recibo. Leia só a referência afetada.
2. Antes de editar, guarde o baseline e reproduza o defeito. Para comparar código local ainda sem commit, copie `core/` para fora do projeto.
3. Faça a menor mudança verificável. Teste o caminho de entrada e o resultado no kit da plataforma. Cubra falha e concorrência. Não confunda simulação com validação no provedor.
4. Execute os comandos abaixo na raiz. Para comparar E, o histórico precisa conter 084ad0b. Confira tipos com TypeScript compatível se os tipos do Claude Code estiverem disponíveis.
5. Atualize `docs/audit/model-autoswitch-audit.md` com amostra, referência, evidência, perdas, limites e reversão. Não mova limites para acomodar uma regressão.

```sh
claude plugin validate .
claude plugin test .
node eval/benchmark.mjs --check
```

## Referências sob demanda

- Escolha, retomada e retrabalho em `core/decide.ts` e `core/rules.ts` → `references/routing-policy.md`.
- Preços, versões e contrafactuais em `core/pricing.ts` e `core/cost.ts` → `references/cost-model.md`.
- TTL, pausa, concorrência e crédito em `core/cache.ts` e `hooks/keepwarm.ts` → `references/cache-policy.md`.
- Saída de ferramentas e fixtures em `core/output/` → `references/tool-output.md`.
- Instruções de resposta, ciclos e andamento em `core/efficiency.ts` e `hooks/efficiency.ts` → `references/response-efficiency.md`.
- Claude Code, Codex e painel → `references/platform-capabilities.md`.
- Replays privados, ablações e critérios → `references/evaluation.md`.

## Limites

- Mantenha o núcleo local, sem SDK, serviço ou plugin externo. Espelhe contratos em `core/types.ts`, `types/index.d.ts` e no manifest quando aplicável.
- Troque só em `turn.step`. Preserve escolha manual, fallback e subagentes. Confirme com `usage.model`. Só desça com ganho positivo, mesmo com regra forte.
- Classificador e manutenção exigem autorização explícita. Sem reenvio de histórico pessoal. Nunca use o modelo para desenhar o painel. Evite instruções injetadas por turno.
- Encaminhe a operação uma vez. Preserve permissões, falhas e detalhes incertos. Em dry-run mantenha conteúdo e modelo. Nunca reexecute comandos para recuperar saída.
- Não registre prompts, arquivos nem respostas. Não mude configurações pessoais, padrões públicos, gastos, commits ou publicação sem autorização. Use perfil descartável em sondas.
