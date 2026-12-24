import { expect, test } from 'claude-code/testing'
import { configText, contextText, historyText, initialState, reportMarkdown, statsText, type LiveEvent, type Config } from './index'

const cfg = { mode: 'dry-run', defaultTier: 'sonnet', minTier: 'haiku', maxTier: 'opus', contextLimit: 150000, baselineTier: 'opus', cooldown: 2, manualSilence: 3, expectedTurns: 5, haikuMaxContext: 100000, useClassifier: true, extraRules: [] } as Config
const ev = (type: LiveEvent['type'], at = 0, extra: Partial<LiveEvent> = {}): LiveEvent => ({ at, type, origin: 'decision', reason: 'motivo', ...extra })

test('stats conta eventos e mostra n/d quando não há turnos', () => {
  const out = statsText(initialState(), cfg, [ev('MODEL_RECOMMENDED'), ev('CACHE_PROTECTED'), ev('CACHE_PROTECTED')])
  expect(out.includes('recomendadas e não feitas: 1')).toBe(true)
  expect(out.includes('proteção de cache: 2')).toBe(true)
  expect(out.includes('trocas solicitadas: 0 (n/d dos turnos)')).toBe(true)
})

test('history sem eventos avisa, e com eventos mostra os mais recentes', () => {
  expect(historyText([])).toBe('nenhum evento nesta sessão ainda.')
  const list = Array.from({ length: 25 }, (_, i) => ev('MODEL_RETAINED', i, { reason: `r${i}` }))
  const out = historyText(list, 3)
  expect(out.startsWith('últimos 3 de 25 eventos')).toBe(true)
  expect(out.includes('r24')).toBe(true)
  expect(out.includes('r21')).toBe(false)
})

test('context mostra n/d antes de qualquer requisição medida', () => {
  const out = contextText(initialState(), cfg)
  expect(out.includes('última requisição: n/d')).toBe(true)
  expect(out.includes('cache lido na última requisição: n/d')).toBe(true)
})

test('context calcula a fração da janela quando há medida', () => {
  const s = { ...initialState(), window: 200000, last: { tier: 'opus' as const, context: 50000, routed: false, cache: 0.5 } }
  const out = contextText(s, cfg)
  expect(out.includes('25% da janela')).toBe(true)
  expect(out.includes('cache lido na última requisição: 50%')).toBe(true)
})

test('config mostra o que está ligado e desligado', () => {
  const out = configText({ ...cfg, dedupeReads: false, statusLine: undefined } as Config)
  expect(out.includes('releituras deduplicadas: desligado')).toBe(true)
  expect(out.includes('linha de status: ligada')).toBe(true)
})

test('report é Markdown com as quatro seções e não grava nada', () => {
  const out = reportMarkdown(initialState(), cfg, [], Date.UTC(2026, 11, 23))
  expect(out.startsWith('# Relatório Autoswitch · 2026-12-23')).toBe(true)
  for (const h of ['## Resumo', '## Contexto', '## Configuração', '## Últimos eventos']) expect(out.includes(h)).toBe(true)
})
