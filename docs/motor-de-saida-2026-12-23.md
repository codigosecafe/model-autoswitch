# Redução da saída de comandos: auditoria e resultado (2026-12-23)

## Ponto de partida

O pedido era ampliar o "Tool Output Optimization Engine". Ele **não existia** em nenhuma branch; só havia a deduplicação de `Read`. Foi criado agora.

## Onde está o volume (30 dias, Bash, transcripts locais)

| Família | Parte do texto de Bash (um comando pode contar em mais de uma) |
| --- | --- |
| comandos com `grep`/`rg` | 40% |
| comandos com `git` | 27% |
| `gh`/`az` | 1,8% |
| .NET | 0,8% |
| **JavaScript (todos os gerenciadores)** | **0,5%** |
| Mobile | 0,3% |
| Kubernetes/Terraform/Helm | 0,2% |
| Rust | 0,1% |
| Docker, JVM, Python (pip/pytest) | menos de 0,02% cada |

O grosso é conteúdo de arquivo (`sed`, `cat`, `git show`), que não se pode cortar com segurança.

## Resultado (`node eval/output.mjs --days 30`)

**Observado** sobre as saídas reais, com o RTK ativo na máquina: é o resíduo depois dele, não o ganho de quem não o usa.

- 1,21% dos caracteres de Bash a menos (702 mil de 57,9 milhões), em 782 de 17.851 saídas.
- Quase tudo vem do agrupamento de `grep`, que não perde nada. .NET e log de CI: 2 saídas cada.
- **Nenhuma saída de gerenciador JS foi reduzida nesse período**: são poucas e curtas, e as com erro passam intactas.
- 0,013 ms por saída.

Nas fixtures reais (o que cada caso rende quando acontece): Yarn 3 instalando −73%, pnpm 8 instalando −50%, testes aprovados (Vitest, Jest, Bun) −51% a −70%, .NET −40%, npm instalando −11%.

Ponta a ponta em `claude -p` com o RTK ativo: teste aprovado reduzido, teste com falha entregue inteiro, `settings.json` intacto.

## Não coberto

- Python, JVM, Flutter, Go, PHP, Ruby, mobile, Docker, Kubernetes, Terraform, `git` (fora `git grep`), Azure CLI: passam intactos. Entram por volume medido.
- npm 7 e 8, Yarn 2, turbo e nx: sem captura. O que não casa com regra passa intacto.
- Build, lint e typecheck de JS: só o ruído do gerenciador sai; não há filtro para vite, webpack ou next. Diagnóstico repetido fica, porque dois pacotes de um monorepo imprimem o mesmo caminho relativo.
- Ferramenta `PowerShell` e CMD: não ligadas. No Windows, só o Git Bash foi considerado (nomes `.cmd`/`.exe`, CRLF), por teste e não em máquina Windows.
- 26% do texto vem de comandos que o leitor recusa (laços, heredoc, `$(...)`).
- A detecção do projeto (`packageManager`, lockfile, workspaces) só rotula a contabilidade. Quem escolhe o filtro é o comando.
- Subagentes: caracteres contam, US$ não, porque o modelo deles não é conhecido no hook.
- Efeito na qualidade das respostas: não medido.
- MCP soma 45,8 milhões de caracteres, mas só 80 mil são espaço em JSON: compactar JSON não compensa.

## Desligar

`filterOutput: false`, ou modo `off`. Em `dry-run` só mede.
