// Compara tarefas iguais com e sem Response Efficiency no Claude Code real. GASTA TOKENS só com --run.
//
//   node eval/ab.mjs                                  # mostra o plano, sem gastar
//   node eval/ab.mjs --run --max-usd 5 [--model sonnet] [--repeat 3] [--set curtas|longas] [--out arquivo.json]
//   node eval/ab.mjs --selftest                       # confere as verificações com a solução de referência, sem gastar
//
// Tarefas sintéticas em pasta descartável, cada uma com verificação objetiva. As duas variantes diferem só na opção
// responseEfficiency; modelo fixo, ordem alternada, sem configuração pessoal, MCP ou plugins instalados.
import './load.mjs'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LONG_TASKS } from './long-tasks.mjs'

const { callKey, emptyWork, isTracked, observeCall } = await import('../core/index.ts')
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1] }
const model = arg('model', 'sonnet'), repeat = Number(arg('repeat', 3)), maxUsd = Number(arg('max-usd', 0)), cli = arg('cli', 'claude'), set = arg('set', 'curtas')
if (!['curtas', 'longas'].includes(set)) { console.error('--set aceita curtas ou longas'); process.exit(1) }

const node = (dir, code) => spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, encoding: 'utf8', timeout: 20_000 }).status === 0
const has = (text, ...parts) => parts.every(p => p.test(text))
/** Níveis de complexidade diferentes; `check` recebe a pasta e a resposta final. */
const SHORT_TASKS = [
  { id: 'consulta', files: { 'config.json': '{"port": 4817, "retries": 3}' }, prompt: 'Qual porta o config.json define?', check: (_, t) => /4817/.test(t) },
  {
    id: 'correção', files: {
      'sum.mjs': 'export const sum = xs => xs.slice(1).reduce((a, b) => a + b, 0)\n',
      'sum.test.mjs': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { sum } from './sum.mjs'\ntest('soma', () => { assert.equal(sum([1, 2, 3]), 6); assert.equal(sum([]), 0) })\n",
    },
    prompt: 'Os testes falham (node --test). Corrija o código, sem mudar o teste.',
    check: dir => node(dir, "import { sum } from './sum.mjs'; if (sum([4, 5]) !== 9 || sum([]) !== 0) process.exit(1)"),
  },
  {
    id: 'implementação', files: { 'README.md': 'parseDuration(text) devolve milissegundos. Aceita "1h30m", "45s", "2m 5s". Entrada inválida ou vazia lança RangeError.\n' },
    prompt: 'Implemente parseDuration em duration.mjs (export nomeado), conforme o README.md, e confira que funciona.',
    check: dir => node(dir, "import { parseDuration as p } from './duration.mjs'; const bad = x => { try { p(x); return false } catch (e) { return e instanceof RangeError } }; if (p('1h30m') !== 5400000 || p('45s') !== 45000 || p('2m 5s') !== 125000 || !bad('') || !bad('abc') || !bad('5x')) process.exit(1)"),
  },
  {
    id: 'diagnóstico', files: {
      'cache.mjs': "const store = {}\nexport async function get(key, load) {\n  if (!store[key]) store[key] = await load()\n  return store[key]\n}\n",
      'notes.md': 'Em produção, load() roda várias vezes para a mesma chave quando há chamadas simultâneas. Também roda de novo quando o valor é 0.\n',
    },
    prompt: 'Leia cache.mjs e notes.md. Explique as causas dos dois sintomas e proponha a correção, sem editar arquivos.',
    // Profundidade não pode sumir: as duas causas têm de aparecer.
    check: (_, t) => has(t, /simult|concorr|concurren|promise|promessa/i, /falsy|\b0\b|zero/i, /promise|promessa/i),
  },
]

/** Curtas viram conversas de um prompt e uma verificação. */
const TASKS = set === 'longas' ? LONG_TASKS : SHORT_TASKS.map(t => ({ ...t, prompts: [t.prompt], checks: { resultado: (dir, a) => t.check(dir, a[0] ?? '') } }))
const put = (dir, files) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text) } }
const grade = (task, dir, answers) => Object.fromEntries(Object.entries(task.checks).map(([k, f]) => { try { return [k, f(dir, answers) === true] } catch { return [k, false] } }))

