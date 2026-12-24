// Mede o classificador Haiku de verdade, pelo mesmo $.model.classify do plugin, só com prompts sintéticos.
//   node eval/classifier.mjs [repetições=3]
// Gasta tokens reais (cerca de US$ 0,00004 por chamada, mais uma sessão vazia do Claude Code). Não toca em settings.json.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const reps = Number(process.argv[2] ?? 3)
const dir = mkdtempSync(join(tmpdir(), 'autoswitch-classifier-'))
const out = join(dir, 'out.json')
try {
  for (const d of ['.claude-plugin', 'hooks', 'cwd']) mkdirSync(join(dir, d))
  for (const d of ['core', 'eval']) cpSync(join(root, d), join(dir, d), { recursive: true })
  writeFileSync(join(dir, '.claude-plugin/plugin.json'), '{"name":"autoswitch-classifier-probe","version":"0.0.1","description":"probe"}')
  writeFileSync(join(dir, 'hooks/hooks.json'), '{"modules":["./register.ts"]}')
  writeFileSync(join(dir, 'hooks/register.ts'), `
import { CLASSIFIER_LABELS, isContinuation, matchRules } from '../core'
import { CASES, FRESH, HOLDOUT, LOOKUPS } from '../eval/cases'
export const register = (on: any) => {
  on('prompt.submit', async ($: any) => {
    const known = [...CASES, ...HOLDOUT, ...LOOKUPS].map(c => ({ ...c, set: 'known' }))
    const todo = [...known, ...FRESH.map(c => ({ ...c, set: 'fresh' }))].filter(c => !isContinuation(c.prompt) && !matchRules(c.prompt, []))
    const usd = async () => (await $.session.usage()).cost?.usd ?? 0
    const before = await usd()
    const rows: unknown[] = []
    for (let i = 0; i < ${reps}; i++) {
      rows.push(...await Promise.all(todo.map(async c => {
        const t = await $.clock.now()
        const label = await $.model.classify(c.prompt, Object.keys(CLASSIFIER_LABELS), { model: 'haiku' }).catch(() => undefined)
        return { set: c.set, prompt: c.prompt, want: c.want, got: CLASSIFIER_LABELS[label] ?? 'failed', ms: (await $.clock.now()) - t }
      })))
    }
    await $.fs.write(${JSON.stringify(out)}, JSON.stringify({ rows, usd: (await usd()) - before }))
    return { drop: 'done' }
  })
}
`)
  // O plugin instalado fica fora desta sessão, para não rotear a própria medição.
  const settings = '{"enabledPlugins":{"model-autoswitch@model-autoswitch":false}}'
  execFileSync('claude', ['-p', 'x', '--model', 'haiku', '--plugin-dir', dir, '--strict-mcp-config', '--tools', '', '--settings', settings], { cwd: join(dir, 'cwd'), stdio: ['ignore', 'ignore', 'inherit'], timeout: 90_000 })
  const { rows, usd } = JSON.parse(readFileSync(out, 'utf8'))
  const ms = rows.map(r => r.ms).sort((a, b) => a - b)
  console.log(`OBSERVADO: ${rows.length} chamadas (${reps} repetições), US$ ${(usd / rows.length).toFixed(6)} cada, p50 ${ms[ms.length >> 1]} ms, p95 ${ms[Math.floor(ms.length * 0.95)]} ms, falhas ${rows.filter(r => r.got === 'failed').length}`)
  for (const [set, title] of [['known', 'usado para escolher os rótulos'], ['fresh', 'inédito']]) {
    const mine = rows.filter(r => r.set === set)
    const hit = (want, got) => `${mine.filter(r => r.want === want && r.got === got).length}/${mine.filter(r => r.want === want).length}`
    const wrong = mine.filter(r => r.want !== 'haiku' && r.got === 'simple')
    console.log(`  ${title}: simples ${hit('haiku', 'simple')} | difíceis ${hit('opus', 'hard')} | erro grave (não simples no Haiku) ${wrong.length}/${mine.filter(r => r.want !== 'haiku').length}`)
    for (const p of new Set(mine.filter(r => (r.want === 'opus' && r.got !== 'hard') || wrong.includes(r)).map(r => r.prompt))) {
      console.log(`    "${p}": ${mine.filter(r => r.prompt === p).map(r => r.got).join(', ')}`)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
