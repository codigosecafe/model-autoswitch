import { expect, test } from 'claude-code/testing'
import { decideRead, isFullRead, readSig, remember, type ReadRecord } from './reads'

const rec = (id: string, sig = '10:1'): ReadRecord => ({ id, sig, lines: 3 })

test('só leitura completa é deduplicável', () => {
  expect(isFullRead({})).toBe(true)
  expect(isFullRead({ offset: 1 })).toBe(false)
  expect(isFullRead({ limit: 5 })).toBe(false)
  expect(isFullRead({ pages: '1-2' })).toBe(false)
})

test('stub só com arquivo igual e leitura ainda no contexto', () => {
  const sig = readSig({ size: 10, mtimeMs: 1_000.7 })
  expect(sig).toBe('10:1000.7')
  expect(decideRead(rec('a', sig), sig, true)).toBe('stub')
  expect(decideRead(rec('a', sig), sig, false)).toBe('read') // compactada: não há o que apontar
  expect(decideRead(rec('a', '10:2'), sig, true)).toBe('read') // mudou
  expect(decideRead(undefined, sig, true)).toBe('read')
})

test('remember mantém a leitura mais recente e um teto', () => {
  let m = remember({}, '/a', rec('1'))
  m = remember(m, '/a', rec('2'))
  expect(m['/a']?.id).toBe('2')
  let big = {}
  for (let i = 0; i < 5; i++) big = remember(big, `/f${i}`, rec(String(i)), 3)
  expect(Object.keys(big)).toEqual(['/f2', '/f3', '/f4'])
})
