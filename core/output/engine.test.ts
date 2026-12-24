import { expect, test } from 'claude-code/testing'
import { ADAPTERS, createEngine, expand, group, optimizeOutput, PROTECTED, type Adapter } from './index'
import { FIXTURES } from './fixtures'

const fx = (id: string) => FIXTURES.find(f => f.id === id)!
const lines = (t: string) => t.split('\n')

for (const f of FIXTURES) {
  test(`fixture ${f.id} (${f.tool} ${f.version}): nada relevante se perde`, () => {
    const r = optimizeOutput(f.command, f.output)
    const text = r?.text ?? f.output
    for (const k of f.keep) expect(text.includes(k)).toBe(true)
    if (!r) return
    expect(r.text.length + r.saved).toBe(f.output.length)
    const original = new Set(lines(f.output)), kept = new Set(lines(text))
    if (!/▸/.test(text)) for (const l of kept) if (!l.startsWith('[autoswitch: ')) expect(original.has(l)).toBe(true)
    // Só saem linhas com palavra de diagnóstico se forem teste aprovado ou download, em que a palavra faz parte de um nome.
    if (!/▸/.test(text)) for (const l of original) {
      if (!kept.has(l) && PROTECTED.test(l)) expect(l).toMatch(/✓|^\(pass\)|\.\.\. ok$|^➤ YN0013/)
    }
  })
}

test('todo ecossistema registrado tem fixture reconhecida por ele', () => {
  for (const a of ADAPTERS) {
    const only = createEngine([a])
    expect(FIXTURES.some(f => only(f.command, f.output) !== null || (a.id === 'ci' && f.tool === 'gh run'))).toBe(true)
  }
  for (const tool of ['npm', 'npx', 'yarn-classic', 'yarn-berry', 'pnpm', 'pnpx', 'bun', 'bunx', 'corepack']) expect(FIXTURES.some(f => f.tool === tool)).toBe(true)
})

test('reduz de verdade onde há progresso e repetição', () => {
  const share = (id: string) => (optimizeOutput(fx(id).command, fx(id).output)?.saved ?? 0) / fx(id).output.length
  expect(share('yarn3-install')).toBeGreaterThan(0.6)
  expect(share('pnpm8-install')).toBeGreaterThan(0.4)
  expect(share('npm10-ws-test')).toBeGreaterThan(0.5)
  expect(share('dn-test')).toBeGreaterThan(0.3)
})

test('cada gerenciador do pedido tem um caso real que de fato encurta', () => {
  for (const tool of ['npm', 'npx', 'yarn-classic', 'yarn-berry', 'pnpm', 'pnpx', 'bun', 'bunx', 'corepack']) {
    expect(`${tool} ${FIXTURES.some(f => f.tool === tool && f.origin === 'captured' && optimizeOutput(f.command, f.output) !== null)}`).toBe(`${tool} true`)
  }
})

test('monorepo: o mesmo erro relativo em dois pacotes aparece duas vezes', () => {
  const err = 'src/index.ts(3,5): error TS2322: Type string is not assignable to type number.'
  const pkg = (p: string) => [`> @demo/${p}@1.0.0 build`, '> tsc -p .', '', err]
  const noise = Array.from({ length: 12 }, (_, i) => `Progress: resolved ${i}, reused 0, downloaded 0, added 0`)
  for (const cmd of ['npm run build -ws 2>&1 | tail -80', 'yarn workspaces run build || true', 'pnpm -r build | tail -80']) {
    const r = optimizeOutput(cmd, [...pkg('a'), ...noise, ...pkg('b')].join('\n'))!
    expect(r.text.split(err).length - 1).toBe(2)
  }
})

test('separadores impressos por um script não são progresso', () => {
  const yaml = Array.from({ length: 60 }, (_, i) => `---\nnome: ${i}\n++`).join('\n')
  expect(optimizeOutput('npm run gerar-yaml', yaml)).toBe(null)
  expect(optimizeOutput('npx vitest run', yaml)).toBe(null)
})

test('auditoria e árvore de dependências ficam intactas', () => {
  for (const id of ['npm10-audit', 'yarn1-audit', 'npm10-ls']) expect(optimizeOutput(fx(id).command, fx(id).output)).toBe(null)
})

