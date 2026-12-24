import { expect, test } from 'claude-code/testing'
import {
  LEVELS, activeLevel, callKey, callRows, emptyWork, efficiencyRows, forgetCalls, guideNotice, guideText, guideTokens, isTracked, latchGuide, observeCall, stepsFrom, workRows,
  type Seen, type Work,
} from './index'

const seen = (over: Partial<Seen> = {}): Seen => ({ key: 'k', tool: 'Read', text: 'a', failed: false, denied: false, readOnly: true, ...over })
const run = (calls: Partial<Seen>[], from: Work = emptyWork()) => calls.reduce((s, c) => {
  const r = observeCall(s.work, seen(c))
  return { work: r.work, cycles: [...s.cycles, r.cycle] }
}, { work: from, cycles: [] as unknown[] })

test('a política é compacta, fixa por nível e preserva qualidade', () => {
  for (const level of LEVELS) {
    expect(guideText(level)).toBe(guideText(level))
    expect(guideTokens(level) <= 300).toBe(true)
    if (level !== 'off') for (const part of ['What the user asks for wins', 'Never drop failures']) expect(guideText(level).includes(part)).toBe(true)
  }
  expect(guideText('off')).toBe('')
  for (const part of ['compact', 'balanced', 'detailed']) expect(guideText('auto').includes(part)).toBe(true)
})

test('só o modo auto altera o que o modelo recebe', () => {
  expect(activeLevel('auto', 'compact')).toBe('compact')
  expect(activeLevel('dry-run', 'compact')).toBe('off')
  expect(activeLevel('off', 'compact')).toBe('off')
})

test('o nível da conversa não muda até compactar, e a mudança vira um aviso', () => {
  const g = latchGuide(null, 'auto')
  expect(latchGuide(g, 'compact')).toEqual(g)
  expect(latchGuide({ ...g, stale: true }, 'compact').section).toBe('compact')
  expect(guideNotice(null, 'compact')).toBe(null)
  expect(guideNotice(g, 'auto')).toBe(null)
  expect(guideNotice(g, 'compact')!.length < guideText('compact').length).toBe(true)
  // Conversa que começou sem a política recebe o texto inteiro.
  expect(guideNotice(latchGuide(null, 'off'), 'auto')).toBe(guideText('auto'))
  expect(guideNotice(g, 'off')!.includes('no longer apply')).toBe(true)
})

test('leitura igual sem mudança avisa na terceira, uma vez', () => {
  const r = run([{}, {}, {}, {}, {}])
  expect(r.cycles).toEqual([null, null, 'repeat', null, null])
  expect(r.work.repeats).toBe(4)
  expect(r.work.cycles).toBe(1)
})

test('resultado novo, edição no meio ou comando que altera não contam como repetição', () => {
  expect(run([{}, {}, { text: 'b' }, { text: 'b' }]).cycles).toEqual([null, null, null, null])
  const edit = { key: 'e', tool: 'Edit', readOnly: false }
  expect(run([{}, edit, {}, edit, {}]).work.repeats).toBe(0)
  expect(run([{ readOnly: false }, { readOnly: false }, { readOnly: false }]).work.repeats).toBe(0)
})

test('a mesma falha conta mesmo com edições no meio e com tempos diferentes', () => {
  const fail = (t: string) => ({ key: 't', tool: 'Bash', failed: true, readOnly: false, text: `1 fail in ${t}` })
  const edit = { key: 'e', tool: 'Edit', readOnly: false }
  const r = run([fail('1.2s'), edit, fail('1.4s'), edit, fail('900ms'), fail('1s')])
  expect(r.cycles.filter(Boolean)).toEqual(['failure'])
  expect(r.work.block).toEqual({ tool: 'Bash', kind: 'cycle' })
  // Outra falha é progresso.
  expect(run([fail('1s'), { ...fail('1s'), text: '2 fail' }, fail('1s')]).cycles).toEqual([null, null, null])
  expect(run([{ key: 't', tool: 'Bash', text: 'ok' }], r.work).work.block).toBe(null)
})

test('chamada negada aparece como bloqueio e não como ciclo', () => {
  const r = run([{ denied: true }, { denied: true }, { denied: true }])
  expect(r.cycles).toEqual([null, null, null])
  expect(r.work.block!.kind).toBe('denied')
})

