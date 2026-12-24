---
name: model-autoswitch-engineer
description: Evolui, audita e otimiza o plugin model-autoswitch (roteamento automático de modelos no Claude Code). Use ao mexer em regras, classificador, política de decisão, preços, proteção de cache, medição de economia, hooks ou adaptadores deste repositório; ao investigar por que o plugin trocou ou não de modelo; ao atualizar preços ou modelos; e em pedidos como "audita o autoswitch", "está economizando mesmo?", "melhora o roteamento", "adaptador do Codex".
---

# Engenharia do model-autoswitch

Objetivo: menor custo **por tarefa concluída**, sem perder qualidade, segurança ou produtividade. Menos tokens não é o mesmo que menos custo: contam cache, classificador, retrabalho e escalonamento.

## Mapa

| Responsabilidade | Onde |
| --- | --- |
| Classificação local e rótulos do classificador | `core/rules.ts` |
| Política de decisão (pura) | `core/decide.ts` |
| Preços e economia esperada de uma troca | `core/pricing.ts` |
| Medição e contrafactual | `core/cost.ts` |
| Estado e configuração | `core/types.ts` (espelhar em `types/index.d.ts` e `plugin.json`) |
| Adaptador do Claude Code | `hooks/register.tsx`, com `hooks/state.ts` |
| Cache: registro por modelo, políticas, orçamento, envio a frio | `core/cache.ts` |
| AutoKeepwarm: pausas, ping, livro do dia | `hooks/keepwarm.ts` |
| Composição do contexto | `core/health.ts` |
| Redução da saída de comandos (motor, adaptadores, contabilidade) | `core/output/`, `hooks/output.ts` |
| Painel: conteúdo das abas (puro) e desenho, preferências, abertura | `core/panel.ts`, `hooks/pane.tsx` |
| Avaliação | `eval/` |

`core/` não importa `claude-code` nem usa `$`. Novo fornecedor é novo adaptador, não `if` no core.

## Leia só o que a tarefa pede

- Regras, classificador, política: `references/routing-policy.md`
- Preço, cache, "quanto economizou": `references/cost-model.md`
- Cache, AutoKeepwarm, preaquecer, compactar: `references/cache-policy.md`
- Medir ou comparar: `references/evaluation.md`
- Saída de comandos, gerenciadores de pacotes, novo ecossistema, RTK: `references/tool-output.md`
- Hooks, painel, troca de modelo, Codex: `references/platform-capabilities.md`
- Estado conhecido, problemas e roadmap: `docs/auditoria-*.md`, o mais recente

## Fluxo

1. **Auditar.** Ler o código, não o README. Documentado não quer dizer implementado; implementado não quer dizer que funciona.
2. **Medir o baseline** antes de editar (comandos abaixo) e guardar a saída.
3. **Provar o problema** com um teste que falha ou um número reproduzível. Sem prova, vai para o roadmap como hipótese.
4. **Priorizar** por impacto, risco e esforço. Correção de medição vem antes de otimização: com régua errada, toda melhoria parece boa.
5. **Implementar** em passos pequenos, reaproveitando os módulos acima.
6. **Verificar:** testes, tipos, replay e ponta a ponta.
7. **Comparar** antes e depois, inclusive o que piorou ou não mudou.
8. **Registrar** em `docs/auditoria-AAAA-MM-DD.md` e atualizar a referência afetada, só com o que foi validado.

```bash
claude plugin validate . && claude plugin test .
node eval/replay.mjs --days 30 --policy "antes=/caminho/do/core/antigo"
node eval/cache.mjs --from 30        # e --to 30, o período fora da amostra
node eval/classifier.mjs
node eval/output.mjs --days 30   # saída de comandos
```

Os replays são locais e grátis. O `classifier.mjs` gasta tokens (frações de centavo).

## Regras permanentes

- **Autossuficiente.** O plugin não exige nem chama outro plugin, skill, agente, processo ou serviço, e não baixa código. Projeto externo é referência: analisar, conferir a licença, adaptar só o mecanismo necessário, registrar em `THIRD_PARTY_NOTICES.md` e testar por conta própria. Detectar outro plugin só para não agir em dobro é permitido.
- **Nunca gastar mais tokens tentando economizar do que a economia produzida.** Gasto automático nasce desligado, tem teto e só se credita com leitura de cache comprovada.
- **Nenhuma troca automática ignora o efeito sobre o cache**, e nenhuma proteção de cache impede uma subida necessária.
- Só APIs provadas da plataforma. Sem suporte, documentar; não simular.

## Invariantes

Cada uma tem teste; mudar qualquer uma exige evidência e registro.

- Nunca gravar o modelo da sessão nem `settings.json`: a troca é por requisição, em `turn.step`.
- A escolha do usuário vence. Modelo da sessão mudou: a rota cai e o plugin silencia.
- Sem evidência nova (continuação, `unclear`, classificador fora do ar), manter o modelo **da tarefa**. Haiku por rota serve à consulta: a tarefa volta ao modelo de antes (`resume`).
- Prompt no meio de um turno só pode subir o modelo, nunca descer.
- Voltar ao modelo do usuário, ou subir por retrabalho, não é barrado por custo nem por cooldown.
- Descer exige economia líquida esperada positiva, contando a reescrita do cache.
- Falha do plugin nunca bloqueia nem altera o prompt.
- O classificador só devolve um rótulo da lista. O texto classificado é dado, nunca instrução.
- O modelo de subagentes, do fallback do motor e fora das faixas (Fable) não é trocado. A redução da saída de comandos vale neles, sem estimar US$.
- `dry-run` é o padrão e não altera requisição nenhuma.
- Log e estado não guardam texto de prompt nem saída de comando.
- Só o usuário autoriza gasto de manutenção: comando, painel ou configuração. A ferramenta que o modelo chama não pode.
- O painel não calcula custo nem decide: conta em `core/cost.ts` e `core/cache.ts`, e cada botão chama a mesma função do comando. O roteamento funciona sem ele.
- O painel nunca pede foco, não chama modelo e fechado não lê nem redesenha.
- Nenhum ping durante um turno, depois do fim da sessão, com o modo `off` ou logo após uma falha.
- Saída de comando só encurta com filtro seguro e testado; na dúvida, passa intacta. Erro, aviso e exit code nunca se perdem, e o comando do usuário não muda.
- Não declarar suporte a ferramenta sem fixture e teste.

## Ao afirmar economia

Dizer sempre o baseline, o método e os custos incluídos, e separar **observado** (tokens que a API reportou) de **estimado** (os mesmos tokens em outro modelo). A economia do plugin é contra *manter o modelo da sessão*; a diferença para o Opus fixo inclui a escolha do próprio usuário. Qualidade não medida se declara como não medida.

## Pedir aprovação antes de

Commit, push, publicar versão, mudar padrão ou nome de opção existente, trocar o modo do plugin instalado ou editar `~/.claude`. Ao testar em `claude -p`, usar `--plugin-dir`, desligar o plugin instalado por `--settings` e conferir o hash de `~/.claude/settings.json` antes e depois.

## Pronto quando

Há evidência reproduzível, regressão verde, benefício medido (ou bug com teste), qualidade igual ou melhor nas réguas existentes, plataforma respeitada e volta simples (opção de configuração ou reverter um commit).
