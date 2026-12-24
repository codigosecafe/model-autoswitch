import { expect, test } from 'claude-code/testing'
import { initialState, panelModel, panelRows } from './index'

const text = (rows: { text: string }[]) => rows.map(r => r.text).join('\n')

test('painel sem dados mostra indisponível, nunca zero inventado', () => {
  const rows = panelRows(panelModel(initialState(), 'dry-run', 'opus', []))
  const out = text(rows)
  expect(out.includes('AUTOSWITCH · DRY-RUN')).toBe(true)
  expect(out.includes('contexto da última requisição: indisponível')).toBe(true)
  expect(out.includes('NaN')).toBe(false)
})

test('painel reflete a troca confirmada e o efeito medido', () => {
  const s = { ...initialState(), route: 'haiku' as const, switches: 2, turns: 5, turnsByTier: { haiku: 3, sonnet: 1, opus: 1 }, costUsd: 0.5, sessionUsd: 1.25, classifierUsd: 0.01, last: { tier: 'haiku' as const, context: 42_000, routed: true } }
  const out = text(panelRows(panelModel(s, 'auto', 'opus', ['trocou opus → haiku: classified simple'])))
  expect(out.includes('modelo ativo: haiku')).toBe(true)
  expect(out.includes('trocas: 2 · turnos: 5')).toBe(true)
  expect(out.includes('contexto da última requisição: 42 mil tokens')).toBe(true)
  expect(out.includes('ÚLTIMAS DECISÕES')).toBe(true)
  expect(out.includes('trocou opus → haiku')).toBe(true)
})

test('valor negativo aparece com sinal e o log é limitado', () => {
  const log = Array.from({ length: 12 }, (_, i) => `decisão ${i}`)
  const rows = panelRows(panelModel({ ...initialState(), sessionUsd: 0, costUsd: 1 }, 'auto', 'opus', log))
  const out = text(rows)
  expect(out.includes('efeito do plugin: US$ −1.00')).toBe(true)
  expect(out.includes('decisão 7')).toBe(true)
  expect(out.includes('decisão 8')).toBe(false)
})