test('a chave ignora ordem dos argumentos e envelope, e separa agentes', () => {
  const a = callKey({ tool: 'Grep', pattern: 'x', o: { p: 1, q: 2 }, tool_use_id: '1', description: 'a' })
  expect(a).toBe(callKey({ o: { q: 2, p: 1 }, pattern: 'x', tool: 'Grep', tool_use_id: '2', description: 'b' }))
  expect(a === callKey({ tool: 'Grep', pattern: 'x', o: { p: 1, q: 2 }, agentId: 'z' })).toBe(false)
  expect(a === callKey({ tool: 'Grep', pattern: 'y', o: { p: 1, q: 2 } })).toBe(false)
})

test('o registro tem teto, some na compactação e não guarda conteúdo', () => {
  const many = run(Array.from({ length: 500 }, (_, i) => ({ key: `k${i}`, tool: `t${i}`, text: 'segredo' }))).work
  expect(Object.keys(many.calls).length).toBe(200)
  expect(Object.keys(many.byTool).length).toBe(40)
  expect(JSON.stringify(many).includes('segredo')).toBe(false)
  expect(Object.keys(forgetCalls(many).calls).length).toBe(0)
  expect(isTracked('TodoWrite') || isTracked('mcp__ccd_turn__update_plan')).toBe(false)
})

test('etapas vêm de TodoWrite, Task* e da lista do Desktop', () => {
  const todo = stepsFrom([], { tool: 'TodoWrite', todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] }, {})!
  expect(todo.map(s => s.status)).toEqual(['completed', 'in_progress'])
  let t = stepsFrom([], { tool: 'TaskCreate', subject: 'um' }, { task: { id: '7' } })!
  t = stepsFrom(t, { tool: 'TaskUpdate', taskId: '7', status: 'in_progress' }, { success: true })!
  expect(t).toEqual([{ id: '7', text: 'um', status: 'in_progress' }])
  expect(stepsFrom(t, { tool: 'TaskUpdate', taskId: '7', status: 'deleted' }, { success: true })).toEqual([])
  const plan = { tool: 'mcp__ccd_turn__update_plan' }
  let p = stepsFrom([], { ...plan, items: [{ content: 'a', status: 'in_progress' }, { content: 'b', status: 'pending' }, { content: 'c', status: 'pending' }] }, {})!
  p = stepsFrom(p, { ...plan, advance: true }, {})!
  expect(p.map(s => s.status)).toEqual(['completed', 'in_progress', 'pending'])
  p = stepsFrom(p, { ...plan, done: [2], start: 3 }, {})!
  expect(p.map(s => s.status)).toEqual(['completed', 'completed', 'in_progress'])
  expect(stepsFrom(p, { tool: 'mcp__ccd_turn__wrap_up' }, {})!.every(s => s.status === 'completed')).toBe(true)
  expect(stepsFrom(p, { tool: 'Read' }, {})).toBe(null)
  expect(stepsFrom([], { tool: 'TodoWrite', todos: 'x' }, {})).toEqual([])
})

test('painel: andamento, bloqueio e custo, sem inventar progresso nem economia', () => {
  const text = (rows: { text: string }[]) => rows.map(r => r.text).join('\n')
  expect(text(workRows(emptyWork())).includes('progresso: indisponível')).toBe(true)
  const w: Work = { ...emptyWork(), total: 3, byTool: { Bash: 3 }, block: { tool: 'Bash', kind: 'denied' },
    steps: [{ id: '1', text: 'um', status: 'completed' }, { id: '2', text: 'dois', status: 'in_progress' }, { id: '3', text: 'três', status: 'pending' }] }
  for (const part of ['1 de 3', 'etapa atual: dois', 'próxima ação: três', 'Bash, chamada negada']) expect(text(workRows(w)).includes(part)).toBe(true)
  expect(text(callRows(w)).includes('Bash: 3')).toBe(true)
  const e = text(efficiencyRows('compact', 'dry-run', null, w))
  expect(e.includes('só vale no modo auto') && e.includes('medida só no Sonnet')).toBe(true)
})
