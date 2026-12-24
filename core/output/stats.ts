// Contabilidade do motor de saída. Caracteres são observados; tokens e US$ são estimativa e ficam fora do efeito das trocas de modelo.
import type { PriceTable } from '../pricing'
import type { PanelRow } from '../panel'
import type { Mode, Tier } from '../types'
import type { Optimized } from './engine'

export type OutputStats = {
  /** Saídas de comando examinadas, em caracteres. */
  seen: number
  seenChars: number
  /** Reduzidas de fato (modo auto). */
  applied: number
  savedChars: number
  /** Só medidas (dry-run): o que teria saído. */
  measured: number
  wouldChars: number
  usd: number
  byTool: Record<string, { n: number; chars: number }>
}

export const emptyOutput = (): OutputStats => ({ seen: 0, seenChars: 0, applied: 0, savedChars: 0, measured: 0, wouldChars: 0, usd: 0, byTool: {} })

/** Aproximação usual para texto e código; o tokenizador real não está disponível aqui. */
export const CHARS_PER_TOKEN = 4

export function recordOutput(s: OutputStats, chars: number, r: Pick<Optimized, 'saved'> & { label: string } | null, applied: boolean, tier: Tier | undefined, prices: PriceTable): OutputStats {
  const next = { ...s, seen: s.seen + 1, seenChars: s.seenChars + chars }
  if (!r) return next
  if (!applied) return { ...next, measured: s.measured + 1, wouldChars: s.wouldChars + r.saved }
  const t = s.byTool[r.label] ?? { n: 0, chars: 0 }
  return {
    ...next,
    applied: s.applied + 1,
    savedChars: s.savedChars + r.saved,
    // Sem modelo conhecido (subagente, Fable), só caracteres. Piso: uma escrita de cache de 5 min. As releituras nas requisições seguintes não entram.
    usd: s.usd + (tier ? (r.saved / CHARS_PER_TOKEN) * prices[tier].cacheWrite / 1e6 : 0),
    byTool: { ...s.byTool, [r.label]: { n: t.n + 1, chars: t.chars + r.saved } },
  }
}

const n = (x: number): string => (x >= 1000 ? `${(x / 1000).toFixed(1)} mil` : String(Math.round(x)))

export function outputRows(s: OutputStats, enabled: boolean, mode: Mode): PanelRow[] {
  const state = !enabled || mode === 'off' ? 'desligada' : mode === 'auto' ? 'ligada' : 'só medindo (dry-run)'
  const rows: PanelRow[] = [{ text: `SAÍDA DE COMANDOS · redução ${state}`, tone: 'title' }]
  if (!s.seen) return [...rows, { text: '  nenhuma saída examinada ainda', dim: true }]
  const pct = (x: number) => `${((100 * x) / Math.max(1, s.seenChars)).toFixed(1)}%`
  rows.push({ text: `  examinadas: ${s.seen} · reduzidas: ${s.applied}` })
  if (s.applied) {
    rows.push({ text: `  a menos no contexto: ${n(s.savedChars)} caracteres (${pct(s.savedChars)})` })
    rows.push({ text: `  estimado: ~${n(s.savedChars / CHARS_PER_TOKEN)} tokens, ao menos US$ ${s.usd.toFixed(4)} de lista (fora do efeito do plugin)` })
    const top = Object.entries(s.byTool).sort((a, b) => b[1].chars - a[1].chars).slice(0, 4)
    rows.push({ text: `  ${top.map(([k, v]) => `${k}: ${n(v.chars)} em ${v.n}`).join(' · ')}`, dim: true })
  }
  if (s.measured) rows.push({ text: `  em dry-run teria tirado: ${n(s.wouldChars)} caracteres (${pct(s.wouldChars)}) em ${s.measured}` })
  return rows
}
