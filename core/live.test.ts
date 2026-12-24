import { expect, test } from 'claude-code/testing'
import { EVENT_CAP, appendEvent, cacheShare, decisionEvents, savePercent, statusLine, type LiveEvent } from './index'

const ev = (i: number): LiveEvent => ({ at: i, type: 'MODEL_RETAINED', origin: 'decision', reason: `r${i}` })

test('o log de eventos tem teto e guarda os mais recentes', () => {
  let list: LiveEvent[] = []
  for (let i = 0; i < EVENT_CAP + 5; i++) list = appendEvent(list, ev(i))
  expect(list.length).toBe(EVENT_CAP)
  expect(list[0]?.at).toBe(5)
  expect(list.at(-1)?.at).toBe(EVENT_CAP + 4)
})

test('uma troca recomendada e uma trocada geram eventos diferentes', () => {
  const rec = decisionEvents({ target: 'haiku', shouldSwitch: false, wouldSwitch: true, reason: 'simple', source: 'rule', estSavingUsd: 0 }, 'opus', 1)
  expect(rec.map(e => e.type)).toEqual(['MODEL_RECOMMENDED'])
  const sw = decisionEvents({ target: 'haiku', shouldSwitch: true, wouldSwitch: true, reason: 'simple', source: 'rule', estSavingUsd: 0 }, 'opus', 2)
  expect(sw.map(e => e.type)).toEqual(['MODEL_SWITCH_REQUESTED'])
  expect(sw[0]?.from).toBe('opus')
})

test('a guarda de cache aparece como CACHE_PROTECTED, junto com a retenção', () => {
  const kept = decisionEvents({ target: 'opus', shouldSwitch: false, wouldSwitch: false, reason: 'context 150k warm: switch not worth it', source: 'rule', estSavingUsd: 0 }, 'opus', 3)
  expect(kept.map(e => e.type)).toEqual(['MODEL_RETAINED', 'CACHE_PROTECTED'])
})

test('a linha de status segue o formato e mostra n/d sem medida', () => {
  const full = statusLine({ mode: 'auto', sessionTier: 'opus', route: 'haiku', recommended: null, contextPct: 24, cachePct: 0.92, savePct: 68, ansi: false })
  expect(full).toBe('⚡ AUTO | Opus → Haiku | CTX 24% | CACHE 92% | SAVE ~68%')
  const empty = statusLine({ mode: 'dry-run', sessionTier: null, route: null, recommended: null, contextPct: null, cachePct: null, savePct: null, ansi: false })
  expect(empty).toBe('⚡ DRY-RUN | n/d | CTX n/d | CACHE n/d | SAVE n/d')
})

test('economia negativa aparece com sinal e recomendação quando difere', () => {
  const line = statusLine({ mode: 'dry-run', sessionTier: 'sonnet', route: null, recommended: 'haiku', contextPct: null, cachePct: null, savePct: -5.4, ansi: false })
  expect(line.includes('Sonnet (rec Haiku)')).toBe(true)
  expect(line.includes('SAVE −5%')).toBe(true)
})

test('com ANSI, a linha tem cor e o texto puro não muda', () => {
  const colored = statusLine({ mode: 'auto', sessionTier: 'opus', route: null, recommended: null, contextPct: 10, cachePct: 0.5, savePct: 1, ansi: true })
  expect(colored.includes('\x1b[')).toBe(true)
  expect(colored.replace(/\x1b\[[0-9;]*m/g, '')).toBe('⚡ AUTO | Opus | CTX 10% | CACHE 50% | SAVE ~1%')
})

test('participação do cache e economia só com base medida', () => {
  expect(cacheShare({ input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })).toBe(null)
  expect(cacheShare({ input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 0 })).toBe(0.9)
  expect(savePercent(1, 0)).toBe(null)
  expect(savePercent(1, 4)).toBe(25)
})