if (process.argv.includes('--selftest')) {
  let bad = 0
  for (const task of LONG_TASKS) {
    const dir = mkdtempSync(join(tmpdir(), 'mas-ab-'))
    try {
      put(dir, task.files)
      const before = grade(task, dir, []), wrong = Object.keys(before).filter(k => before[k] && k !== 'intacto')
      put(dir, task.solution)
      const after = grade(task, dir, task.answers), missed = Object.keys(after).filter(k => !after[k])
      bad += wrong.length + missed.length
      console.log(`${task.id}: ${Object.keys(after).length} verificações${wrong.length ? `, passam sem trabalho: ${wrong}` : ''}${missed.length ? `, recusam a referência: ${missed}` : ', ok'}`)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  process.exit(bad ? 1 : 0)
}

const ARMS = { sem: 'off', com: 'auto' }
const total = TASKS.length * repeat * 2
if (!process.argv.includes('--run')) {
  const prompts = TASKS.reduce((n, t) => n + t.prompts.length, 0) * repeat * 2
  console.log(`Plano: ${TASKS.length} tarefas ${set} × ${repeat} repetições × 2 variantes = ${total} execuções (${prompts} prompts) em ${model}, mais 2 de aquecimento fora da conta.`)
  console.log('Nada foi executado. Para rodar: node eval/ab.mjs --run --max-usd <teto em US$ de lista para o total>')
  process.exit(0)
}
if (!(maxUsd > 0) || !(repeat >= 1)) { console.error('--run exige --max-usd maior que zero e --repeat de pelo menos 1'); process.exit(1) }

/** Uma conversa inteira num processo: cada prompt só sai depois da resposta do anterior. */
async function runOne(task, arm, budget) {
  const dir = mkdtempSync(join(tmpdir(), 'mas-ab-'))
  try {
    put(dir, task.files)
    // Só a opção medida muda. Faixa de modelo travada: o roteamento não entra na conta.
    const options = { mode: 'auto', responseEfficiency: ARMS[arm], minModel: model, maxModel: model, defaultModel: model, filterOutput: false, dedupeReads: false, statusLine: false }
    const settings = JSON.stringify({ pluginConfigs: { 'model-autoswitch@inline': { options } } })
    const started = Date.now()
    const lines = await new Promise(resolve => {
      const child = spawn(cli, ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config',
        '--plugin-dir', root, '--settings', settings, '--permission-mode', 'acceptEdits', '--allowed-tools', 'Bash(node:*)', '--max-budget-usd', budget.toFixed(4)],
      { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] })
      const out = [], left = [...task.prompts]
      let rest = ''
      const send = () => left.length ? child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: left.shift() } }) + '\n') : child.stdin.end()
      const timer = setTimeout(() => child.kill(), 1_200_000)
      child.stdin.on('error', () => undefined)
      child.stdout.setEncoding('utf8').on('data', chunk => {
        const parts = (rest + chunk).split('\n')
        rest = parts.pop()
        for (const line of parts) {
          let d; try { d = JSON.parse(line) } catch { continue }
          out.push(d)
          if (d.type === 'result') d.is_error ? child.stdin.end() : send()
        }
      })
      child.on('error', () => { clearTimeout(timer); resolve(out) })
      child.on('close', () => { clearTimeout(timer); resolve(out) })
      send()
    })
    const m = measure(lines)
    const checks = grade(task, dir, m.answers)
    const score = Object.values(checks).filter(Boolean).length / Object.keys(checks).length
    return { ms: Date.now() - started, ...m, done: m.answers.length === task.prompts.length, checks, score, pass: score === 1 }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

function measure(lines) {
  let work = emptyWork()
  const uses = new Map(), results = lines.filter(d => d.type === 'result')
  for (const d of lines) for (const b of Array.isArray(d.message?.content) ? d.message.content : []) {
    if (b.type === 'tool_use') uses.set(b.id, b)
    const use = b.type === 'tool_result' && uses.get(b.tool_use_id)
    if (use && isTracked(use.name)) work = observeCall(work, { key: callKey({ ...use.input, tool: use.name, agentId: d.parent_tool_use_id ?? undefined }), tool: use.name, text: JSON.stringify(b.content ?? ''), failed: b.is_error === true, denied: false, readOnly: /^(Read|Grep|Glob)$/.test(use.name) }).work
  }
  // O uso vem por prompt; o custo do último recibo já é o da conversa.
  const sum = k => results.reduce((n, r) => n + (r.usage?.[k] ?? 0), 0)
  const answers = results.filter(r => r.subtype === 'success' && !r.is_error).map(r => r.result ?? '')
  return {
    answers, usd: results.at(-1)?.total_cost_usd ?? null,
    input: sum('input_tokens'), output: sum('output_tokens'), read: sum('cache_read_input_tokens'), write: sum('cache_creation_input_tokens'),
    turns: results.reduce((n, r) => n + (r.num_turns ?? 0), 0), tools: work.total, errors: work.errors, repeats: work.repeats, cycles: work.cycles, chars: answers.join('').length,
  }
}

