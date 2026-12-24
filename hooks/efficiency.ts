// Response Efficiency no Claude Code: seção fixa no system prompt, aviso único de ciclo e andamento para o painel.
// Nenhuma chamada auxiliar ao modelo e nada reinjetado a cada prompt.
import { atom, read, update } from 'claude-code'
import {
  GUIDE_ID, activeLevel, callKey, cycleNote, emptyWork, forgetCalls, guideNotice, guideText, guideTokens, isDenial, isTracked, latchGuide, memoize, observeCall, stepsFrom,
  priceAt, type Config, type CycleKind, type Guide, type Level, type Memo, type PriceTable, type Tier, type Work,
} from '../core'
import { effective } from './state'

const workAtom = atom({ plugin: 'model-autoswitch', key: 'work' } as const, emptyWork() as Work)
const guideAtom = atom({ plugin: 'model-autoswitch', key: 'guide' } as const, null as Guide | null)
const levelAtom = atom({ plugin: 'model-autoswitch', key: 'level' } as const, null as Level | null)

/** Nível pedido: o do comando nesta sessão, senão o da configuração. */
export async function wantedLevel($: any, base: Config): Promise<Level> {
  return (await read($, levelAtom)) ?? base.responseEfficiency ?? 'auto'
}

async function levelNow($: any, base: Config): Promise<Level> {
  return activeLevel((await effective($, base)).mode, await wantedLevel($, base))
}

export async function setLevel($: any, level: Level | null): Promise<void> {
  await update($, levelAtom, () => level)
  await saveMemo($).catch(() => undefined)
}

const MEMO = 'guides'
async function saveMemo($: any): Promise<void> {
  const guide = await read($, guideAtom)
  if (!guide) return
  const id: string = await $.session.id()
  await $.store.set(MEMO, memoize(((await $.store.get(MEMO)) ?? {}) as Memo, id, { guide, level: await read($, levelAtom) }))
}

/**
 * O motor grava o system prompt na primeira requisição e o repete numa retomada, mesmo que a configuração tenha mudado.
 * Sem registro e já com respostas, a conversa começou sem a política.
 */
async function restoreGuide($: any): Promise<void> {
  if (await read($, guideAtom)) return
  try {
    const id: string = await $.session.id()
    const past = (((await $.store.get(MEMO)) ?? {}) as Memo)[id]
    const rows = past ? [] : await $.session.messages({ as: 'api' })
    const guide = past?.guide ?? (Array.isArray(rows) && rows.some((m: any) => m.role === 'assistant') ? { section: 'off' as const, said: 'off' as const, stale: false } : null)
    if (guide) await update($, guideAtom, (g: Guide | null) => g ?? guide)
    if (past?.level) await update($, levelAtom, (l: Level | null) => l ?? past.level)
  } catch { /* conversa tratada como nova */ }
}

export async function efficiencyState($: any, base: Config): Promise<{ wanted: Level; guide: Guide | null; work: Work }> {
  return { wanted: await wantedLevel($, base), guide: await read($, guideAtom), work: { ...emptyWork(), ...(await read($, workAtom)) } }
}

/** Acrescenta a política ao fim do system prompt. O nível fica o da primeira requisição da conversa. */
export async function composeGuide($: any, base: Config, e: any, out: any): Promise<any> {
  try {
    // Estilo de saída escolhido é preferência explícita da pessoa.
    if (e.outputStyle || e.traits?.includes('bare') || out.sections.some((s: any) => s.id === GUIDE_ID)) return out
    await restoreGuide($)
    const wanted = await levelNow($, base)
    const before = await read($, guideAtom)
    let guide = latchGuide(before, wanted)
    // `/context` só mede: não fixa nada.
    if (guide !== before && !e.traits?.includes('analysis')) {
      await update($, guideAtom, (g: Guide | null) => (guide = latchGuide(g, wanted)))
      await saveMemo($).catch(() => undefined)
    }
    const text = guideText(guide.section)
    return text ? { ...out, sections: [...out.sections, { id: GUIDE_ID, text, scope: 'session' }] } : out
  } catch {
    return out
  }
}

/** Texto a anexar a este prompt quando o nível mudou no meio da conversa; senão null. */
export async function takeNotice($: any, base: Config): Promise<string | null> {
  try {
    await restoreGuide($)
    const wanted = await levelNow($, base)
    let notice: string | null = null
    if (guideNotice(await read($, guideAtom), wanted) === null) return null
    await update($, guideAtom, (g: Guide | null) => {
      notice = guideNotice(g, wanted)
      return g && notice !== null ? { ...g, said: wanted } : g
    })
    await saveMemo($).catch(() => undefined)
    return notice
  } catch {
    return null
  }
}

/** Prompt novo: um bloqueio antigo já foi visto pela pessoa. */
export async function clearBlock($: any): Promise<void> {
  if ((await read($, workAtom)).block) await update($, workAtom, (w: Work) => ({ ...w, block: null }))
}

/** Compactou: os resultados saíram da conversa, e o system prompt pode ser refeito sem custo extra. */
export async function onCompacted($: any): Promise<void> {
  await update($, workAtom, (w: Work) => forgetCalls({ ...emptyWork(), ...w }))
  await update($, guideAtom, (g: Guide | null) => (g ? { ...g, stale: true } : g))
}

/** Recebe o resultado pronto e devolve o mesmo, ou com um aviso anexado. Nunca lança, nega nem repete a chamada. */
export async function watchCall($: any, base: Config, e: any, out: any): Promise<any> {
  try {
    const mode = (await effective($, base)).mode
    if (mode === 'off' || !out) return out
    if (!isTracked(e.tool)) {
      if (e.agentId || out.deny || out.isError) return out
      if (stepsFrom([], e, out.result) !== null) await update($, workAtom, (w: Work) => ({ ...emptyWork(), ...w, steps: stepsFrom(w.steps ?? [], e, out.result) ?? w.steps }))
      return out
    }
    const text = typeof out.text === 'string' ? out.text : JSON.stringify(out.result ?? '')
    const seen = { key: callKey(e), tool: e.tool, text, failed: out.isError === true, denied: typeof out.deny === 'string' || (out.isError === true && isDenial(text)), readOnly: out.isReadOnly === true }
    // Aviso é parte da política: segue o nível e o modo auto.
    const tells = (await levelNow($, base)) !== 'off'
    let cycle: CycleKind | null = null
    await update($, workAtom, (w: Work) => {
      const r = observeCall({ ...emptyWork(), ...w }, seen)
      cycle = r.cycle
      return cycle && tells ? { ...r.work, notes: r.work.notes + 1 } : r.work
    })
    return cycle && tells ? { ...out, context: [...(out.context ?? []), cycleNote(cycle)] } : out
  } catch {
    return out
  }
}

/** Custo estimado de carregar a política nesta requisição: leitura do cache, ou escrita quando nada foi lido. */
export async function chargeGuide($: any, tier: Tier, context: number, read_: number, prices: PriceTable): Promise<void> {
  const guide = await read($, guideAtom)
  if (!guide || guide.section === 'off') return
  const p = priceAt(tier, context, prices)
  const usd = (guideTokens(guide.section) * (read_ > 0 ? p.cacheRead : p.cacheWrite1h)) / 1e6
  await update($, workAtom, (w: Work) => ({ ...emptyWork(), ...w, guideUsd: (w.guideUsd ?? 0) + usd }))
}
