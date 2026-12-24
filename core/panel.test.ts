import { expect, test } from 'claude-code/testing'
import {
  DEFAULT_CONFIG, DEFAULT_PRICES, TABS, addStep, emptyDay, initialState, needsBreakdown, normalizeState, pluginSavedUsd, savingsByStrategy, switchRecord,
  tabBar, tabRows, ticks, why, type LiveEvent, type PanelInput, type State, type Tab,
} from './index'
import { emptyOutput, outputRows } from './output'

const NOW = 1_800_000_000_000
const input = (over: Partial<PanelInput> = {}): PanelInput => ({
  s: initialState(), cfg: { ...DEFAULT_CONFIG }, events: [], view: { now: NOW, policy: 'off', prices: DEFAULT_PRICES, day: emptyDay() }, rows: 40, ...over,
})
const text = (tab: Tab, over: Partial<PanelInput> = {}) => tabRows(tab, input(over)).map(r => r.text).join('\n')
const has = (t: string, ...parts: string[]) => { for (const p of parts) if (!t.includes(p)) throw new Error(`falta "${p}" em:\n${t}`) }
const usage = (o = {}) => ({ input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, ...o })
const breakdown = {
  categories: [{ name: 'Messages', tokens: 60_000 }, { name: 'Memory files', tokens: 20_000 }, { name: 'Free space', tokens: 900_000 }],
  memoryFiles: [{ path: '/x', tokens: 20_000 }],
  isAutoCompactEnabled: true, autoCompactThreshold: 800_000,
  messageBreakdown: { attachmentTokens: 0, toolCallsByType: [{ name: 'Read', callTokens: 100, resultTokens: 9000 }, { name: 'Bash', callTokens: 5000, resultTokens: 30_000 }] },
} as any

test('sem dados, toda aba desenha e nenhuma mostra NaN ou undefined', () => {
  for (const tab of TABS) {
    const out = text(tab)
    expect(out.length > 0).toBe(true)
    expect(/NaN|undefined|null|Infinity/.test(out)).toBe(false)
  }
  has(text('overview'), 'contexto: indisponível', 'modelo indisponível', 'Ainda não avaliei nenhum pedido')
  has(text('tools'), 'lendo a composição')
})

test('abas cabem na largura: inteiras, curtas ou uma por vez', () => {
  const width = (b: any, chrome: number) => b.tabs.reduce((n: number, t: any) => n + t.label.length + chrome, 0)
  const seen = new Set<string>()
  for (let columns = 24; columns <= 120; columns++) {
    const bar = tabBar('cache', columns, 4)
    seen.add(bar.kind)
    if (bar.kind === 'pager') expect(bar.label.length <= columns).toBe(true)
    else expect(width(bar, 4) <= (bar.kind === 'full' ? columns : 2 * columns)).toBe(true)
  }
  expect([...seen]).toEqual(['pager', 'short', 'full'])
  const first = tabBar('overview', 24, 4)
  expect(first.kind === 'pager' && first.prev === 'settings' && first.next === 'routing').toBe(true)
})

test('a última troca mostra motivo e custo no cache, com o mesmo cálculo da medição', () => {
  let s = addStep(initialState(), { usage: usage({ cache_read_input_tokens: 100_000 }), used: 'opus', session: 'opus', baseline: 'opus', cacheWarm: true, routed: false, isFirst: true })
  const u = usage({ cache_creation_input_tokens: 100_000 })
  const cold = switchRecord(s, u, 'haiku', NOW, 'classified simple')!
  const after = addStep(s, { usage: u, used: 'haiku', session: 'opus', baseline: 'opus', cacheWarm: true, routed: true, isFirst: true })
  expect(cold.recacheUsd > 0).toBe(true)
  has(text('overview', { s: { ...after, lastSwitch: cold } }), 'opus → haiku', 'motivo: pedido simples', 'reescreveu 100 mil tokens')
  const warm = switchRecord(s, usage({ cache_read_input_tokens: 100_000 }), 'haiku', NOW, 'x')!
  expect(warm.recacheUsd).toBe(0)
  has(text('cache', { s: { ...after, lastSwitch: warm } }), 'reaproveitou 100 mil tokens')
  expect(switchRecord(s, u, 'opus', NOW, 'x')).toBe(null)
  expect(switchRecord(initialState(), u, 'opus', NOW, 'x')).toBe(null)
})

test('a economia por estratégia soma exatamente o efeito líquido', () => {
  const s: State = { ...initialState(), sessionUsd: 5, costUsd: 3, classifierUsd: 0.02, keep: { ...initialState().keep, usd: 0.3, avoidedUsd: 1 } }
  const sum = Object.values(savingsByStrategy(s)).reduce((a, b) => a + b, 0)
  expect(Math.abs(sum - pluginSavedUsd(s)) < 1e-9).toBe(true)
  has(text('finops', { s }), 'troca de modelo: US$ 2.000', 'pings de cache: US$ −0.300', 'a qualidade das respostas não é medida')
})

