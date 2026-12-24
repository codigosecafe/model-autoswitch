// Releituras: um Read completo de arquivo que não mudou e ainda está na conversa vira uma referência curta.
// Puro: não sabe de Claude Code. O hook decide se a leitura anterior ainda está no contexto e o passa aqui.

export type ReadRecord = {
  /** tool_use_id da leitura que trouxe o conteúdo */
  id: string
  /** tamanho e mtime no momento dessa leitura */
  sig: string
  /** linhas do arquivo, para a referência manter a forma do resultado */
  lines: number
}

export type ReadMap = Record<string, ReadRecord>

/** Um Read sem offset, limit ou pages traz o arquivo inteiro; só esse é deduplicado. */
export const isFullRead = (a: { offset?: unknown; limit?: unknown; pages?: unknown }): boolean =>
  a.offset === undefined && a.limit === undefined && a.pages === undefined

export const readSig = (s: { size: number; mtimeMs: number }): string => `${s.size}:${Math.trunc(s.mtimeMs)}`

/** `stub` só quando o arquivo está igual ao que foi lido e essa leitura ainda está na conversa. */
export function decideRead(prev: ReadRecord | undefined, sig: string, inContext: boolean): 'stub' | 'read' {
  return prev !== undefined && prev.sig === sig && inContext ? 'stub' : 'read'
}

export const stubText = (path: string): string =>
  `O arquivo ${path} não mudou desde a leitura anterior, e o conteúdo completo já está nesta conversa. Use essa leitura.`

/** Guarda a leitura mais recente de cada arquivo; descarta as mais antigas além de `cap`. */
export function remember(reads: ReadMap, path: string, rec: ReadRecord, cap = 200): ReadMap {
  const next = { ...reads }
  delete next[path]
  next[path] = rec
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - cap))) delete next[k]
  return next
}
