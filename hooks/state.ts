// O que os módulos de hooks usam em comum. O validador exige cada atom declarado no arquivo que o lê:
// a mesma chave é o mesmo estado, e o valor inicial tem de ser igual em todos.
import { atom, read, update } from 'claude-code'
import { appendEvent, type Config, type LiveEvent, type Mode } from '../core'

const eventsAtom = atom({ plugin: 'model-autoswitch', key: 'events' } as const, [] as LiveEvent[])
const modeAtom = atom({ plugin: 'model-autoswitch', key: 'mode' } as const, null as Mode | null)

/** Registra só o que foi observado; nunca texto de prompt. */
export async function emit($: any, evs: LiveEvent[]): Promise<void> {
  if (evs.length) await update($, eventsAtom, list => evs.reduce((l, ev) => appendEvent(l, ev), list))
}

/** Configuração em vigor: o modo escolhido em /autoswitch vale sobre o da configuração. */
export async function effective($: any, base: Config): Promise<Config> {
  const override = await read($, modeAtom)
  return override ? { ...base, mode: override } : base
}

/** Id sem o sufixo de janela (`claude-opus-4-6[1m]`). */
export const plainId = (id: string): string => id.replace(/\[.*\]$/, '')

/** Hora do motor (os testes a controlam). Sem ela, a do sistema: o relógio não pode derrubar o roteamento. */
export async function timeOf($: any): Promise<number> {
  try {
    return await $.clock.now()
  } catch {
    return Date.now()
  }
}