test('histórico é limitado pela altura e traduz os motivos', () => {
  const events: LiveEvent[] = Array.from({ length: 200 }, (_, i) => ({ at: NOW + i, type: 'MODEL_RETAINED', origin: 'decision', reason: 'context 200k warm: switch not worth it', tier: 'opus' }))
  const rows = tabRows('routing', input({ events, rows: 30 }))
  expect(rows.length < 40).toBe(true)
  has(rows.map(r => r.text).join('\n'), 'trocar reescreveria 200 mil tokens e não compensa', 'o classificador não informa')
  expect(tabRows('routing', input({ events, rows: 30, compact: true })).some(r => r.dim)).toBe(false)
  expect(why('classified hard + rework escalation: already on opus')).toBe('pedido difícil + retrabalho repetido, já no opus')
})

test('contexto e ferramentas usam a contagem do motor', () => {
  const s = { ...initialState(), window: 1_000_000, last: { tier: 'opus' as const, context: 80_000, routed: false }, trail: [40_000, 80_000] }
  has(text('context', { s, breakdown }), '8%', '+40 mil tokens', 'compacta sozinho em: 800 mil', '75% Messages', 'memória permanente: 20 mil', 'CLAUDE.md')
  const out = text('tools', { s, breakdown })
  expect(out.indexOf('Bash: 35 mil') > 0 && out.indexOf('Bash') < out.indexOf('Read')).toBe(true)
})

test('só a aba Cache com cache quente depende do relógio; só três leem a composição', () => {
  const s = { ...initialState(), caches: { opus: { model: 'o', tokens: 1000, at: NOW - 1000, ttl: '1h' as const, read: 0, write: 0 } } }
  expect(TABS.filter(t => ticks(t, s, NOW))).toEqual(['cache'])
  expect(ticks('cache', initialState(), NOW)).toBe(false)
  expect(TABS.filter(needsBreakdown)).toEqual(['overview', 'context', 'tools'])
})

test('estado de versão anterior ganha as contagens novas', () => {
  const { tally: _t, trail: _r, lastSwitch: _l, ...old } = initialState()
  const s = normalizeState(old as any)
  expect(s.tally.up).toBe(0)
  expect(s.trail).toEqual([])
})

test('recomendação igual ao modelo em uso não aparece como recomendação', () => {
  const s = { ...initialState(), sessionModel: 'claude-sonnet-5-6', recommended: 'sonnet' as const }
  expect(text('overview', { s }).includes('recomendado')).toBe(false)
  has(text('routing', { s }), 'recomendado: igual ao em uso')
  has(text('overview', { s: { ...s, recommended: 'haiku' } }), 'recomendado: haiku')
  expect(why('continuation: same task')).toBe('continua a mesma tarefa')
})

test('Tools mostra a redução de saída só quando ela foi lida', () => {
  const output = outputRows(emptyOutput(), true, 'dry-run')
  has(text('tools', { output }), 'SAÍDA DE COMANDOS · redução só medindo (dry-run)')
  expect(text('tools').includes('SAÍDA DE COMANDOS')).toBe(false)
  expect(text('overview', { output }).includes('SAÍDA DE COMANDOS')).toBe(false)
})

test('Overview em barras: compara com e sem o plugin e o texto é a soma dos trechos', () => {
  const s: State = { ...initialState(), sessionModel: 'claude-opus-5-6', route: 'haiku', turns: 4, turnsByTier: { haiku: 3, sonnet: 0, opus: 1 }, costUsd: 1, sessionUsd: 4, window: 1000, last: { tier: 'haiku', context: 500, routed: true, cache: 0.9 } }
  const rows = tabRows('overview', input({ s }))
  for (const r of rows) if (r.parts) expect(r.parts.map(p => p.text).join('')).toBe(r.text)
  has(rows.map(r => r.text).join('\n'), '● Haiku no lugar do Opus', 'US$ 3.00 a menos (75%)', '████░░░░░░░░░░░░ US$ 1.00 com o plugin', '████████████████ US$ 4.00 sem o plugin', '████████░░░░░░░░ 50% da janela', '3 Haiku')
  const loss = tabRows('overview', input({ s: { ...s, sessionUsd: 0.5 } }))
  has(loss.map(r => r.text).join('\n'), 'a mais (100%)', '████████░░░░░░░░ US$ 0.50 sem o plugin')
  expect(loss.some(r => r.parts?.some(p => p.tone === 'bad'))).toBe(true)
})
