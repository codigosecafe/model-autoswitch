// Painel lateral: recebe estado, desenha a aba aberta e devolve ações. Regra e custo ficam no core.
// Referência estudada: claude-code-filetree (MIT, (c) Kurt Buhler). Abrir no início fora do session.start, e não
// ocupar a conversa quando não há lugar ao lado, seguem o comportamento dele; nenhum código foi copiado.
import { atom, read, update } from 'claude-code'
import {
  LEVELS, POLICIES, emptyDay, initialState, needsBreakdown, normalizeState, tabBar, tabRows, ticks, TABS,
  type Breakdown, type Config, type DayLedger, type Level, type LiveEvent, type Mode, type Policy, type PriceTable, type Tab, type Tone,
} from '../core'
import { BUDGETS, setBudget, setMode, setPolicy } from './keepwarm'
import { efficiencyState, setLevel } from './efficiency'
import { outputView } from './output'
import { effective, timeOf } from './state'

export const PANE = 'autoswitch-live'
const PREFS = 'panel'
/** Células que cada aba soma ao nome no terminal: tecla, espaço e intervalo. */
const TAB_CELLS = 4
const TICK_MS = 30_000
/** Entre duas leituras da composição do contexto: ela muda a cada requisição, o painel não precisa. */
const DETAIL_MS = 15_000

type Prefs = { auto: boolean; compact: boolean; tab: Tab }
const DEFAULT_PREFS: Prefs = { auto: false, compact: false, tab: 'overview' }

const stateAtom = atom({ plugin: 'model-autoswitch', key: 'state' } as const, initialState())
const eventsAtom = atom({ plugin: 'model-autoswitch', key: 'events' } as const, [] as LiveEvent[])
const policyAtom = atom({ plugin: 'model-autoswitch', key: 'policy' } as const, null as Policy | null)
const dayAtom = atom({ plugin: 'model-autoswitch', key: 'day' } as const, emptyDay() as DayLedger)
const budgetAtom = atom({ plugin: 'model-autoswitch', key: 'budget' } as const, null as number | null)
/** Onde os botões gravam a política. */
const scopeAtom = atom({ plugin: 'model-autoswitch', key: 'scope' } as const, 'global' as 'global' | 'project')
const prefsAtom = atom({ plugin: 'model-autoswitch', key: 'prefs' } as const, null as Prefs | null)

const newDetail = () => ({ key: '', at: 0, busy: false, data: undefined as Breakdown | undefined })

/** Só o processo: nada disto precisa sobreviver a uma recarga. */
const live = {
  tick: null as { cancel: () => void } | null,
  /** O plugin abriu sozinho: some, em vez de tomar o lugar da conversa, quando não cabe ao lado. */
  unasked: false,
  /** A pessoa fechou na mão: não reabre sozinho neste processo, nem depois de `/clear`. */
  dismissed: false,
  detail: newDetail(),
  /** Uma leitura marcada por vez, para a composição mais nova no momento em que ela roda. */
  detailTimer: null as { cancel: () => void } | null,
  want: '',
}

function stopTick(): void {
  live.tick?.cancel()
  live.tick = null
}

async function loadPrefs($: any, base: Config): Promise<Prefs> {
  const raw = (await $.store.get(PREFS)) as Partial<Prefs> | undefined
  const prefs: Prefs = {
    auto: typeof raw?.auto === 'boolean' ? raw.auto : base.autoOpen === true,
    compact: raw?.compact === true,
    tab: (TABS as readonly unknown[]).includes(raw?.tab) ? (raw!.tab as Tab) : DEFAULT_PREFS.tab,
  }
  await update($, prefsAtom, () => prefs)
  return prefs
}

async function setPrefs($: any, change: Partial<Prefs>): Promise<void> {
  await update($, prefsAtom, p => ({ ...(p ?? DEFAULT_PREFS), ...change }))
  // Grava só o que a pessoa escolheu: o resto segue a configuração.
  const raw = await $.store.get(PREFS)
  await $.store.set(PREFS, { ...(raw && typeof raw === 'object' ? raw : {}), ...change })
}

export async function setAutoOpen($: any, base: Config, auto: boolean): Promise<void> {
  await loadPrefs($, base)
  await setPrefs($, { auto })
}

/** Abertura pedida pela pessoa: vale em qualquer largura. */
export async function openPane($: any): Promise<string> {
  live.unasked = false
  live.dismissed = false
  const r = await $.ui.open({ id: PANE, title: 'Autoswitch' })
  return r?.isPlaced === false
    ? `O painel ainda não cabe aqui (${r.reason ?? 'sem lugar'}). Ele aparece assim que houver espaço.`
    : 'Painel Autoswitch aberto.'
}

