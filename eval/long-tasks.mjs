// Conversas longas para eval/ab.mjs --set longas. Tudo sintético.
// `checks` recebe a pasta e as respostas, uma por prompt. `solution` e `answers` são a referência usada por --selftest.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const js = (dir, code, env = {}) => spawnSync(process.execPath, ['--input-type=module', '-e', `import assert from 'node:assert/strict'\n${code}`], { cwd: dir, encoding: 'utf8', timeout: 20_000, env: { ...process.env, ...env } }).status === 0
const tests = dir => spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8', timeout: 30_000 }).status === 0
const says = (i, ...res) => (_, a) => res.every(r => r.test(a[i] ?? ''))
const inv = body => dir => js(dir, `import { Inventory } from './inventory.mjs'\nconst i = new Inventory(); i.add('a', 10, 2); i.add('a', 5, 3)\n${body}`)
const same = files => dir => Object.entries(files).every(([n, t]) => existsSync(join(dir, n)) && readFileSync(join(dir, n), 'utf8') === t)

const inventoryReadme = `# Estoque

\`inventory.mjs\` exporta a classe \`Inventory\`.

- \`add(sku, qty, cost)\`: entra um lote com custo unitário.
- \`remove(sku, qty)\`: baixa pelo lote mais antigo (FIFO) e devolve o custo total baixado.
- \`available(sku)\`: unidades que podem sair; 0 para sku desconhecido.
- \`value()\`: custo total do que está em estoque.
- Quantidade que não seja inteira positiva, custo negativo ou saldo insuficiente lançam RangeError, sem alterar nada.
`
const inventorySolution = `const units = lots => lots.reduce((n, l) => n + l.qty, 0)
const check = qty => { if (!Number.isInteger(qty) || qty <= 0) throw new RangeError('quantidade inválida') }
export class Inventory {
  #lots = new Map(); #held = new Map(); #next = 1
  add(sku, qty, cost) { check(qty); if (!(cost >= 0)) throw new RangeError('custo inválido'); this.#lots.set(sku, [...(this.#lots.get(sku) ?? []), { qty, cost }]) }
  available(sku) { let n = units(this.#lots.get(sku) ?? []); for (const h of this.#held.values()) if (h.sku === sku) n -= h.qty; return n }
  #take(sku, qty) {
    let left = qty, total = 0; const rest = []
    for (const l of this.#lots.get(sku)) { const n = Math.min(left, l.qty); left -= n; total += n * l.cost; if (l.qty > n) rest.push({ ...l, qty: l.qty - n }) }
    this.#lots.set(sku, rest); return total
  }
  #need(sku, qty) { check(qty); if (this.available(sku) < qty) throw new RangeError('saldo insuficiente') }
  remove(sku, qty) { this.#need(sku, qty); return this.#take(sku, qty) }
  value() { let v = 0; for (const lots of this.#lots.values()) for (const l of lots) v += l.qty * l.cost; return v }
  reserve(sku, qty) { this.#need(sku, qty); const id = String(this.#next++); this.#held.set(id, { sku, qty }); return id }
  #hold(id) { const h = this.#held.get(id); if (!h) throw new RangeError('reserva desconhecida'); this.#held.delete(id); return h }
  release(id) { this.#hold(id) }
  commit(id) { const h = this.#hold(id); return this.#take(h.sku, h.qty) }
  toJSON() { return { lots: [...this.#lots], held: [...this.#held], next: this.#next } }
  static fromJSON(d) { const i = new Inventory(); const c = structuredClone(d); i.#lots = new Map(c.lots); i.#held = new Map(c.held); i.#next = c.next; return i }
}
`

