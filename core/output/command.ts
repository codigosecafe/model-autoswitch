// Leitura conservadora de uma linha de comando POSIX. O que não for entendido devolve null, e a saída passa intacta.
import type { Segment } from './types'

export type Pipeline = Segment[]
export type Parsed = { pipelines: Pipeline[]; /** Último `cd` literal, se houver. */ cwd?: string }

const KEYWORDS = new Set(['for', 'while', 'until', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'case', 'esac', 'function', 'select', '{', '}', '!', '[[', 'eval', 'exec', 'xargs'])
/** Prefixos que só executam o comando seguinte, com os argumentos próprios que consomem. */
const WRAPPERS: Record<string, number> = { rtk: 0, proxy: 0, time: 0, command: 0, nohup: 0, env: 0, sudo: 0, timeout: 1 }

/** `C:\x\npm.cmd` e `/usr/bin/npm` viram `npm`. */
export const baseName = (w: string): string => (w.split(/[\\/]/).pop() ?? w).replace(/\.(cmd|exe|bat|ps1)$/i, '').toLowerCase()

function segmentOf(words: string[]): Segment | null {
  let i = 0
  while (i < words.length) {
    if (/^[A-Za-z_]\w*=/.test(words[i]!)) { i++; continue }
    const skip = WRAPPERS[words[i]!]
    if (skip === undefined) break
    i += 1 + skip
    // Opções do próprio prefixo (`sudo -u x`, `env -i`) mudam o que vem depois: não adivinhar.
    if (words[i]?.startsWith('-')) return null
  }
  const w = words[i]
  if (w === undefined) return { name: ':', args: [] } // só atribuições
  if (KEYWORDS.has(w)) return null
  return { name: baseName(w), args: words.slice(i + 1) }
}

export function parseCommand(src: string): Parsed | null {
  const pipelines: Pipeline[] = []
  let pipe: Pipeline = []
  let words: string[] = []
  let word: string | null = null
  let cwd: string | undefined
  let bad = false

  const endWord = () => { if (word !== null) words.push(word); word = null }
  const endSegment = (required: boolean) => {
    endWord()
    if (!words.length) { if (required) bad = true; return }
    const s = segmentOf(words)
    words = []
    if (!s) { bad = true; return }
    if (s.name === 'cd' && s.args.length === 1) cwd = s.args[0]
    pipe.push(s)
  }
  const endPipeline = () => { endSegment(pipe.length > 0); if (pipe.length) pipelines.push(pipe); pipe = [] }

  for (let i = 0; i < src.length && !bad; i++) {
    const c = src[i]!
    if (c === "'") {
      const end = src.indexOf("'", i + 1)
      if (end < 0) return null
      word = (word ?? '') + src.slice(i + 1, end); i = end
    } else if (c === '"') {
      let s = '', j = i + 1
      for (; j < src.length && src[j] !== '"'; j++) {
        if (src[j] === '`' || (src[j] === '$' && src[j + 1] === '(')) return null
        if (src[j] === '\\' && '"\\$`\n'.includes(src[j + 1] ?? '')) j++
        s += src[j]
      }
      if (j >= src.length) return null
      word = (word ?? '') + s; i = j
    } else if (c === '\\') {
      const n = src[++i]
      if (n === undefined) return null
      if (n === '\r' && src[i + 1] === '\n') i++
      else if (n !== '\n') word = (word ?? '') + n
    } else if (c === '`' || c === '(' || c === ')') return null // substituição, subshell, função
    else if (c === '#' && word === null) { while (i + 1 < src.length && src[i + 1] !== '\n') i++ }
    else if (c === ' ' || c === '\t' || c === '\r') endWord()
    else if (c === '\n' || c === ';') endPipeline()
    else if (c === '>' || c === '<') {
      if (c === '<') return null // entrada redirecionada, heredoc, substituição de processo
      if (word !== null && /^\d$/.test(word)) word = null // descritor: 2>
      endWord()
      if (src[i + 1] === '>') i++
      if (src[i + 1] === '&') i++
      // O destino não é argumento do comando.
      while (src[i + 1] === ' ') i++
      const m = /^(?:"[^"$`]*"|'[^']*'|[^\s;|&<>()"'`]+)/.exec(src.slice(i + 1))
      if (!m) return null
      i += m[0].length
    } else if (c === '|') {
      if (src[i + 1] === '|') { i++; endPipeline() }
      else { if (src[i + 1] === '&') i++; endSegment(true) }
    } else if (c === '&') {
      if (src[i + 1] === '&') { i++; endPipeline() }
      else if (src[i + 1] === '>') endWord() // &> arquivo
      else return null // segundo plano: a ordem da saída deixa de ser confiável
    } else word = (word ?? '') + c
  }
  if (bad) return null
  endPipeline()
  return bad || !pipelines.length ? null : { pipelines, cwd }
}