/** Começo da sessão ou conversa nova: sem foco e só se a pessoa ligou a abertura automática. */
export async function openAtStart($: any, base: Config): Promise<void> {
  live.detail = newDetail()
  const prefs = await loadPrefs($, base)
  if (!prefs.auto || live.dismissed) return
  const mine = (await $.ui.panes().catch(() => [])).find((p: { id: string }) => p.id === PANE)
  if (mine) return
  live.unasked = true
  await $.ui.open({ id: PANE, title: 'Autoswitch' })
}

/** Fechado, nada mais redesenha nem lê. */
export function onPaneClosed(origin: { kind: string }): void {
  stopTick()
  live.detailTimer?.cancel()
  live.detailTimer = null
  if (origin.kind === 'person') live.dismissed = true
}

async function loadDetail($: any): Promise<void> {
  const d = live.detail
  const key = live.want
  if (d.busy || d.key === key) return
  d.busy = true
  d.at = await timeOf($)
  try {
    const data = (await $.session.usage({ breakdown: 'summary' })).context.breakdown
    // `/clear` no meio da leitura troca `live.detail`: o resultado antigo não entra na conversa nova.
    Object.assign(d, { key, data })
    if (d === live.detail) $.ui.invalidate('ui.render')
  } finally {
    d.busy = false
  }
}

const COLOR: Record<Tone, { bold?: boolean; color?: string; dimColor?: boolean }> = {
  title: { bold: true, color: 'claude' }, info: { color: 'suggestion' }, strong: { bold: true }, faint: { dimColor: true }, good: { color: 'success' }, warn: { color: 'warning' }, bad: { color: 'error' },
}
const POLICY_LABEL: Record<Policy, string> = { off: 'Desligado', adaptive: 'Adaptativo (recomendado)', economic: 'Econômico', continuity: 'Continuidade' }
const LEVEL_LABEL: Record<Level, string> = { auto: 'Automático', compact: 'Compacto', balanced: 'Equilibrado', detailed: 'Detalhado', off: 'Desligado' }
const MODES: readonly [Mode, string][] = [['off', 'Desligado'], ['dry-run', 'Só avisa'], ['auto', 'Troca sozinho']]

export async function renderPane($: any, e: any, base: Config, prices: PriceTable, filterOutput: boolean): Promise<any> {
  const { Box, Text, Button } = $.ui.resolve(e)
  if (e.surface === 'terminal' && e.props.placement === 'inline' && live.unasked) {
    $.clock.after(0, () => { void $.ui.close({ id: PANE }).catch(() => undefined) })
    return <Box />
  }
  const seen = normalizeState(await read($, stateAtom))
  // Antes do primeiro prompt, e logo depois de um /model, o motor sabe mais do que o estado.
  const s = { ...seen, sessionModel: (await $.session.model().catch(() => null)) ?? seen.sessionModel }
  const cfg = await effective($, base)
  const now = await timeOf($)
  const prefs = (await read($, prefsAtom)) ?? DEFAULT_PREFS
  const policy = (await read($, policyAtom)) ?? base.autoKeepwarm ?? 'off'
  const { tab } = prefs

  stopTick()
  if (ticks(tab, s, now)) live.tick = $.clock.after(TICK_MS, () => { live.tick = null; $.ui.invalidate('ui.render') })
  if (needsBreakdown(tab)) {
    const key = `${s.turns}:${s.last?.context ?? 0}`
    live.want = key
    if (live.detail.key !== key && !live.detail.busy && !live.detailTimer) {
      live.detailTimer = $.clock.after(Math.max(0, live.detail.at + DETAIL_MS - now), () => {
        live.detailTimer = null
        void loadDetail($).catch(() => undefined)
      })
    }
  }

  // Fora do terminal os botões quebram de linha sozinhos; nele, a barra tem de caber em uma.
  const bar = tabBar(tab, e.surface === 'terminal' ? (e.props.bodyColumns ?? 60) : Infinity, TAB_CELLS)
  const rows = tabRows(tab, {
    s, cfg, events: await read($, eventsAtom), view: { now, policy, prices, day: await read($, dayAtom) },
    breakdown: live.detail.data, rows: e.props.scroll?.bodyRows ?? 40, compact: prefs.compact,
    efficiency: await efficiencyState($, base),
    output: tab === 'tools' ? await outputView($, filterOutput, cfg.mode) : undefined,
  })
  const go = (to: Tab) => setPrefs($, { tab: to })
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        {bar.kind === 'pager'
          ? [
              <Button key="tab-prev" plain hotkey="p" label="‹" onPress={() => go(bar.prev)} />,
              <Text bold>{bar.label}</Text>,
              <Button key="tab-next" plain hotkey="n" label="›" onPress={() => go(bar.next)} />,
            ]
          : bar.tabs.map((t, i) => (
              <Button key={`tab-${t.id}`} plain hotkey={String(i + 1)} label={t.label} dimColor={t.id !== tab} variant={t.id === tab ? 'primary' : 'secondary'} onPress={() => go(t.id)} />
            ))}
      </Box>
      <Text> </Text>
      {rows.map(r => r.parts
        ? <Text>{r.parts.map(p => <Text {...COLOR[p.tone]}>{p.text}</Text>)}</Text>
        : <Text dimColor={r.dim} {...(r.tone ? COLOR[r.tone] : {})}>{r.text || ' '}</Text>)}
      {tab === 'settings' ? await settingsControls($, e, base, prices, cfg.mode, policy, prefs) : null}
    </Box>
  )
}

