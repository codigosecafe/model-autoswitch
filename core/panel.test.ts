import { expect, test } from 'claude-code/testing'
import { initialState, panelModel, panelRows, type LiveEvent } from './index'

const text = (rows: { text: string }[]) => rows.map(r => r.text).join('\n')

test('painel sem dados mostra indisponível, nunca zero inventado', () => {
  const rows = panelRows(panelModel(initialState(), 'dry-run', 'opus', []))
  const out = text(rows)
  expect(out.includes('AUTOSWITCH · DRY-RUN')).toBe(true)
  expect(out.includes('última requisição: indisponível')).toBe(true)
  expect(out.includes('NaN')).toBe(false)
})

test('painel reflete a troca confirmada e o efeito medido', () => {
  const s = { ...initialState(), route: 'haiku' as const, switches: 2, turns: 5, turnsByTier: { haiku: 3, sonnet: 1, opus: 1 }, costUsd: 0.5, sessionUsd: 1.25, classifierUsd: 0.01, last: { tier: 'haiku' as const, context: 42_000, routed: true } }
  const ev: LiveEvent = { at: 0, type: 'MODEL_SWITCH_CONFIRMED', origin: 'request', reason: 'ok', tier: 'haiku' }
  const out = text(panelRows(panelModel(s, 'auto', 'opus', [ev])))
  expect(out.includes('modelo ativo: haiku')).toBe(true)
  expect(out.includes('trocas: 2 · turnos: 5')).toBe(true)
  expect(out.includes('última requisição: 42 mil tokens')).toBe(true)
  expect(out.includes('ATIVIDADE')).toBe(true)
  expect(out.includes('troca confirmada haiku')).toBe(true)
})

test('valor negativo aparece com sinal e o log é limitado', () => {
  const evs: LiveEvent[] = Array.from({ length: 12 }, (_, i) => ({ at: 0, type: 'MODEL_RETAINED' as const, origin: 'decision' as const, reason: `r${i}` }))
  const rows = panelRows(panelModel({ ...initialState(), sessionUsd: 0, costUsd: 1 }, 'auto', 'opus', evs))
  const out = text(rows)
  expect(out.includes('efeito do plugin: US$ −1.00')).toBe(true)
  expect(rows.filter(r => r.text.includes('manteve')).length).toBe(8)
})
