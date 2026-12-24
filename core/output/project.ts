// Qual gerenciador JS o projeto usa. Só rotula a contabilidade quando o comando não diz (`vitest`, `yarn`).
// O comando do usuário sempre vence: nada aqui muda, sugere ou substitui o que ele rodou.

export type JsManager = 'npm' | 'yarn-classic' | 'yarn-berry' | 'pnpm' | 'bun'
export type ProjectFiles = { names: readonly string[]; packageJson?: string }
export type JsProject = {
  /** undefined quando os sinais faltam ou se contradizem. */
  manager?: JsManager
  source?: 'packageManager' | 'lockfile'
  /** Todos os indicados por lockfile; mais de um = projeto com gerenciadores misturados. */
  candidates: JsManager[]
  workspaces: boolean
}

export function detectProject({ names, packageJson }: ProjectFiles): JsProject {
  const has = (n: string) => names.includes(n)
  let pkg: { packageManager?: unknown; workspaces?: unknown } = {}
  try { const j = JSON.parse(packageJson ?? '{}'); if (j && typeof j === 'object') pkg = j } catch { /* package.json inválido: segue sem ele */ }

  const candidates: JsManager[] = []
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) candidates.push('npm')
  if (has('yarn.lock')) candidates.push(has('.yarnrc.yml') ? 'yarn-berry' : 'yarn-classic')
  if (has('pnpm-lock.yaml')) candidates.push('pnpm')
  if (has('bun.lock') || has('bun.lockb')) candidates.push('bun')
  const workspaces = has('pnpm-workspace.yaml') || (typeof pkg.workspaces === 'object' && pkg.workspaces !== null)

  const m = /^(npm|yarn|pnpm|bun)@(\d+)/.exec(typeof pkg.packageManager === 'string' ? pkg.packageManager : '')
  if (m) {
    const manager = m[1] === 'yarn' ? (m[2] === '1' ? 'yarn-classic' : 'yarn-berry') : (m[1] as JsManager)
    return { manager, source: 'packageManager', candidates, workspaces }
  }
  return candidates.length === 1 ? { manager: candidates[0], source: 'lockfile', candidates, workspaces } : { candidates, workspaces }
}

/** Rótulo da ferramenta: `yarn` ganha a variante, e `vitest` direto ganha o gerenciador do projeto. */
export function toolLabel(tool: string, output: string, project?: JsProject): string {
  if (tool === 'yarn') {
    if (/^➤ YN\d{4}/m.test(output)) return 'yarn-berry'
    if (/^yarn \w+ v1\./m.test(output)) return 'yarn-classic'
    return project?.manager?.startsWith('yarn') ? project.manager : 'yarn'
  }
  return project?.manager ? `${tool} (${project.manager})` : tool
}
