import { expect, test } from 'claude-code/testing'

// Motor simulado: lê o arquivo, guarda o que o contexto contém e responde stat e mensagens.
function engine(on: any) {
  const w = {
    reads: 0, content: 'linha 1'.repeat(50) + '\nlinha 2',
    file: { size: 1000, mtimeMs: 1_000 },
    rows: [] as { role: string; content: unknown[] }[],
  }
  on('fs.stat', () => ({ value: { kind: 'file', size: w.file.size, mtimeMs: w.file.mtimeMs } }))
  on('session.messages', () => ({ value: w.rows }))
  on('tool.call', { tool: 'Read' }, (_: any, e: any) => {
    w.reads++
    return { result: { type: 'text', file: { filePath: e.file_path, content: w.content, numLines: 2, startLine: 1, totalLines: 2 } } }
  })
  // O contexto passa a ter a leitura com esse id.
  const keep = (id: string) => w.rows.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: w.content }] })
  return { w, keep }
}

const read = ($: any, file_path: string, tool_use_id: string, extra: Record<string, unknown> = {}) =>
  $.tool.call({ tool: 'Read', file_path, tool_use_id, ...extra })

test('releitura de arquivo sem mudança vira referência enquanto a leitura está no contexto', { options: { mode: 'auto', dedupeReads: true } }, async ($: any, on: any) => {
  const { w, keep } = engine(on)
  const first = await read($, '/x/a.ts', 'u1')
  keep('u1')
  expect(w.reads).toBe(1)
  expect(first.result.file.content).toBe(w.content)
  const second = await read($, '/x/a.ts', 'u2')
  expect(w.reads).toBe(2)
  expect(second.result.file.content.includes('não mudou')).toBe(true)
  expect(second.result.file.totalLines).toBe(2)
})

test('depois de compactada, a leitura não serve de referência', { options: { mode: 'auto', dedupeReads: true } }, async ($: any, on: any) => {
  const { w, keep } = engine(on)
  await read($, '/x/a.ts', 'u1')
  keep('u1')
  w.rows.length = 0 // compactação: o resultado saiu do contexto
  await read($, '/x/a.ts', 'u2')
  expect(w.reads).toBe(2)
})

test('arquivo alterado é lido de novo', { options: { mode: 'auto', dedupeReads: true } }, async ($: any, on: any) => {
  const { w, keep } = engine(on)
  await read($, '/x/a.ts', 'u1')
  keep('u1')
  w.file = { size: 120, mtimeMs: 2_000 }
  await read($, '/x/a.ts', 'u2')
  expect(w.reads).toBe(2)
})

test('leitura parcial nunca é deduplicada', { options: { mode: 'auto', dedupeReads: true } }, async ($: any, on: any) => {
  const { w, keep } = engine(on)
  await read($, '/x/a.ts', 'u1', { offset: 10, limit: 5 })
  keep('u1')
  await read($, '/x/a.ts', 'u2', { offset: 10, limit: 5 })
  expect(w.reads).toBe(2)
})

test('desligada por padrão: nada muda', async ($: any, on: any) => {
  const { w, keep } = engine(on)
  await read($, '/x/a.ts', 'u1')
  keep('u1')
  await read($, '/x/a.ts', 'u2')
  expect(w.reads).toBe(2)
})

for (const mode of ['dry-run', 'off']) test('Read permanece integral em ' + mode, { options: { mode, dedupeReads: true } }, async ($: any, on: any) => {
  const { w, keep } = engine(on)
  await read($, '/x/a.ts', 'u1')
  keep('u1')
  await read($, '/x/a.ts', 'u2')
  expect(w.reads).toBe(2)
})

test('mesmo tamanho e mtime com conteúdo diferente não permite referência', { options: { mode: 'auto', dedupeReads: true } }, async ($: any, on: any) => {
  const { w, keep } = engine(on)
  await read($, '/x/a.ts', 'u1')
  keep('u1')
  w.content = w.content.replace('1', '3')
  expect((await read($, '/x/a.ts', 'u2')).result.file.content).toBe(w.content)
})