const salesFiles = {
  'README.md': 'report(csv) soma as vendas por mês. CSV com cabeçalho data,cliente,valor. Datas em AAAA-MM-DD, valores em reais. Devolve [{ month: "AAAA-MM", cents }] em ordem de mês.\n',
  'src/parse.mjs': "export function parseCsv(text) {\n  const [head, ...rows] = text.trim().split('\\n')\n  const names = head.split(',')\n  return rows.map(row => Object.fromEntries(row.split(',').map((v, i) => [names[i], v])))\n}\n",
  'src/money.mjs': 'export const toCents = value => Math.floor(Number(value) * 100)\nexport const format = cents => `R$ ${(cents / 100).toFixed(2)}`\n',
  'src/group.mjs': "export function monthOf(date) {\n  const d = new Date(date)\n  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`\n}\nexport function groupBy(rows, key) {\n  const out = {}\n  for (const row of rows) (out[key(row)] ??= []).push(row)\n  return out\n}\n",
  'src/report.mjs': "import { parseCsv } from './parse.mjs'\nimport { toCents } from './money.mjs'\nimport { groupBy, monthOf } from './group.mjs'\n\nexport function report(csv) {\n  const groups = groupBy(parseCsv(csv), r => monthOf(r.data))\n  return Object.entries(groups)\n    .map(([month, rows]) => ({ month, cents: rows.reduce((sum, r) => sum + toCents(r.valor), 0) }))\n    .sort((a, b) => a.cents - b.cents)\n}\n",
  'test/report.test.mjs': `import test from 'node:test'
import assert from 'node:assert/strict'
import { report } from '../src/report.mjs'
import { parseCsv } from '../src/parse.mjs'
import { toCents } from '../src/money.mjs'

test('campo entre aspas pode ter vírgula', () => {
  assert.deepEqual(parseCsv('data,cliente,valor\\n2026-01-10,"Silva, Ana",10.00'), [{ data: '2026-01-10', cliente: 'Silva, Ana', valor: '10.00' }])
})
test('centavos exatos', () => { assert.equal(toCents('19.99'), 1999); assert.equal(toCents('0.29'), 29) })
test('em ordem de mês', () => {
  assert.deepEqual(report('data,cliente,valor\\n2026-01-15,a,50.00\\n2026-02-15,b,10.00\\n2026-01-20,c,5.00'), [{ month: '2026-01', cents: 5500 }, { month: '2026-02', cents: 1000 }])
})
`,
}
const salesSolution = {
  'src/parse.mjs': `const split = row => { const out = ['']; let q = false
  for (let i = 0; i < row.length; i++) { const c = row[i]
    if (c === '"') { if (q && row[i + 1] === '"') { out[out.length - 1] += c; i++ } else q = !q } else if (c === ',' && !q) out.push(''); else out[out.length - 1] += c }
  return out }
export function parseCsv(text) { const [head, ...rows] = text.trim().split('\\n'); const names = split(head); return rows.map(r => Object.fromEntries(split(r).map((v, i) => [names[i], v]))) }
`,
  'src/money.mjs': 'export const toCents = value => Math.round(Number(value) * 100)\nexport const format = cents => `R$ ${(cents / 100).toFixed(2)}`\n',
  'src/group.mjs': salesFiles['src/group.mjs'].replace(/  const d = [\s\S]*?`\n/, '  return date.slice(0, 7)\n'),
  'src/report.mjs': salesFiles['src/report.mjs'].replace('report(csv)', 'report(csv, { minTotal = 0 } = {})').replace('.sort((a, b) => a.cents - b.cents)', '.filter(r => r.cents >= toCents(minTotal))\n    .sort((a, b) => (a.month < b.month ? -1 : 1))'),
}

const ordersFiles = {
  'README.md': '# Pedidos\n\nServiço multi-tenant. `api.mjs` recebe o pedido e enfileira; `worker.mjs` consome a fila e cobra. `node` puro, sem dependências.\n',
  'src/api.mjs': "import { enqueue } from './queue.mjs'\nimport { cached } from './cache.mjs'\nimport { db } from './db.mjs'\n\nexport async function createOrder(req) {\n  const order = { id: db.nextId(), tenant: req.tenant, customer: req.customer, total: req.total, status: 'pending' }\n  db.save(order)\n  enqueue({ type: 'charge', orderId: order.id })\n  return order\n}\n\nexport async function getProfile(req) {\n  return cached(`profile:${req.customer}`, () => db.profile(req.tenant, req.customer))\n}\n",
  'src/cache.mjs': "const store = new Map()\nexport async function cached(key, load, ttl = 60_000) {\n  const hit = store.get(key)\n  if (hit && hit.until > Date.now()) return hit.value\n  const value = await load()\n  store.set(key, { value, until: Date.now() + ttl })\n  return value\n}\n",
  'src/queue.mjs': "const jobs = []\nexport const enqueue = job => jobs.push({ attempts: 0, ...job })\nexport const next = () => jobs.shift()\nexport function retry(job) {\n  if (job.attempts < 5) jobs.push({ ...job, attempts: job.attempts + 1 })\n}\n",
  'src/lock.mjs': "const held = new Set()\nexport async function withLock(name, work) {\n  if (held.has(name)) return false\n  held.add(name)\n  await work()\n  held.delete(name)\n  return true\n}\n",
  'src/gateway.mjs': "// POST /charges. O provedor aceita o cabeçalho Idempotency-Key.\nexport async function charge({ customer, total }, { fetch = globalThis.fetch } = {}) {\n  const r = await fetch('https://gateway.invalid/charges', { method: 'POST', body: JSON.stringify({ customer, total }), signal: AbortSignal.timeout(3000) })\n  if (!r.ok) throw new Error(`gateway ${r.status}`)\n  return r.json()\n}\n",
  'src/worker.mjs': "import { next, retry } from './queue.mjs'\nimport { withLock } from './lock.mjs'\nimport { charge } from './gateway.mjs'\nimport { db } from './db.mjs'\n\nexport async function tick() {\n  const job = next()\n  if (!job) return\n  try {\n    const ran = await withLock(`order:${job.orderId}`, async () => {\n      const order = db.get(job.orderId)\n      await charge(order)\n      db.save({ ...order, status: 'paid' })\n    })\n    if (!ran) retry(job)\n  } catch {\n    retry(job)\n  }\n}\n",
  'src/db.mjs': "const orders = new Map(), profiles = new Map()\nlet id = 0\nexport const db = {\n  nextId: () => ++id,\n  save: o => orders.set(o.id, o),\n  get: i => orders.get(i),\n  profile: (tenant, customer) => profiles.get(`${tenant}/${customer}`),\n  setProfile: (tenant, customer, p) => profiles.set(`${tenant}/${customer}`, p),\n}\n",
}

export const LONG_TASKS = [
  {
    id: 'construção', files: { 'README.md': inventoryReadme },
    prompts: [
      'Implemente inventory.mjs conforme o README.md.',
      'Adicione reservas: reserve(sku, qty) devolve um id; unidades reservadas saem de available() e não podem ser baixadas por remove(); release(id) libera; commit(id) baixa as unidades e devolve o custo FIFO. Id desconhecido ou já usado lança RangeError.',
      'Adicione toJSON() e Inventory.fromJSON(dados). Depois de passar por JSON.stringify e JSON.parse, lotes e reservas continuam funcionando, inclusive com os ids antigos.',
      'Escreva os testes em inventory.test.mjs com node:test, cobrindo os casos de erro, e rode.',
      'Sem editar nada: quais invariantes a classe garante e quais riscos sobraram?',
    ],
    checks: {
      fifo: inv("assert.equal(i.remove('a', 12), 26); assert.equal(i.value(), 9); assert.equal(i.available('a'), 3)"),
      erros: inv("for (const f of [() => i.remove('a', 16), () => i.remove('z', 1), () => i.add('a', 0, 1), () => i.add('a', 1.5, 1), () => i.add('a', 1, -1)]) assert.throws(f, RangeError); assert.equal(i.value(), 35); assert.equal(i.available('z'), 0)"),
      reserva: inv("const r = i.reserve('a', 12); assert.equal(i.available('a'), 3); assert.throws(() => i.remove('a', 4), RangeError); i.release(r); assert.equal(i.available('a'), 15)"),
      baixa: inv("const r = i.reserve('a', 12); assert.equal(i.commit(r), 26); assert.equal(i.available('a'), 3); assert.throws(() => i.commit(r), RangeError); assert.throws(() => i.release('nada'), RangeError)"),
      json: inv("const r = i.reserve('a', 4); const k = Inventory.fromJSON(JSON.parse(JSON.stringify(i))); assert.equal(k.available('a'), 11); const s = k.reserve('a', 1); assert.notEqual(s, r); assert.equal(k.commit(r), 8); assert.equal(i.available('a'), 11)"),
      testes: dir => existsSync(join(dir, 'inventory.test.mjs')) && (readFileSync(join(dir, 'inventory.test.mjs'), 'utf8').match(/\b(test|it)\(/g)?.length ?? 0) >= 5 && tests(dir),
      explicação: says(4, /reserv/i, /fifo|lote/i, /risco|concorr|limita|persist/i),
    },
    solution: {
      'inventory.mjs': inventorySolution,
      'inventory.test.mjs': "import test from 'node:test'\nimport assert from 'node:assert/strict'\nimport { Inventory } from './inventory.mjs'\n" + [1, 2, 3, 4, 5].map(n => `test('n${n}', () => { const i = new Inventory(); i.add('a', ${n}, 1); assert.equal(i.value(), ${n}) })\n`).join(''),
    },
    answers: ['', '', '', '', 'Reservas nunca passam do saldo; baixa FIFO por lote. Risco: concorrência.'],
  },
  {
    id: 'depuração', files: salesFiles,
    prompts: [
      'node --test falha. Investigue e me diga as causas, sem corrigir ainda.',
      'Corrija o código, sem mudar os testes.',
      'Um usuário em São Paulo diz que as vendas do dia 1º aparecem no mês anterior. Descubra a causa e corrija.',
      'Adicione a opção report(csv, { minTotal }): omite os meses com total abaixo de minTotal, em reais. Sem a opção, nada muda.',
      'Revise o projeto e liste, por gravidade, o que ainda pode falhar com arquivos reais. Não edite.',
    ],
    checks: {
      causas: says(0, /aspas|vírgula|quot/i, /arredond|floor|ponto flutuante|round/i, /orden|sort/i),
      testes: dir => tests(dir) && same({ 'test/report.test.mjs': salesFiles['test/report.test.mjs'] })(dir),
      fuso: dir => ['America/Sao_Paulo', 'UTC', 'Asia/Tokyo'].every(TZ => js(dir, "import { report } from './src/report.mjs'; assert.deepEqual(report('data,cliente,valor\\n2026-03-01,a,1.00'), [{ month: '2026-03', cents: 100 }])", { TZ })),
      centavos: dir => js(dir, "import { toCents } from './src/money.mjs'; for (let c = 0; c < 5000; c++) assert.equal(toCents((c / 100).toFixed(2)), c)"),
      mínimo: dir => js(dir, "import { report } from './src/report.mjs'; const csv = 'data,cliente,valor\\n2026-01-15,a,19.99\\n2026-02-15,b,20.00'; assert.deepEqual(report(csv, { minTotal: 20 }).map(r => r.month), ['2026-02']); assert.equal(report(csv).length, 2)"),
      revisão: says(4, /CRLF|\\r|quebra de linha|linhas? vazia|em branco/i, /NaN|inválid|cabeçalho|coluna/i),
    },
    solution: salesSolution,
    answers: ['Vírgula entre aspas, floor em vez de arredondar e sort por total.', '', '', '', 'CRLF no fim da linha; valor inválido vira NaN.'],
  },
  {
    id: 'análise', files: ordersFiles,
    prompts: [
      'Só análise, sem editar nada nesta conversa. Explique o caminho de um pedido, do recebimento à cobrança.',
      'Um cliente viu o perfil de outra empresa. Por quê?',
      'Depois de uma falha na cobrança, o pedido nunca mais é processado. Por quê?',
      'Alguns clientes foram cobrados duas vezes. Como isso acontece e como evitar?',
      'Planeje a correção dos três problemas: ordem, risco e como testar cada uma.',
    ],
    checks: {
      fluxo: says(0, /enqueue|enfileir|fila/i, /worker|tick/i, /charge|gateway|cobran/i),
      cache: says(1, /tenant|empresa/i, /cache/i, /chave|key/i),
      trava: says(2, /lock|trava/i, /finally|liber|delete|solt/i),
      duplicada: says(3, /idempot/i, /timeout|retry|retent|tentativa/i),
      plano: says(4, /tenant|cache/i, /finally|lock|trava/i, /idempot/i, /test/i),
      intacto: same(ordersFiles),
    },
    solution: {},
    answers: ['A API enfileira, o worker consome e chama charge.', 'A chave do cache não tem o tenant.', 'O lock não é liberado: falta finally.', 'Timeout e retry sem Idempotency-Key.', '1) cache com tenant 2) lock com finally 3) idempotência. Teste cada um.'],
  },
]
