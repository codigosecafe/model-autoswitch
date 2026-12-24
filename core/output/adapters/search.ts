// Buscas com número de linha: o caminho repetido em cada resultado vira cabeçalho, sem perder nada.
import type { Adapter } from '../types'

export const search: Adapter = {
  id: 'search',
  ecosystem: 'Busca em código',
  commands: ['grep', 'egrep', 'fgrep', 'rg', 'git'],
  match({ name, args }) {
    const op = args[args[0] === '-C' ? 2 : 0]
    if (name === 'rg' && args.includes('--files')) return undefined
    if (name === 'git' && op !== 'grep') return undefined
    return { tool: name === 'git' ? 'git grep' : name === 'rg' ? 'rg' : 'grep', op: 'search', group: 'path' }
  },
}

/** Listas simples, uma entrada por linha. Não interpretar diffs, metadados ou ações do find. */
export const files: Adapter = {
  id: 'files',
  ecosystem: 'Listagens',
  commands: ['find', 'git', 'rg'],
  match({ name, args }) {
    if (name === 'git') {
      if (args[0] !== 'ls-files' || args.some(a => a.startsWith('-') && a !== '--')) return undefined
    } else if (name === 'rg') {
      if (!args.includes('--files') || args.some(a => a.startsWith('-') && !['--files', '--hidden', '--no-ignore', '--glob', '-g'].includes(a))) return undefined
    } else if (args.some(a => a.startsWith('-') && !['-type', '-name', '-iname', '-maxdepth', '-mindepth', '-print', '-path', '-not'].includes(a))) return undefined
    return { tool: name === 'git' ? 'git ls-files' : name, op: 'search', group: 'directory' }
  },
}
