// Saúde do contexto: o que ocupa a janela e quanto custa carregar isso a cada requisição. Puro.
// A contagem vem do motor (estimativa local, sem chamada ao modelo).
import { priceAt, type PriceTable } from './pricing'
import type { Tier } from './types'

export type Breakdown = {
  categories: readonly { name: string; tokens: number; kind?: string; isDeferred?: boolean }[]
  memoryFiles?: readonly { tokens: number }[]
  mcpTools?: readonly { serverName: string; tokens: number; isLoaded: boolean }[]
  skills?: { tokens: number }
  totalTokens?: number
}

/** Fração do contexto a partir da qual vale rever uma fonte fixa. */
const HEAVY = 0.1

export function healthText(b: Breakdown | undefined, tier: Tier | undefined, prices: PriceTable): string {
  if (!b) return 'composição do contexto: indisponível'
  // Espaço livre e reserva de autocompactação ocupam a janela, mas não são enviados.
  const rows = b.categories.filter(c => c.tokens > 0 && !c.isDeferred && !/free|livre|buffer/i.test(`${c.kind ?? ''} ${c.name}`)).sort((x, y) => y.tokens - x.tokens)
  const total = rows.reduce((a, c) => a + c.tokens, 0)
  if (!total) return 'composição do contexto: indisponível'
  const rate = tier ? priceAt(tier, total, prices).cacheRead : null
  const line = (name: string, n: number) =>
    `  ${name}: ${n.toLocaleString('pt-BR')} tokens (${Math.round((100 * n) / total)}%)${rate === null ? '' : ` · US$ ${((n * rate * 100) / 1e6).toFixed(3)} a cada 100 requisições em cache`}`
  const out = ['composição do contexto (contagem estimada pelo Claude Code, sem gastar tokens):', ...rows.slice(0, 8).map(c => line(c.name, c.tokens))]
  const memory = (b.memoryFiles ?? []).reduce((a, m) => a + m.tokens, 0)
  const servers = new Map<string, number>()
  for (const t of b.mcpTools ?? []) if (t.isLoaded) servers.set(t.serverName, (servers.get(t.serverName) ?? 0) + t.tokens)
  const mcp = [...servers].sort((x, y) => y[1] - x[1])
  const tips = [
    ...(memory > total * HEAVY ? [`memória (CLAUDE.md, MEMORY.md e afins) ocupa ${Math.round((100 * memory) / total)}%: reveja o que vale para toda sessão`] : []),
    ...(mcp.reduce((a, [, n]) => a + n, 0) > total * HEAVY ? [`ferramentas MCP carregadas pesam; a maior é ${mcp[0]![0]}: desligue os servidores que esta tarefa não usa`] : []),
    ...((b.skills?.tokens ?? 0) > total * HEAVY ? ['descrições de skills passam de 10%: desligue plugins que não usa'] : []),
  ]
  return [...out, ...tips.map(t => `sugestão: ${t}`)].join('\n')
}
