import { expect, test } from 'claude-code/testing'
import { matchJs, scriptOp } from './adapters/js'
import { parseCommand } from './command'
import { detectProject, toolLabel } from './project'
import { emptyOutput, outputRows, recordOutput } from './stats'
import { DEFAULT_PRICES } from '../pricing'

const names = (c: string) => parseCommand(c)?.pipelines.map(p => p.map(s => s.name).join('|')) ?? null
const js = (c: string) => { const m = matchJs(parseCommand(c)!.pipelines[0]![0]!); return m ? `${m.tool} ${m.op}` : null }

test('lê comandos compostos, prefixos, aspas e redirecionamentos', () => {
  expect(names('cd "/a b" && CI=1 npm test 2>&1 | tail -50; echo fim')).toEqual(['cd', 'npm|tail', 'echo'])
  expect(names("rtk proxy npm run 'a;b' > /tmp/x 2>/dev/null")).toEqual(['npm'])
  expect(names('timeout 60 npm ci || true')).toEqual(['npm', 'true'])
  expect(names('npm test \\\n  -- --watch=false # comentário | x')).toEqual(['npm'])
  expect(names('"C:\\\\nodejs\\\\npm.cmd" test')).toEqual(['npm'])
  expect(parseCommand('cd apps/web && yarn')!.cwd).toBe('apps/web')
})

test('o que não dá para ler com certeza devolve null', () => {
  for (const c of ['for i in a; do npm test; done', 'npm test &', 'x=$(npm test)', '(npm test)', 'npm test <<E', "npm 'test", 'npm test | ', 'sudo -u x npm test', 'if true; then npm test; fi']) expect(names(c)).toBe(null)
})

test('o comando decide o gerenciador e a operação', () => {
  const cases: Record<string, string | null> = {
    'npm ci': 'npm install', 'npm i -D x': 'npm install', 'npm update': 'npm update', 'npm audit': 'npm audit', 'npm ls': 'npm resolve',
    'npm run build -w pkg': 'npm build', 'npm --prefix apps/web run lint': 'npm lint', 'npm run deploy': 'npm run', 'npm exec vitest': 'npm test',
    'npx tsc --noEmit': 'npm typecheck', 'npx yarn@1.22.22 test': 'yarn test', 'npx cowsay': null,
    'yarn': 'yarn install', 'yarn workspace @a/b test': 'yarn test', 'yarn workspaces foreach -A run build': 'yarn build', 'yarn dlx eslint .': 'yarn lint', 'yarn npm audit': 'yarn resolve',
    'pnpm -r test': 'pnpm test', 'pnpm --filter web build': 'pnpm build', 'pnpm add -w x': 'pnpm install', 'pnpm why x': 'pnpm resolve', 'pnpx jest': 'pnpm test',
    'bun install': 'bun install', 'bun test': 'bun test', 'bun x tsc': 'bun typecheck', 'bunx eslint .': 'bun lint', 'bun index.ts': null,
    'corepack pnpm@9 install': 'pnpm install', 'corepack enable': null, 'vitest run': 'vitest test',
  }
  for (const [c, want] of Object.entries(cases)) expect(`${c} => ${js(c)}`).toBe(`${c} => ${want}`)
})

test('papel do script pelo nome', () => {
  expect(['test:unit', 'e2e', 'type-check', 'lint:fix', 'build:prod', 'latest', 'contest'].map(scriptOp)).toEqual(['test', 'test', 'typecheck', 'lint', 'build', 'run', 'run'])
})

test('detecta o gerenciador do projeto e os workspaces', () => {
  const d = (names: string[], pkg?: object) => detectProject({ names, packageJson: pkg && JSON.stringify(pkg) })
  expect(d(['package-lock.json']).manager).toBe('npm')
  expect(d(['yarn.lock']).manager).toBe('yarn-classic')
  expect(d(['yarn.lock', '.yarnrc.yml']).manager).toBe('yarn-berry')
  expect(d(['pnpm-lock.yaml', 'pnpm-workspace.yaml'])).toEqual({ manager: 'pnpm', source: 'lockfile', candidates: ['pnpm'], workspaces: true })
  expect(d(['bun.lock']).manager).toBe('bun')
  expect(d(['bun.lockb']).manager).toBe('bun')
  expect(d([], { packageManager: 'yarn@4.5.3', workspaces: ['packages/*'] })).toEqual({ manager: 'yarn-berry', source: 'packageManager', candidates: [], workspaces: true })
  // Misturado: não escolhe por conta própria; packageManager desempata.
  expect(d(['package-lock.json', 'yarn.lock']).manager).toBe(undefined)
  expect(d(['package-lock.json', 'yarn.lock'], { packageManager: 'npm@10.0.0' }).manager).toBe('npm')
  expect(detectProject({ names: [], packageJson: '{quebrado' }).manager).toBe(undefined)
})

test('rótulo: a saída e o comando valem mais que o projeto', () => {
  const p = detectProject({ names: ['pnpm-lock.yaml'] })
  expect(toolLabel('yarn', '➤ YN0000: ┌ Resolution step', p)).toBe('yarn-berry')
  expect(toolLabel('yarn', 'yarn install v1.22.22', p)).toBe('yarn-classic')
  expect(toolLabel('yarn', 'x', p)).toBe('yarn')
  expect(toolLabel('vitest', 'x', p)).toBe('vitest (pnpm)')
})

test('contabilidade separa aplicado de medido e não inventa economia', () => {
  let s = recordOutput(emptyOutput(), 1000, null, false, 'opus', DEFAULT_PRICES)
  expect([s.seen, s.savedChars, s.usd]).toEqual([1, 0, 0])
  s = recordOutput(s, 9000, { saved: 4000, label: 'npm' }, false, 'opus', DEFAULT_PRICES)
  expect([s.measured, s.wouldChars, s.savedChars, s.usd]).toEqual([1, 4000, 0, 0])
  s = recordOutput(s, 9000, { saved: 4000, label: 'npm' }, true, 'opus', DEFAULT_PRICES)
  expect(s.savedChars).toBe(4000)
  expect(Math.abs(s.usd - (1000 * DEFAULT_PRICES.opus.cacheWrite) / 1e6) < 1e-9).toBe(true)
  expect(recordOutput(s, 9000, { saved: 4000, label: 'npm' }, true, undefined, DEFAULT_PRICES).usd).toBe(s.usd)
  expect(outputRows(s, true, 'auto').map(r => r.text).join('\n')).toMatch(/npm: 4\.0 mil em 1/)
  expect(outputRows(emptyOutput(), false, 'auto')[0]!.text).toMatch(/desligada/)
})
