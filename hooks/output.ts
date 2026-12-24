// Redução da saída de comandos no Claude Code: roda o comando como veio e só encurta o texto que o modelo recebe.
import { atom, read, update } from 'claude-code'
import { type Mode, type PriceTable, type Tier } from '../core'
import { detectProject, emptyOutput, optimizeOutput, outputRows, recordOutput, toolLabel, type JsProject, type OutputStats } from '../core/output'

export const outputAtom = atom({ plugin: 'model-autoswitch', key: 'output' } as const, emptyOutput() as OutputStats)

/** Resultados que o motor não deve tocar: erro, interrupção, imagem, segundo plano ou já gravado em arquivo. */
function plainStdout(out: any): string | null {
  const r = out?.result
  if (!out || out.deny || out.isError || !r || typeof r.stdout !== 'string') return null
  if ((r.exitCode != null && r.exitCode !== 0) || r.interrupted || r.isImage || r.backgroundTaskId || r.persistedOutputPath || r.rawOutputPath || r.unsavedOutputNote || r.structuredContent || r.stderr) return null
  return r.stdout
}

const projects = new Map<string, JsProject>()
/** Pastas acima da atual a olhar: em monorepo, lockfile e `packageManager` ficam na raiz. */
const MAX_UP = 6

/** Só rotula a contabilidade, nunca escolhe filtro. Sem acesso à pasta, fica sem rótulo. */
async function projectOf($: any, cd: string | undefined): Promise<JsProject | undefined> {
  try {
    const cwd: string = await $.session.cwd()
    const start = !cd ? cwd : /^([/\\]|[A-Za-z]:)/.test(cd) ? cd : `${cwd}/${cd}`
    const hit = projects.get(start)
    if (hit) return hit
    let dir = start
    for (let up = 0; up <= MAX_UP; up++) {
      const names = ((await $.fs.list(dir)) as { name: string }[]).map(e => e.name)
      const pkg = names.includes('package.json') ? await $.fs.read(`${dir}/package.json`) : undefined
      const p = detectProject({ names, packageJson: typeof pkg === 'string' ? pkg : undefined })
      if (p.manager || p.candidates.length) { projects.set(start, p); return p }
      const parent = dir.replace(/[/\\][^/\\]+[/\\]?$/, '')
      if (names.includes('.git') || !parent || parent === dir) return undefined
      dir = parent
    }
  } catch { /* sem rótulo */ }
  return undefined
}

/** Recebe o resultado já pronto e devolve o mesmo objeto, ou um novo com a saída encurtada. Nunca lança nem roda nada. */
export async function reduceOutput($: any, command: unknown, out: any, mode: Mode, tier: Tier | undefined, prices: PriceTable): Promise<any> {
  try {
    const stdout = plainStdout(out)
    if (mode === 'off' || stdout === null || typeof command !== 'string') return out
    const r = optimizeOutput(command, stdout)
    const applied = r !== null && mode === 'auto'
    // A contabilidade nunca decide a entrega: se falhar, a redução vale do mesmo jeito.
    try {
      const label = r ? toolLabel(r.tool, stdout, r.ambiguous ? await projectOf($, r.cwd) : undefined) : ''
      await update($, outputAtom, (s: OutputStats) => recordOutput(s, stdout.length, r && { saved: r.saved, label }, applied, tier, prices))
    } catch { /* sem registro */ }
    // Objeto novo, sem `ref`: com ele o motor usaria a mensagem original.
    if (!applied) return out
    const { ref: _, ...rest } = out
    return { ...rest, result: { ...out.result, stdout: r!.text } }
  } catch {
    return out
  }
}

// Declarações `function`, não arrows: a plataforma só acompanha `$` entre arquivos assim.
export async function outputView($: any, enabled: boolean, mode: Mode): Promise<ReturnType<typeof outputRows>> {
  return outputRows(await read($, outputAtom), enabled, mode)
}
export async function outputText($: any, enabled: boolean, mode: Mode): Promise<string> {
  return outputRows(await read($, outputAtom), enabled, mode).map(r => r.text).join('\n')
}
