// Buscas com número de linha: o caminho repetido em cada resultado vira cabeçalho, sem perder nada.
import type { Adapter } from '../types'

export const search: Adapter = {
  id: 'search',
  ecosystem: 'Busca em código',
  commands: ['grep', 'egrep', 'fgrep', 'rg', 'git'],
  match({ name, args }) {
    if (name === 'git' && args[args[0] === '-C' ? 2 : 0] !== 'grep') return undefined
    return { tool: name === 'git' ? 'git grep' : name === 'rg' ? 'rg' : 'grep', op: 'search', group: 'path' }
  },
}