test('falha escondida por exit 0 (| tail) mantém o diagnóstico', () => {
  const f = fx('pnpm12-r-test-fail')
  const r = optimizeOutput(`cd app && ${f.command} 2>&1 | tail -80`, f.output)!
  for (const k of f.keep) expect(r.text.includes(k)).toBe(true)
  expect(r.text).toMatch(/\[autoswitch: \d+ linhas omitidas: /)
})

test('teste pulado, pendente ou com falha não conta como aprovado', () => {
  const pad = Array.from({ length: 20 }, (_, i) => ` ✓ caso número ${i} (2 ms)`)
  const r = optimizeOutput('npx vitest run', [...pad, ' ✓ src/a.test.ts (3 tests | 1 skipped) 2ms', ' × quebrou', 'console.log do teste'].join('\n'))!
  expect(r.dropped['testes aprovados']).toBe(20)
  for (const k of ['1 skipped', '× quebrou', 'console.log do teste']) expect(r.text.includes(k)).toBe(true)
})

test('sem filtro seguro, a saída passa intacta', () => {
  const out = fx('yarn3-install').output
  const pass = (cmd: string, o = out) => expect(optimizeOutput(cmd, o)).toBe(null)
  pass('cat install.log')
  pass('ferramenta-desconhecida install')
  pass('yarn install; cat install.log') // conteúdo de arquivo no meio
  pass('for d in a b; do yarn install; done')
  pass('yarn install | awk 1')
  pass('yarn install | grep YN0013') // o agente pediu essas linhas
  pass('yarn install --json')
  pass('yarn install --verbose')
  pass('yarn install &')
  pass('echo "$(yarn install)"')
  pass('yarn install <<EOF\nx\nEOF')
  pass('bun dump.ts')
  pass('npx pacote-qualquer')
  pass('npm run test', JSON.stringify({ a: Array.from({ length: 50 }, () => 'PASS x.ts') }))
})

test('barra de progresso com \\r guarda o último quadro e os quadros com erro', () => {
  const bar = Array.from({ length: 40 }, (_, i) => `baixando ${i}%`)
  const r = optimizeOutput('pnpm install', `${[...bar, 'ERROR rede caiu', 'baixando 100%'].join('\r')}\nDone`)!
  expect(r.dropped).toEqual({ 'quadros de progresso': 40 })
  expect(r.text).toBe('ERROR rede caiu\nbaixando 100%\nDone\n[autoswitch: 40 linhas omitidas: 40 quadros de progresso]')
})

test('diagnóstico igual sem arquivo na linha (ESLint) não é tratado como repetido', () => {
  const block = (f: string) => `/work/${f}.js\n  1:7  error  'x' is assigned a value but never used  no-unused-vars\n`
  expect(optimizeOutput('npm run lint', Array.from({ length: 12 }, (_, i) => block(`f${i}`)).join('\n'))).toBe(null)
})

test('CRLF do Windows não atrapalha', () => {
  const f = fx('dn-test-en')
  const r = optimizeOutput('dotnet.exe test', f.output.replace(/\n/g, '\r\n'))!
  expect(r.dropped['restauração']).toBe(2)
  expect(r.text.includes('Passed!  - Failed:     0')).toBe(true)
})

const grep = Array.from({ length: 30 }, (_, i) => `src/modulo/arquivo-${i < 15 ? 1 : 2}.ts:${i + 1}:  const x${i} = "a:b:${i}"`)

test('agrupamento de grep é sem perda, inclusive com contexto e linhas soltas', () => {
  const cases = [
    grep.join('\n') + '\n',
    ['src/a-1-b.ts-9-antes', 'src/a-1-b.ts:10:achou', 'src/a-1-b.ts-11-depois', '--', 'src/a-1-b.ts:20:de novo', 'Binary file x.png matches', 'C:\\repo\\b.ts:3:x', 'C:\\repo\\b.ts:4:y'].join('\n'),
  ]
  for (const t of cases) {
    const g = group(t, 'path')!
    expect(g.length).toBeLessThan(t.length)
    expect(expand(g, 'path')).toBe(t)
  }
  // O que vem depois do grupo não herda o arquivo, nem quando parece um resultado.
  const mixed = [...grep, '12:linha solta que parece resultado', 'texto', ...grep].join('\n')
  const g = group(mixed, 'path')!
  expect(g).toMatch(/\n▸\n12:linha solta/)
  expect(expand(g, 'path')).toBe(mixed)
  // Texto que já usa o marcador tornaria a volta ambígua: melhor não agrupar.
  expect(group([...grep, '▸ outro', '5:x'].join('\n'), 'path')).toBe(null)
})

test('grep com filtro posterior ainda agrupa; busca com marcador próprio não', () => {
  const r = optimizeOutput('cd app && grep -rn const src | grep -v test | head -40', grep.join('\n'))!
  expect(Object.keys(r.dropped)).toEqual([])
  expect(expand(r.text.split('\n').slice(1).join('\n'), 'path')).toBe(grep.join('\n'))
  expect(optimizeOutput('grep -rn const src', `▸ x\n${grep.join('\n')}`)).toBe(null)
})

test('grep junto de leitura de arquivo: agrupa a busca e não toca no conteúdo', () => {
  const file = 'const a = 1  \n\n\n  // progresso\n12: rótulo'
  const r = optimizeOutput('grep -rn const src; sed -n 1,5p x.ts', `${grep.join('\n')}\n${file}`)!
  expect(r.text.endsWith(`▸\n${file}`)).toBe(true)
  expect(expand(r.text.split('\n').slice(1).join('\n'), 'path')).toBe(`${grep.join('\n')}\n${file}`)
  // Com conteúdo no meio, nenhuma regra de remoção vale, mesmo havendo um comando reconhecido.
  expect(optimizeOutput('yarn install; cat a.log; grep -n x y', fx('yarn3-install').output)).toBe(null)
})

test('log de CI agrupa por job e passo sem perda', () => {
  const t = Array.from({ length: 30 }, (_, i) => `build (ubuntu)\tRun npm test ${i < 20 ? 'a' : 'b'}\t2026-01-01T00:00:${10 + i}Z linha ${i}`).join('\n')
  const r = optimizeOutput('gh run view 1 --log-failed', t)!
  expect(expand(r.text.split('\n').slice(1).join('\n'), 'tab')).toBe(t)
})

test('ecossistema novo entra sem tocar no motor', () => {
  const zig: Adapter = { id: 'zig', ecosystem: 'Zig', commands: ['zig'], match: () => ({ tool: 'zig', op: 'build', rules: [{ id: 'etapa', re: /^step \d+ ok$/ }] }) }
  const out = [...Array.from({ length: 40 }, (_, i) => `step ${i} ok`), 'main.zig:1:1: error: x'].join('\n')
  const r = createEngine([...ADAPTERS, zig])('zig build', out)!
  expect(r.dropped).toEqual({ etapa: 40 })
  expect(r.text.includes('error: x')).toBe(true)
})

test('mesma entrada, mesma saída; e a saída reduzida não é reduzida de novo', () => {
  const f = fx('yarn3-install')
  const a = optimizeOutput(f.command, f.output)!
  expect(optimizeOutput(f.command, f.output)!.text).toBe(a.text)
  expect(optimizeOutput(f.command, a.text)).toBe(null)
})

test('um visto de sucesso não oculta aviso nem erro explícito e conteúdo binário passa intacto', () => {
  const ok = '✓ successful case\n'.repeat(40)
  const warning = '✓ warning: invalid config'
  expect(optimizeOutput('npm test', ok + warning)?.text.includes(warning)).toBe(true)
  expect(optimizeOutput('npm test', ok + '\0')).toBe(null)
})

test('listagem com espaços, erro e mudança de diretório é reversível', () => {
  const raw = [fx('files').output, 'find: ./privado: Permission denied', './outro/item com espaço', ''].join('\n')
  for (const command of ['find . -type f', 'rg --files', 'git ls-files', 'cd repo && find . -type f | head -100']) {
    const r = optimizeOutput(command, raw)!
    expect(expand(r.text.slice(r.text.indexOf('\n') + 1), 'directory')).toBe(raw)
    expect(r.text.includes('find: ./privado: Permission denied')).toBe(true)
  }
  for (const command of ['git ls-files -z', 'find . -exec echo {} +', 'find . | awk x', 'find .; cat x', 'rg --files --json']) {
    expect(optimizeOutput(command, raw)).toBe(null)
  }
})