/** Botões da aba Settings. Cada um chama a mesma função que o comando /autoswitch. */
async function settingsControls($: any, e: any, base: Config, prices: PriceTable, mode: Mode, policy: Policy, prefs: Prefs): Promise<any> {
  const { Box, Text, Button } = $.ui.resolve(e)
  const scope = await read($, scopeAtom)
  const budget = await read($, budgetAtom)
  const { wanted } = await efficiencyState($, base)
  const mark = (on: boolean, label: string) => `${on ? '● ' : ''}${label}`
  return (
    <Box flexDirection="column">
      <Text> </Text>
      <Text {...COLOR.title}>AUTOSWITCH (esta sessão)</Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        {MODES.map(([m, label]) => <Button key={`mode-${m}`} label={mark(m === mode, label)} onPress={() => setMode($, base, prices, m)} />)}
      </Box>
      <Text> </Text>
      <Text {...COLOR.title}>RESPOSTAS (esta conversa)</Text>
      <Text dimColor>{mode === 'auto' ? 'mudança vale no próximo prompt' : 'só vale no modo Troca sozinho'}</Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        {LEVELS.map(l => <Button key={`level-${l}`} label={mark(l === wanted, LEVEL_LABEL[l])} onPress={() => setLevel($, l)} />)}
        <Button key="level-inherit" label="usar a configuração" onPress={() => setLevel($, null)} />
      </Box>
      <Text> </Text>
      <Text {...COLOR.title}>{`AUTOKEEPWARM (${scope === 'global' ? 'todas as sessões' : 'só este projeto'})`}</Text>
      <Text dimColor>gasta tokens para manter o cache nas pausas, só quando compensa</Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        {POLICIES.map(p => (
          <Button key={`keepwarm-${p}`} label={mark(p === policy, POLICY_LABEL[p])} onPress={async () => { await setPolicy($, base, prices, p, await read($, scopeAtom)) }} />
        ))}
      </Box>
      <Button key="keepwarm-scope" label={scope === 'global' ? 'aplicar só a este projeto' : 'aplicar a todas as sessões'} onPress={() => update($, scopeAtom, s => (s === 'global' ? 'project' : 'global'))} />
      {scope === 'project' ? <Button key="keepwarm-inherit" label="usar a preferência global aqui" onPress={async () => { await setPolicy($, base, prices, null, 'project') }} /> : null}
      <Text> </Text>
      <Text {...COLOR.title}>ORÇAMENTO DIÁRIO DE PINGS (preço de lista)</Text>
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        {BUDGETS.map(b => <Button key={`budget-${b}`} label={mark((budget ?? base.keepwarmDailyUsd ?? 0) === b, b === 0 ? 'automático' : `US$ ${b}`)} onPress={() => setBudget($, base, prices, b)} />)}
      </Box>
      <Text> </Text>
      <Text {...COLOR.title}>PAINEL</Text>
      <Button key="panel-auto" label={mark(prefs.auto, 'abrir sozinho em toda sessão')} onPress={() => setPrefs($, { auto: !prefs.auto })} />
      <Button key="panel-compact" label={mark(prefs.compact, 'compacto, sem explicações')} onPress={() => setPrefs($, { compact: !prefs.compact })} />
    </Box>
  )
}
