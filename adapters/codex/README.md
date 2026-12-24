# Adaptador Codex (não implementado)

A política de decisão vive em `../../core/` e não depende do Claude Code. Verificado em 2026-12-23 com codex-cli 0.166.0:

- **Hooks do Codex não trocam o modelo.** O `UserPromptSubmit` recebe o modelo ativo, mas a saída só acrescenta contexto ou bloqueia o prompt.
- **`codex app-server`** aceita `model` em `turn/start`, valendo para aquele turno e os seguintes. É o caminho viável, para um cliente próprio (experimental).
- **`codex exec -m`** permite escolher por execução, num wrapper.

**Cache no Codex** (lido no código do cache-tax 2.7.1, não testado aqui): um hook `PostModelRequest`, a partir do codex-cli 0.178.0, informa os tokens lidos do cache. Não há validade informada, nem como aquecer ou bloquear. Daria para mostrar idade e acerto; AutoKeepwarm e troca, não.

Um adaptador deve montar o `Input`, chamar `decide()` e `afterPrompt()`, e aplicar o modelo com um mapa próprio de `haiku | sonnet | opus` e uma tabela de preços própria. Na TUI do Codex, hoje, não há como trocar automaticamente.
