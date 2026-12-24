// Logs de CI do GitHub Actions: `job<TAB>passo<TAB>` repetido em cada linha vira cabeçalho, sem perder nada.
import type { Adapter } from '../types'

export const ci: Adapter = {
  id: 'ci',
  ecosystem: 'CI (GitHub Actions)',
  commands: ['gh'],
  match: ({ args }) =>
    args[0] === 'run' && args[1] === 'view' && args.some(a => a === '--log' || a === '--log-failed')
      ? { tool: 'gh run', op: 'ci-log', group: 'tab' }
      : undefined,
}