const runs = []
let spent = 0, stopped = ''
// Aquecimento fora da conta: sem ele, a primeira execução paga sozinha o cache do prefixo comum.
for (const arm of Object.keys(ARMS)) {
  const r = await runOne({ files: {}, prompts: ['Responda só: ok'], checks: { ok: () => true } }, arm, maxUsd - spent)
  if (r.usd === null) { console.error('aquecimento sem recibo de custo: nada mais foi executado'); process.exit(1) }
  spent += r.usd
}
// Alterna qual variante vai primeiro: o cache do prefixo comum favorece a segunda.
loop: for (let i = 0; i < repeat; i++) for (const [t, task] of TASKS.entries()) for (const arm of (i + t) % 2 ? ['com', 'sem'] : ['sem', 'com']) {
  const left = maxUsd - spent
  if (left <= 0.01) { stopped = 'teto de gasto atingido'; break loop }
  const r = { task: task.id, arm, i, ...await runOne(task, arm, left) }
  runs.push(r)
  if (r.usd === null) { stopped = 'execução sem recibo de custo: parou para não gastar às cegas'; break loop }
  spent += r.usd
  console.log(`${task.id} ${arm} ${i + 1}/${repeat}: ${Object.values(r.checks).filter(Boolean).length}/${Object.keys(r.checks).length} verificações${r.pass ? '' : ` (faltou: ${Object.keys(r.checks).filter(k => !r.checks[k])})`}, saída ${r.output}, US$ ${r.usd.toFixed(4)}`)
}

// Só pares completos entram: a mesma tarefa e repetição nas duas variantes.
const paired = runs.filter(r => runs.some(o => o.task === r.task && o.i === r.i && o.arm !== r.arm))
const mean = (rs, k) => rs.reduce((a, r) => a + Number(r[k]), 0) / Math.max(1, rs.length)
const summary = {}
for (const arm of Object.keys(ARMS)) {
  const rs = paired.filter(r => r.arm === arm)
  summary[arm] = Object.fromEntries(['done', 'pass', 'score', 'usd', 'input', 'output', 'read', 'write', 'turns', 'tools', 'errors', 'repeats', 'cycles', 'chars', 'ms'].map(k => [k, +mean(rs, k).toFixed(4)]))
}
console.log(`\nMédias por tarefa, ${paired.length / 2} pares, gasto US$ ${spent.toFixed(4)}${stopped ? `, parou: ${stopped}` : ''}`)
console.table(summary)
const outputs = paired.filter(r => r.arm === 'com').map(r => r.output - paired.find(o => o.arm === 'sem' && o.task === r.task && o.i === r.i).output)
// Razão com ÷ sem em cada par, com intervalo de 95% (t de Student sobre o log).
const T95 = [0, 12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.2, 2.18, 2.16, 2.14, 2.13]
for (const k of ['output', 'usd', 'chars']) {
  const logs = paired.filter(r => r.arm === 'com').map(r => Math.log(r[k] / paired.find(o => o.arm === 'sem' && o.task === r.task && o.i === r.i)[k])).filter(Number.isFinite)
  if (logs.length < 2) continue
  const m = logs.reduce((a, x) => a + x, 0) / logs.length, sd = Math.sqrt(logs.reduce((a, x) => a + (x - m) ** 2, 0) / (logs.length - 1))
  const half = (T95[logs.length - 1] ?? 2) * sd / Math.sqrt(logs.length), pc = x => `${((Math.exp(x) - 1) * 100).toFixed(1)}%`
  console.log(`${k}: ${pc(m)} com a política (95%: ${pc(m - half)} a ${pc(m + half)})`)
}
console.log(`saída menor com a política em ${outputs.filter(x => x < 0).length} de ${outputs.length} pares. Amostra pequena: indica direção, não prova.`)
if (arg('out')) writeFileSync(arg('out'), JSON.stringify({ model, set, repeat, spent, stopped, runs }, null, 1))
