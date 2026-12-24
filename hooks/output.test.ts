import { expect, test } from 'claude-code/testing'

const NOISE = [...Array.from({ length: 30 }, (_, i) => `Progress: resolved ${i}, reused 0, downloaded 0, added 0`), ' WARN  deprecated x@1.0.0', 'Done in 3.2s'].join('\n')

function engine(on: any, over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) {
  const w = { runs: [] as string[], failState: false }
  const state = new Map<string, { value: unknown; version: number }>()
  const id = (e: any) => JSON.stringify([e.plugin, e.key])
  on('state.get', (_: any, e: any) => ({ value: state.get(id(e)) ?? { value: undefined, version: 0 } }))
  on('state.set', (_: any, e: any) => {
    if (w.failState) throw new Error('estado indisponível')
    const version = (state.get(id(e))?.version ?? 0) + 1
    state.set(id(e), { value: e.value, version })
    return { value: { isSet: true, version } }
  })
  on('tool.call', { tool: 'Bash' }, (_: any, e: any) => {
    w.runs.push(e.command)
    return { result: { stdout: NOISE, stderr: '', interrupted: false, ...over }, ...top }
  })
  return w
}
const bash = ($: any, command = 'pnpm install') => $.tool.call({ tool: 'Bash', command, tool_use_id: 'b1' })
const view = async ($: any) => (await $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action: 'output' })).result

test('auto: encurta o resultado, não o comando, e contabiliza', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const w = engine(on)
  const r = await bash($)
  expect(w.runs).toEqual(['pnpm install'])
  expect(r.result.stdout).toBe(' WARN  deprecated x@1.0.0\nDone in 3.2s\n[autoswitch: 30 linhas omitidas: 30 progresso]')
  expect(r.result.interrupted).toBe(false)
  expect(await view($)).toMatch(/reduzidas: 1[\s\S]*pnpm: /)
})

test('dry-run: mede e devolve o original', { options: { mode: 'dry-run' } }, async ($: any, on: any) => {
  engine(on)
  expect((await bash($)).result.stdout).toBe(NOISE)
  expect(await view($)).toMatch(/reduzidas: 0[\s\S]*em dry-run teria tirado/)
})

test('off e filterOutput desligado não mexem em nada', { options: { mode: 'auto', filterOutput: false } }, async ($: any, on: any) => {
  engine(on)
  expect((await bash($)).result.stdout).toBe(NOISE)
  expect(await view($)).toMatch(/desligada/)
})

test('modo off não mede nem reduz', { options: { mode: 'off' } }, async ($: any, on: any) => {
  engine(on)
  expect((await bash($)).result.stdout).toBe(NOISE)
  expect(await view($)).toMatch(/nenhuma saída examinada/)
})

test('falha na contabilidade não repete o comando nem perde o resultado', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const w = engine(on)
  w.failState = true
  const r = await bash($)
  expect(w.runs.length).toBe(1)
  expect(r.result.stdout.includes('Done in 3.2s')).toBe(true)
})

for (const [name, over] of Object.entries({
  'interrompido': { interrupted: true }, 'em segundo plano': { backgroundTaskId: 't1' }, 'gravado em arquivo': { persistedOutputPath: '/x' }, 'com stderr separado': { stderr: 'algo' },
})) {
  test(`resultado ${name} passa intacto`, { options: { mode: 'auto' } }, async ($: any, on: any) => {
    engine(on, over)
    expect((await bash($)).result.stdout).toBe(NOISE)
  })
}

test('erro (exit diferente de zero) passa intacto', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const w = engine(on, {}, { result: `Exit code 1\n${NOISE}`, isError: true, text: `Exit code 1\n${NOISE}` })
  const r = await bash($).catch((e: any) => ({ thrown: String(e) }))
  expect(JSON.stringify(r).includes('linhas omitidas')).toBe(false)
  expect(w.runs.length <= 1).toBe(true)
})

test('em pacote de monorepo, o rótulo vem do lockfile da raiz', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  engine(on, { stdout: Array.from({ length: 20 }, (_, i) => ` ✓ caso ${i} (1 ms)`).join('\n') })
  const dirs: Record<string, string[]> = { '/repo/packages/a': ['package.json', 'src'], '/repo/packages': ['a'], '/repo': ['package.json', 'pnpm-lock.yaml', '.git'] }
  on('session.cwd', () => ({ value: '/repo' }))
  on('fs.list', (_: any, e: any) => ({ value: dirs[e.path]!.map(name => ({ name, kind: 'file' })) }))
  on('fs.read', () => ({ value: '{}' }))
  await bash($, 'cd packages/a && vitest run')
  expect(await view($)).toMatch(/vitest \(pnpm\): /)
})

test('subagente também recebe a saída reduzida, sem US$ inventado', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  engine(on)
  const r = await $.tool.call({ tool: 'Bash', command: 'pnpm install', tool_use_id: 'b2', agentId: 'a1' })
  expect(r.result.stdout.includes('30 linhas omitidas')).toBe(true)
  expect(await view($)).toMatch(/US\$ 0\.0000/)
})

test('exitCode não zero sem isError também preserva a saída', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const w = engine(on, { exitCode: 2 })
  const out = await bash($)
  expect(out.result.stdout).toBe(NOISE)
  expect(out.result.exitCode).toBe(2)
  expect(w.runs.length).toBe(1)
})

test('lista de diretórios chega agrupada no retorno original de Bash', { options: { mode: 'auto' } }, async ($: any, on: any) => {
  const stdout = Array.from({ length: 45 }, (_, i) => 'packages/features/orders/view/item' + i + '.ts').join('\n')
  const w = engine(on, { stdout })
  const out = await bash($, 'git ls-files')
  expect(out.result.stdout).toMatch(/▸ packages\/features\/orders\/view\//)
  expect(out.result.stdout.includes('item44.ts')).toBe(true)
  expect(w.runs.length).toBe(1)
})
