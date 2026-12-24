// Execução local sem histórico pessoal, rede ou chamadas pagas. Node >=22.18.
import './load.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const core = await import('../core/index.ts')
const output = await import('../core/output/index.ts')
const { FIXTURES } = await import('../core/output/fixtures.ts')
const { HOLDOUT, score } = await import('./cases.ts')
const old = '084ad0b0560d41da9f343d303e119fb5a808538a'
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' })
async function baseline() {
  const dir = mkdtempSync(join(tmpdir(), 'mas-baseline-'))
  try {
    for (const path of git('ls-tree', '-r', '--name-only', old, 'core').trim().split('\n')) {
      if (!path.endsWith('.ts') || /test|fixtures/.test(path)) continue
      const file = join(dir, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, git('show', old + ':' + path))
    }
    const load = name => import(pathToFileURL(join(dir, 'core', name)).href)
    return { policy: await load('index.ts'), filter: (await load('output/index.ts')).optimizeOutput }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const before = await baseline()
const fixed = output.createEngine(output.ADAPTERS.filter(a => a.id !== 'files'))
const fixture = id => FIXTURES.find(f => f.id === id)
const tools = [fixture('pnpm8-install'), fixture('npm10-ws-test'), fixture('files')]
const scale = core.TIERS
// O piso é um rótulo editorial. Não é uma nota de qualidade nem previsão de sucesso.
// Sessões intercaladas, minutos desde o início, contexto inicial, mínimo, passos, incidente.
const cases = [
  ['a', 0, 2000, 'git status', 'haiku', 1],
  ['b', 0, 45000, 'implement pagination', 'sonnet', 6],
  ['a', 1, 0, 'continue', 'opus', 2],
  ['b', 2, 0, 'refactor database transactions', 'opus', 7],
  ['a', 3, 0, 'git log', 'haiku', 1],
  ['b', 4, 0, 'debug the root cause of this race condition', 'opus', 8],
  ['a', 5, 0, 'review this PR', 'opus', 3],
  ['b', 6, 0, 'design the architecture', 'opus', 4],
  ['a', 7, 0, 'escreva o README', 'sonnet', 3],
  ['c', 8, 280000, 'ajuste o monorepo', 'sonnet', 9, 'tools'],
  ['c', 12, 0, 'liste os pacotes', 'haiku', 2, 'tools'],
  ['c', 88, 0, 'continue', 'sonnet', 3],
  ['c', 90, 0, 'investigue o deadlock', 'opus', 4],
  ['d', 91, 5000, 'revise isso', 'sonnet', 2, 'timeout'],
  ['e', 92, 5000, 'git diff', 'haiku', 1, 'unavailable'],
  ['d', 94, 0, 'não funcionou', 'sonnet', 3],
  ['d', 95, 0, 'ainda falha', 'opus', 5],
  ['f', 96, 390000, 'continue', 'opus', 1],
  ['f', 97, 0, 'force cheap', 'sonnet', 1, 'strong'],
  ['g', 98, 0, 'git status', 'haiku', 1],
  ['g', 99, 0, 'pode continuar', 'opus', 2],
  ['g', 100, 0, 'git log', 'haiku', 1],
  ['g', 101, 0, 'refatore o serviço', 'opus', 3],
]
const arms = {
  A: { fixed: null }, B: { fixed: 'haiku' }, C: { fixed: 'sonnet' }, D: { fixed: 'opus' },
  E: before, F: { policy: core, filter: fixed }, G: { policy: core, filter: output.optimizeOutput },
}
for (const name of ['output','cooldown','cache','resume','rules','classifier']) arms[name] = { ...arms.G, variant: name }

function simulate({ fixed, policy: p, filter, variant }, samples) {
  const sessions = new Map()
  let usd = 0, aux = 0, calls = 0, ok = 0, up = 0, other = 0, repeats = 0, fallbacks = 0, reused = 0
  let input = 0, output = 0, read = 0, write = 0
  for (const [id, min, seed, prompt, floor, steps, event] of cases) {
    const session = ['b', 'e'].includes(id) ? 'sonnet' : 'opus'
    const start = performance.now()
    if (!sessions.has(id)) sessions.set(id, { ctx: seed, tier: fixed ?? session, cache: {}, state: p?.initialState() })
    const s = sessions.get(id)
    const warm = t => min - s.cache[t]?.at < 60 ? s.cache[t].tokens : 0
    const prev = s.tier
    if (p) {
      const cfg = { ...p.DEFAULT_CONFIG, mode: 'auto', cooldown: variant === 'cooldown' ? 0 : 4 }
      if (event === 'strong') { cfg.expectedTurns = 1; cfg.extraRules = [{ pattern: 'force cheap', tier: 'sonnet', strong: true }] }
      const text = variant === 'rules' ? 'unclassified' : prompt
      const classify = p.needsClassifier(text, cfg) && !s.state.silenceLeft
      // Rótulo fixo sintético e custo aproximado por chamada. A variante liga a opção paga.
      if (classify) { calls++; aux += 0.00005 }
      const d = p.decide({ prompt: text, currentTier: prev, sessionTier: session, contextTokens: s.ctx,
        cacheWarm: variant !== 'cache' && warm(prev) > 0, cacheTtl: '1h',
        warm: Object.fromEntries(scale.map(t => [t, variant === 'cache' ? 0 : warm(t)])),
        classified: classify && event !== 'timeout' ? 'standard' : undefined,
        classifierFailed: classify && event === 'timeout' }, cfg, s.state)
      s.state = p.afterPrompt(s.state, prompt, d, d.shouldSwitch)
      if (variant === 'resume' && d.shouldSwitch && d.target === 'haiku') s.state.resume = 'haiku'
      if (d.shouldSwitch) s.tier = d.target
      if (event === 'unavailable' && s.tier !== session) { fallbacks++; s.tier = session; s.state = p.onManualSwitch(s.state, cfg) }
    }
    if (s.tier !== prev) {
      if (scale.indexOf(prev) < scale.indexOf(floor)) up++
      else other++
      if (warm(s.tier) > 0) reused++
    }
    if (scale.indexOf(s.tier) >= scale.indexOf(floor)) ok++
    if (core.isRework(prompt)) repeats++
    for (let i = 0; i < steps; i++) {
      const f = event === 'tools' && i ? tools[(i - 1) % tools.length] : null
      const chars = f ? ((variant === 'output' ? null : filter?.(f.command, f.output)?.text) ?? f.output).length : 0
      // Hipótese de 100 tokens de schema por sessão, incluindo releituras.
      if (p && !s.started) { s.ctx += 100; s.started = true }
      const n = 200 + Math.ceil(chars / 4), out = steps === 1 ? 100 : 800
      const r = Math.min(s.ctx, warm(s.tier)), w = s.ctx - r
      usd += core.usageCost({ input_tokens: n, output_tokens: out, cache_read_input_tokens: r, cache_creation_input_tokens: w, ephemeral_1h_input_tokens: w }, s.tier)
      input += n; output += out; read += r; write += w
      s.cache[s.tier] = { at: min, tokens: s.ctx }
      s.ctx += n + out
    }
    samples?.push(1000 * (performance.now() - start))
  }
  return { usd: +(usd + aux).toFixed(6), input, output, read, write, ok, up, other, reused, repeats, calls, aux: +aux.toFixed(6), fallbacks }
}
arms.classifier.policy = { ...core, DEFAULT_CONFIG: { ...core.DEFAULT_CONFIG, useClassifier: true } }
const rows = {}
for (const [name, arm] of Object.entries(arms)) {
  for (let i = 0; i < 10; i++) simulate(arm)
  const times = [], cpu = process.cpuUsage(), heap = process.memoryUsage().heapUsed
  let r
  for (let i = 0; i < 100; i++) r = simulate(arm, times)
  const spent = process.cpuUsage(cpu)
  times.sort((a, b) => a - b)
  const percentile = n => +times[Math.floor(times.length * n)].toFixed(2)
  rows[name] = { ...r, p50: percentile(.5), p95: percentile(.95), cpuMs: +((spent.user + spent.system) / 1e5).toFixed(2), heapDeltaKB: Math.round((process.memoryUsage().heapUsed - heap) / 1024) }
}
console.log('Simulação, ' + cases.length + ' prompts. ok = piso atingido, latência local em µs, CPU por rodada, heap bruto sujeito a GC.')
console.table(rows)
console.log('Holdout local', score(t => core.isContinuation(t) ? 'keep' : core.matchRules(t, [])?.tier ?? 'ask', HOLDOUT).hits, '/', HOLDOUT.length)

if (process.argv.includes('--check')) {
  const { G, E, F } = rows
  assert.equal(G.ok, cases.length, 'piso de roteamento')
  assert.equal(G.calls, 0, 'chamada auxiliar sem autorização')
  assert(G.input <= 16048 && G.output <= 53500 && G.write <= 1438932, 'regressão de volume ou cache')
  assert(G.up + G.other <= 9 && G.fallbacks === 1, 'trocas ou fallback')
  assert(G.usd <= 10.668611 && G.usd <= F.usd && G.usd <= E.usd, 'custo do corpus')
  assert(G.p95 < Math.max(250, E.p95 * 5), 'p95 local, repita em máquina ociosa')
  const file = path => readFileSync(join(root, path), 'utf8')
  const meta = JSON.parse(file('.claude-plugin/plugin.json')).userConfig
  assert.equal(meta.useClassifier.default, false)
  assert.equal(meta.autoKeepwarm.default, 'off')
  assert.equal(meta.mode.default, 'dry-run')
  for (const path of ['commands/autoswitch.md', '.claude/skills/model-autoswitch-engineer/SKILL.md']) {
    assert(Buffer.byteLength(file(path)) <= Buffer.byteLength(git('show', old + ':' + path)), path)
  }
  const schema = src => {
    const start = src.indexOf('await $.tool.register(')
    assert(start !== -1)
    return src.slice(start, src.indexOf('const r = await next(e)', start))
  }
  assert(schema(file('hooks/register.tsx')).length <= schema(git('show', old + ':hooks/register.tsx')).length)
  for (const file of ['package.json', 'bun.lock', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) assert(!existsSync(join(root, file)), 'revisar dependências: ' + file)
  for (const dir of ['core', 'hooks']) {
    for (const rel of readdirSync(join(root, dir), { recursive: true })) {
      if (!/\.tsx?$/.test(rel) || /\.test\.|fixtures\.ts$/.test(rel)) continue
      for (const [, spec] of file(join(dir, rel)).matchAll(/(?:^\s*(?:import|export)\s+(?:(?:type\s+)?(?:\{[^}]*\}|[\w* ]+)\s+from\s+)?|\bimport\s*\(\s*)['"]([^'"]+)['"]/gm)) {
        assert(spec.startsWith('.') || (dir === 'hooks' && spec === 'claude-code'), 'import externo: ' + spec)
      }
    }
  }
  console.log('Limites de regressão aprovados')
}
