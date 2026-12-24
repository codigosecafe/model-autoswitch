import { expect, test } from 'claude-code/testing'

import { isContinuation, matchRules } from '../core'
import { CASES, HOLDOUT, score, type Local } from './cases'

const local = (p: string): Local => (isContinuation(p) ? 'keep' : (matchRules(p, [])?.tier ?? 'ask'))

test('routing regression set: every case', async () => {
  expect(score(local).misses).toEqual([])
})

test('holdout: no severe error and no worse than the recorded 21/26', async () => {
  const r = score(local, HOLDOUT)
  expect(r.severe).toBe(0)
  expect(r.hits >= 21).toBe(true)
})
