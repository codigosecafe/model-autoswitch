// JavaScript/TypeScript: npm, npx, Yarn 1, Yarn 2+, pnpm, pnpx, Bun, bunx, Corepack e as ferramentas que eles chamam.
import type { Adapter, Match, Op, Rule, Segment } from '../types'

// As regras valem para qualquer gerenciador da família: um script do npm pode chamar o pnpm, e cada padrão é exclusivo do dono.
const ENVELOPE: readonly Rule[] = [
  // npm
  { id: 'aviso de versão nova', re: /^npm notice( New (major|minor|patch) version of npm available!.*| Changelog: \S+| To update run: .*)?$/i },
  { id: 'financiamento', re: /^\d+ packages? (is|are) looking for funding$|^  run `npm fund` for details$/ },
  // Yarn 1
  { id: 'etapa', re: /^\[\d\/\d\] \S* ?(Validating package\.json|Resolving packages|Fetching packages|Linking dependencies|Building fresh packages|Rebuilding all packages|Cleaning modules)\.\.\.$/ },
  // Yarn 2+: uma linha por pacote baixado
  { id: 'download', re: /^➤ YN0013: [│|] \S+ can't be found in the cache and will be fetched from (the remote registry|\S+)$/, named: true },
  { id: 'etapa', re: /^➤ YN0000: ([┌] [\w -]+ step|[└] Completed( in [\dhms ]+)?)$/ },
  // pnpm
  { id: 'progresso', re: /^Progress: resolved \d+, reused \d+, downloaded \d+, added \d+$/ },
  { id: 'progresso', re: /^Downloading \S+: [\d.]+ [kMG]?B\/[\d.]+ [kMG]?B$/, named: true },
  { id: 'store', re: /^Packages are (cloned|hard linked|copied) from the content-addressable store to the virtual store\.$|^  (Content-addressable store|Virtual store) is at: +\S.*$/ },
  { id: 'aviso de versão nova', re: /^Update available! \S+ → \S+\.$|^Changelog: https:\/\/pnpm\.io\/\S+$|^To update, run: pnpm .*$/ },
  { id: 'aviso de versão nova', re: /^ {3}(╭─+╮|╰─+╯|│ +(Update available! \S+ → \S+|Changelog: \S+|Run "pnpm [^"]+" to update\.|Follow @pnpmjs for updates: \S+)? *│)$/ },
]

/** Texto curto demais para valer em qualquer script (`---` também é YAML): só quando o comando instala pacotes. */
const INSTALLING: readonly Rule[] = [
  ...ENVELOPE,
  { id: 'progresso', re: /^\+{2,}-*$|^-{2,}$/ },
  { id: 'etapa', re: /^Resolving dependencies$|^Resolved, downloaded and extracted \[\d+\]$/ },
]

/** Teste aprovado. Pulado, pendente ou com falha fica. */
const PASSED: readonly Rule[] = [
  { id: 'testes aprovados', re: /^\s*[✓✔√] +(?!.*(\bskipped\b|\btodo\b|\bfailed\b|built in|modules transformed)).+$/, named: true },
  { id: 'testes aprovados', re: /^PASS +(\S+ +)?\S+\.\w+( \([\d.]+ m?s\))?$/, named: true },
  { id: 'testes aprovados', re: /^\(pass\) .+$/, named: true },
]

// Sem omitir diagnóstico repetido: dois pacotes do monorepo imprimem o mesmo caminho relativo para arquivos diferentes.
const rulesFor = (op: Op): Pick<Match, 'rules'> => {
  // Auditoria e resolução (ls, why, outdated) são o próprio dado pedido: nada sai.
  if (op === 'audit' || op === 'resolve') return {}
  return { rules: op === 'install' || op === 'update' ? INSTALLING : op === 'test' ? [...ENVELOPE, ...PASSED] : ENVELOPE }
}

const MANAGERS = ['npm', 'yarn', 'pnpm', 'bun']
const RUNNERS: Record<string, string> = { npx: 'npm', pnpx: 'pnpm', bunx: 'bun' }
/** Ferramentas com saída conhecida, chamadas direto ou por npx e afins. */
const TOOLS: Record<string, Op> = { vitest: 'test', jest: 'test', tsc: 'typecheck', eslint: 'lint' }

/** Opções que consomem o próximo argumento, antes do subcomando. */
const VALUED = new Set(['-C', '--dir', '--prefix', '--cwd', '-w', '--workspace', '--filter', '-F', '-p', '--package', '--cache', '--registry', '--from', '--include', '--exclude'])

/** Argumentos que não são opção, com a posição de cada um. */
function plain(args: readonly string[], manager: string): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') break
    if (!a.startsWith('-')) out.push(a)
    // No pnpm, `-w` é "raiz do workspace" e não leva valor.
    else if (VALUED.has(a) && !(a === '-w' && manager === 'pnpm')) i++
  }
  return out
}

const unversioned = (w: string): string => w.replace(/(.)@[^@/]*$/, '$1')

/** Papel de um script do package.json pelo nome; nome desconhecido só recebe as regras do gerenciador. */
export function scriptOp(name: string): Op {
  const n = name.toLowerCase()
  if (/(^|[:._-])(test|tests|spec|e2e|unit|vitest|jest)([:._-]|$)/.test(n)) return 'test'
  if (/(^|[:._-])(type-?check|types|tsc)([:._-]|$)/.test(n)) return 'typecheck'
  if (/(^|[:._-])(lint|eslint)([:._-]|$)/.test(n)) return 'lint'
  if (/(^|[:._-])(build|compile|bundle)([:._-]|$)/.test(n)) return 'build'
  return 'run'
}

const INSTALL = new Set(['install', 'i', 'ci', 'add', 'clean-install', 'link', 'rebuild', 'import', 'fetch'])
const UPDATE = new Set(['update', 'up', 'upgrade', 'dedupe', 'remove', 'rm', 'uninstall', 'un', 'prune'])
const RESOLVE = new Set(['ls', 'list', 'll', 'why', 'explain', 'outdated', 'view', 'info', 'show', 'peers', 'config', 'pkg', 'pack', 'publish', 'version', 'whoami', 'store', 'cache', 'init', 'create', 'npm', 'pm', 'licenses', 'node', 'bin', 'root'])

const known = (tool: string, op: Op, ambiguous = false): Match => ({ tool, op, ...rulesFor(op), ...(ambiguous ? { ambiguous: true as const } : {}) })

function inner(manager: string, rest: string[]): Match | undefined {
  const [w, ...args] = rest
  if (!w) return undefined
  const name = unversioned(w)
  if (MANAGERS.includes(name) || RUNNERS[name]) return matchJs({ name, args })
  return TOOLS[name] ? known(manager, TOOLS[name]!) : undefined
}

export function matchJs(seg: Segment): Match | undefined {
  const { name, args } = seg
  if (name === 'corepack') {
    const w = args[0] ? unversioned(args[0]) : ''
    return MANAGERS.includes(w) || RUNNERS[w] ? matchJs({ name: w, args: args.slice(1) }) : undefined
  }
  if (TOOLS[name]) return known(name, TOOLS[name]!, true)
  if (RUNNERS[name]) return args.includes('-c') ? undefined : inner(RUNNERS[name]!, plain(args, name))
  if (!MANAGERS.includes(name)) return undefined

  let words = plain(args, name)
  const yarn = name === 'yarn'
  // `yarn workspace pkg x`, `yarn workspaces run|foreach x`, `pnpm recursive x`
  if (yarn && words[0] === 'workspace') words = words.slice(2)
  else if (yarn && words[0] === 'workspaces') words = words[1] === 'run' ? ['run', ...words.slice(2)] : words[1] === 'foreach' ? words.slice(2) : ['ls']
  else if (name === 'pnpm' && ['recursive', 'multi', 'm'].includes(words[0] ?? '')) words = words.slice(1)

  const [cmd, ...rest] = words
  const op = (o: Op): Match => known(name, o, yarn)
  if (!cmd) return yarn || (name === 'bun' && args.includes('install')) ? op('install') : undefined
  if (['dlx', 'exec', 'x'].includes(cmd)) return args.includes('-c') ? undefined : inner(name, rest)
  if (cmd === 'audit') return op('audit')
  if (INSTALL.has(cmd)) return op('install')
  if (UPDATE.has(cmd)) return op('update')
  if (cmd === 'test' || cmd === 't') return op('test')
  if (RESOLVE.has(cmd)) return op('resolve')
  if (cmd === 'run' || cmd === 'run-script') return rest[0] ? op(scriptOp(rest[0])) : undefined
  // `bun arquivo.ts` executa um programa qualquer; `npm x` desconhecido também não é script.
  if (name === 'npm' || name === 'bun') return undefined
  return op(TOOLS[cmd] ?? scriptOp(cmd))
}

export const js: Adapter = {
  id: 'js',
  ecosystem: 'JavaScript/TypeScript',
  commands: ['corepack', ...MANAGERS, ...Object.keys(RUNNERS), ...Object.keys(TOOLS)],
  match: matchJs,
}
