// Agrupamento sem perda: o prefixo que se repete em linhas seguidas aparece uma vez, no cabeçalho.
// `expand(group(x)) === x` é conferido a cada uso; se não fechar, a saída original é mantida.

const HEAD = '▸'
const PATH = /^((?:[A-Za-z]:[\\/])?[^:]*[./\\][^:]*):(?=\d+:)/
const NUMBERED = /^\d+[:-]/
const TAB = /^([^\t]+\t[^\t]+)\t/

/** `src/a.ts:12:x` e o contexto `src/a.ts-13-y`, em sequência, viram `▸ src/a.ts` + `12:x` + `13-y`. */
function groupPath(lines: string[]): string[] {
  const known = new Set<string>()
  for (const l of lines) { const m = PATH.exec(l); if (m) known.add(m[1]!) }
  // Linha de contexto usa `-`, que também aparece em nomes: só vale para arquivos já vistos com `:`.
  const context = (l: string): string | undefined => {
    for (let i = l.indexOf('-'); i > 0; i = l.indexOf('-', i + 1)) if (known.has(l.slice(0, i)) && NUMBERED.test(l.slice(i + 1))) return l.slice(0, i)
    return undefined
  }
  const keys = lines.map(l => PATH.exec(l)?.[1] ?? context(l))
  const out: string[] = []
  let current: string | undefined
  lines.forEach((l, i) => {
    const k = keys[i]
    if (k === undefined) {
      // Fora do grupo, o fim é explícito: a saída do comando seguinte nunca parece ser deste arquivo.
      if (current !== undefined && l !== '--') { out.push(HEAD); current = undefined }
      out.push(l)
      return
    }
    if (k !== current) {
      // Cabeçalho para uma linha só gasta mais do que economiza.
      const next = keys.slice(i + 1, i + 4).find(x => x !== undefined)
      if (next !== k) { if (current !== undefined) out.push(HEAD); current = undefined; out.push(l); return }
      out.push(`${HEAD} ${k}`)
      current = k
    }
    out.push(l.slice(k.length + 1))
  })
  return out
}

function groupTab(lines: string[]): string[] {
  const out: string[] = []
  let current = ''
  for (const l of lines) {
    const k = TAB.exec(l)?.[1] ?? ''
    if (k !== current) out.push(k ? `${HEAD} ${k}` : HEAD)
    current = k
    out.push(k ? l.slice(k.length + 1) : l)
  }
  return out
}

export function expand(text: string, by: 'path' | 'tab'): string {
  const out: string[] = []
  let current = ''
  for (const l of text.split('\n')) {
    if (l === HEAD) current = '' // fim do grupo
    else if (l.startsWith(`${HEAD} `)) current = l.slice(2)
    else if (!current) out.push(l)
    else if (by === 'tab') out.push(`${current}\t${l}`)
    else { const m = NUMBERED.exec(l); out.push(m ? current + m[0].slice(-1) + l : l) }
  }
  return out.join('\n')
}

export function group(text: string, by: 'path' | 'tab'): string | null {
  const lines = text.split('\n')
  const packed = (by === 'path' ? groupPath(lines) : groupTab(lines)).join('\n')
  return packed.length < text.length && expand(packed, by) === text ? packed : null
}
