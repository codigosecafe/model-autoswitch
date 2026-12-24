// Modelo de apresentação do painel: só lê estado e eventos já registrados pelo motor.
// Puro: não sabe de Claude Code nem de UI, e não calcula custo (isso é de cost.ts e cache.ts).
// O que não foi medido sai como "indisponível", nunca zero.
import { TIERS, type Config, type SwitchRecord, type State, type Tier } from './types'
import { cacheCosts, cacheStatus, expiryOf, type DayLedger, type Policy } from './cache'
import { keepNetUsd, overheadUsd, pluginSavedUsd, savedUsd, savingsByStrategy } from './cost'
import { contextHealth, type Breakdown } from './health'
import { pricesForModel, type PriceTable } from './pricing'
import { tierOf } from './decide'
import { callRows, efficiencyRows, workRows, type Guide, type Level, type Work } from './efficiency'
import { speech } from './voice'
import { savePercent, type EventType, type LiveEvent } from './live'

export const TABS = ['overview', 'routing', 'cache', 'context', 'tools', 'finops', 'settings'] as const
export type Tab = (typeof TABS)[number]
const TAB_NAMES: Record<Tab, readonly [string, string]> = {
  overview: ['Overview', 'Over'], routing: ['Routing', 'Rout'], cache: ['Cache', 'Cach'], context: ['Context', 'Ctx'],
  tools: ['Tools', 'Tool'], finops: ['FinOps', 'Fin'], settings: ['Settings', 'Set'],
}

export type TabBar = { kind: 'full' | 'short'; tabs: { id: Tab; label: string }[] } | { kind: 'pager'; prev: Tab; next: Tab; label: string }

/** Abas que cabem na largura: nomes inteiros em uma linha, curtos em até duas ou uma por vez. `chrome` são as células que cada botão soma. */
export function tabBar(active: Tab, columns: number, chrome: number): TabBar {
  // Na quebra, cada linha pode perder até uma aba curta de espaço.
  for (const [kind, i, room] of [['full', 0, columns], ['short', 1, 2 * (columns - 4 - chrome)]] as const) {
    const tabs = TABS.map(id => ({ id, label: TAB_NAMES[id][i] }))
    if (tabs.reduce((n, t) => n + t.label.length + chrome, 0) <= room) return { kind, tabs }
  }
  const at = TABS.indexOf(active)
  const n = TABS.length
  return { kind: 'pager', prev: TABS[(at + n - 1) % n]!, next: TABS[(at + 1) % n]!, label: `${TAB_NAMES[active][0]} ${at + 1}/${n}` }
}

export type CacheView = { now: number; policy: Policy; prices: PriceTable; day?: DayLedger }

export type PanelInput = {
  s: State
  cfg: Config
  events: readonly LiveEvent[]
  view: CacheView
  /** Composição do contexto; ausente enquanto não foi lida. */
  breakdown?: Breakdown
  /** Seção da redução de saída de comandos, já montada por `core/output`. */
  output?: readonly PanelRow[]
  /** Andamento, chamadas e política de respostas. */
  efficiency?: { wanted: Level; guide: Guide | null; work: Work }
  /** Linhas visíveis: limita listas longas. */
  rows: number
  /** Esconde explicações secundárias. */
  compact?: boolean
}

export type Tone = 'title' | 'good' | 'warn' | 'bad' | 'info' | 'strong' | 'faint'
/** `parts` pinta trechos da linha; `text` é sempre a linha inteira. */
export type PanelRow = { text: string; dim?: boolean; tone?: Tone; parts?: { text: string; tone: Tone }[] }

const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`
const usd = (x: number): string => Math.abs(x) > 0 && Math.abs(x) < 0.1 ? fine(x) : `US$ ${x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)}`
const tokens = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace('.', ',')} mi` : n >= 1000 ? `${Math.round(n / 1000)} mil` : String(n))
const span = (ms: number): string => (ms < 60_000 ? 'menos de 1 min' : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${Math.floor(ms / 3_600_000)} h ${Math.round((ms % 3_600_000) / 60_000)} min`)
const fine = (x: number): string => `US$ ${x <= -0.0005 ? '−' : ''}${Math.abs(x).toFixed(3)}`
const clock = (at: number): string => new Date(at).toTimeString().slice(0, 8)

const LABEL: Record<EventType, string> = {
  MODEL_RECOMMENDED: 'recomendou',
  MODEL_SWITCH_REQUESTED: 'pediu troca',
  MODEL_SWITCH_CONFIRMED: 'troca confirmada',
  MODEL_SWITCH_FAILED: 'troca falhou',
  MODEL_RETAINED: 'manteve',
  MANUAL_OVERRIDE: 'você trocou',
  CACHE_PROTECTED: 'cache protegido',
  CONTEXT_WARNING: 'contexto alto',
  CONTEXT_COMPACTED: 'compactado',
  CLASSIFICATION_COMPLETED: 'classificou',
  SAVINGS_UPDATED: 'economia',
  CACHE_PING: 'manteve o cache',
  CACHE_PING_SKIPPED: 'evitou ping',
  CACHE_PING_FAILED: 'ping falhou',
  CACHE_RECOVERED: 'reescrita evitada',
  CACHE_POLICY: 'política de cache',
  COLD_SEND: 'envio a frio',
}

const STATUS = { warm: 'quente', cold: 'nada em cache', expired: 'expirado', unknown: 'desconhecido' } as const
const POLICY_NAME: Record<Policy, string> = { off: 'inativo', adaptive: 'ativo, adaptativo', economic: 'ativo, econômico', continuity: 'ativo, continuidade' }
const STRATEGY: Record<State['keep']['strategy'], string> = {
  KEEP: 'nada a fazer', KEEPWARM: 'manter com ping', EXPIRE: 'deixar expirar', SWITCH: 'trocar de modelo', COMPACT: 'compactar antes da pausa', RENEW: 'começar conversa nova',
}

/** Cache Intelligence: estado observado por modelo, próxima ação da manutenção e o que ela custou e evitou. */
export function cacheRows(s: State, v: CacheView): PanelRow[] {
  const k = s.keep
  const rows: PanelRow[] = [{ text: 'CACHE (estimado pela última resposta de cada modelo)', tone: 'title' }]
  const seen = TIERS.filter(t => s.caches[t])
  if (!seen.length) rows.push({ text: '  estado: desconhecido até a próxima resposta' })
  for (const t of seen) {
    const e = s.caches[t]!
    const status = cacheStatus(e, v.now)
    const c = cacheCosts(e.tokens, t, e.ttl, pricesForModel(e.model, t, v.prices))
    rows.push(
      { text: `  ${t}: ${STATUS[status]}${status === 'warm' ? `, expira em ${span(expiryOf(e) - v.now)}` : ''} · TTL ${e.ttl === '1h' ? '1 h' : '5 min'}`, tone: status === 'warm' ? 'good' : status === 'expired' ? 'warn' : undefined },
      { text: `    ${tokens(e.tokens)} tokens · reconstruir custa ${fine(c.rewrite)}`, dim: true },
    )
  }
  rows.push(
    { text: `  trocas: ${s.warmSwitches} com cache reaproveitado, ${s.coldSwitches} com reescrita` },
    { text: '  preaquecimentos: 0 (só antecipam a escrita e custam mais uma leitura)', dim: true },
    { text: `  AutoKeepwarm: ${POLICY_NAME[v.policy]}` },
  )
  if (v.policy !== 'off') {
    rows.push(
      { text: `  próxima ação: ${STRATEGY[k.strategy]}${k.nextAt !== null && k.nextAt > v.now ? `, avaliação em ${span(k.nextAt - v.now)}` : ''}` },
      { text: `  motivo: ${k.reason}`, dim: true },
      { text: `  próximo ping: ${k.pingUsd === null ? 'n/d' : fine(k.pingUsd)} · orçamento restante: ${k.budgetLeft === null ? 'n/d' : fine(k.budgetLeft)}` },
    )
  }
  rows.push(
    { text: `  pings: ${k.pings} feitos, ${k.skipped} evitados · ${tokens(k.tokens)} tokens · ${fine(k.usd)}` },
    { text: `  economia líquida: ${fine(keepNetUsd(s))} (só retomadas comprovadas)` },
  )
  if (v.day) rows.push({ text: `  hoje, todas as sessões: ${v.day.pings} pings, ${fine(v.day.keepUsd)} gastos, ${fine(v.day.avoidedUsd)} evitados`, dim: true })
  return rows
}

/** A mesma seção em texto, para /autoswitch cache. */
export const keepText = (s: State, policy: Policy, day: DayLedger, now: number, prices: PriceTable): string =>
  cacheRows(s, { now, policy, prices, day }).map(r => r.text).join('\n')

// ---------------------------------------------------------------- abas

const rich = (...parts: [string, Tone][]): PanelRow => ({ text: parts.map(p => p[0]).join(''), parts: parts.map(([text, tone]) => ({ text, tone })) })
const title = (text: string): PanelRow => ({ text, tone: 'title' })
const note = (text: string): PanelRow => ({ text: `  ${text}`, dim: true })
const line = (text: string, tone?: Tone): PanelRow => ({ text: `  ${text}`, tone })
const GAP: PanelRow = { text: '' }
const signed = (x: number): Tone | undefined => (x > 0.0005 ? 'good' : x < -0.0005 ? 'bad' : undefined)

/** Os motivos da política são códigos em inglês, usados também nos testes: aqui viram frase. */
const WHY: [RegExp, string][] = [
  [/classified simple/g, 'pedido simples'], [/classified standard/g, 'pedido comum'], [/classified hard/g, 'pedido difícil'],
  [/depends on the conversation/g, 'depende da conversa'], [/classifier unavailable/g, 'classificador sem resposta'],
  [/\+ rework escalation/g, '+ retrabalho repetido'], [/\(context (\d+)k too big for haiku: sonnet floor\)/g, '(contexto de $1 mil: piso no sonnet)'],
  [/: already on (\w+)/g, ', já no $1'], [/manual \/model respected/g, 'você escolheu o modelo'], [/^cooldown$/g, 'intervalo mínimo entre trocas'],
  [/context (\d+)k warm: switch not worth it/g, 'trocar reescreveria $1 mil tokens e não compensa'], [/context (\d+)k cold: switch not worth it/g, 'a troca não compensa'],
  [/continuation: same task/g, 'continua a mesma tarefa'], [/hard reasoning keyword/g, 'pedido de raciocínio difícil'], [/stack trace/g, 'erro com pilha de chamadas'],
  [/high risk operation/g, 'operação de alto risco'], [/; opus not approved/g, '; Opus não confirmado'], [/default tier/g, 'modelo padrão'], [/simple request/g, 'pedido simples'],
]
export const why = (reason: string): string => WHY.reduce((t, [from, to]) => t.replace(from, to), reason)

const move = (ev: Pick<LiveEvent, 'from' | 'tier'>): string => (ev.from && ev.tier && ev.from !== ev.tier ? `${ev.from} → ${ev.tier}` : (ev.tier ?? ''))
/** Recomendação que difere do modelo em uso; igual, não é notícia. */
const advice = (s: State): Tier | null => (s.recommended && s.recommended !== (s.route ?? tierOf(s.sessionModel ?? undefined)) ? s.recommended : null)
const pct = (x: number | null): string => (x === null ? 'indisponível' : `${Math.round(x * 100)}%`)

function gauge(share: number, cells = 16): string {
  const on = Math.max(0, Math.min(cells, Math.round(share * cells)))
  return '█'.repeat(on) + '░'.repeat(cells - on)
}
const SPARK = '▁▂▃▄▅▆▇█'
const spark = (xs: readonly number[]): string => {
  const top = Math.max(...xs, 1)
  return xs.map(x => SPARK[Math.min(7, Math.floor((x / top) * 7.999))]).join('')
}

function switchRows(r: SwitchRecord | null): PanelRow[] {
  // Sem requisição anterior não há custo de troca a mostrar; a decisão já foi contada na fala.
  if (!r) return []
  return [
    line(`última troca: ${clock(r.at)} ${r.from} → ${r.to}`),
    note(`motivo: ${why(r.reason)}`),
    line(r.recacheUsd > 0.0005 ? `cache: reescreveu ${tokens(r.write)} tokens, ${fine(r.recacheUsd)} a mais` : `cache: reaproveitou ${tokens(r.read)} tokens`, r.recacheUsd > 0.0005 ? 'warn' : 'good'),
  ]
}

function windowRow(s: State): PanelRow {
  if (!s.last || !s.window) return line('contexto: indisponível até a próxima resposta')
  const share = s.last.context / s.window
  return line(`contexto: ${gauge(share)} ${Math.round(share * 100)}% (${tokens(s.last.context)})`, share > 0.8 ? 'bad' : share > 0.6 ? 'warn' : undefined)
}

const STRATEGY_NAME = { routing: 'troca de modelo', classifier: 'classificador', cacheAvoided: 'reescritas de cache evitadas', cachePings: 'pings de cache' } as const

/** A mais nova sem hora; as anteriores com ela. Em painel baixo, só a mais nova. */
const talk = ({ s, cfg, events, rows }: PanelInput): PanelRow[] =>
  speech(s, cfg, events, rows < 20 ? 1 : 3).map((x, i) => line(`${i === 0 || x.at === null ? '⚡' : clock(x.at).slice(0, 5)} ${x.text}`, 'warn'))

const MODEL: Record<Tier, string> = { haiku: 'Haiku', sonnet: 'Sonnet', opus: 'Opus' }
/** Barra primeiro e texto depois: alinha também onde a letra não é de largura fixa. */
const meter = (share: number, tone: Tone, value: string, label: string): PanelRow =>
  rich(['  ' + gauge(share), tone], [` ${value} `, 'strong'], [label, 'faint'])

function overview(input: PanelInput): PanelRow[] {
  const { s, cfg, breakdown, efficiency } = input
  const net = pluginSavedUsd(s)
  const without = s.costUsd + overheadUsd(s) + net
  const share = savePercent(net, s.sessionUsd + s.keep.avoidedUsd)
  const top = Math.max(without, s.costUsd + overheadUsd(s), 1e-9)
  const by = savingsByStrategy(s)
  const best = by.routing >= by.cacheAvoided + by.cachePings ? (['routing', by.routing] as const) : (['cacheAvoided', by.cacheAvoided + by.cachePings] as const)
  const chosen = tierOf(s.sessionModel ?? undefined)
  const active = s.route ?? chosen
  const window = s.last && s.window ? s.last.context / s.window : null
  const cached = s.last?.cache ?? null
  const turns = Math.max(1, ...TIERS.map(t => s.turnsByTier[t]))
  const tips = contextHealth(breakdown)?.tips ?? []
  return [
    rich(['AUTOSWITCH', 'title'], [` · ${cfg.mode.toUpperCase()}`, cfg.mode === 'auto' ? 'good' : cfg.mode === 'off' ? 'bad' : 'warn']),
    rich(['  ● ', 'title'], [active ? MODEL[active] : (s.sessionModel ?? 'modelo indisponível'), 'strong'], [s.route && chosen ? ` no lugar do ${MODEL[chosen]}` : s.sessionModel ? ' · sua escolha' : '', 'faint']),
    ...(advice(s) ? [line(`recomendado: ${advice(s)}`, 'warn')] : []),
    GAP,
    ...talk(input),
    ...(efficiency ? [GAP, ...workRows(efficiency.work)] : []),
    GAP,
    title('ECONOMIA'),
    ...(s.turns === 0 ? [line('aparece depois da primeira resposta')] : [
      rich([`  ${usd(net)}`, signed(net) ?? 'strong'], [Math.abs(net) < 0.0005 ? ' sem diferença até aqui' : net > 0 ? ` a menos${share === null ? '' : ` (${Math.round(share)}%)`}` : ` a mais${share === null ? '' : ` (${Math.round(-share)}%)`}`, 'faint']),
      meter((s.costUsd + overheadUsd(s)) / top, net < -0.0005 ? 'bad' : 'good', usd(s.costUsd + overheadUsd(s)), `com o plugin, em ${many(s.turns, 'turno', 'turnos')}`),
      meter(without / top, 'faint', usd(without), 'sem o plugin'),
      ...(best[1] > 0.0005 ? [note(`o que mais ajudou: ${STRATEGY_NAME[best[0]]}, ${fine(best[1])}`)] : []),
      note(`preço de lista, não é fatura · o plugin gastou ${fine(overheadUsd(s))}`),
    ]),
    GAP,
    title('CONTEXTO E CACHE'),
    ...(window === null ? [line('contexto: indisponível até a próxima resposta')] : [meter(window, window > 0.8 ? 'bad' : window > 0.6 ? 'warn' : 'info', `${Math.round(window * 100)}%`, `da janela, ${tokens(s.last!.context)} tokens`)]),
    ...(cached === null ? [] : [meter(cached, cached < 0.5 ? 'warn' : 'good', pct(cached), 'lido do cache na última requisição')]),
    ...tips.slice(0, 1).map(t => note(`dica: ${t}`)),
    ...(s.turns === 0 ? [] : [GAP, title('TURNOS POR MODELO'), ...TIERS.map(t => meter(s.turnsByTier[t] / turns, 'title', String(s.turnsByTier[t]), MODEL[t]))]),
    ...(s.lastSwitch ? [GAP, title('ÚLTIMA TROCA'), ...switchRows(s.lastSwitch)] : []),
  ]
}

const DECISIONS: readonly EventType[] = [
  'MODEL_RECOMMENDED', 'MODEL_SWITCH_REQUESTED', 'MODEL_SWITCH_CONFIRMED', 'MODEL_SWITCH_FAILED', 'MODEL_RETAINED', 'MANUAL_OVERRIDE',
]

function routing({ s, events, rows, compact }: PanelInput): PanelRow[] {
  const t = s.tally
  const last = events.filter(e => DECISIONS.includes(e.type) && e.type !== 'MODEL_SWITCH_CONFIRMED').at(-1)
  const list = events.filter(e => DECISIONS.includes(e.type)).slice(-Math.max(4, Math.min(30, Math.floor((rows - 14) / (compact ? 1 : 2))))).reverse()
  return [
    title('DECISÃO ATUAL'),
    line(`em uso: ${s.last?.tier ?? s.sessionModel ?? 'indisponível'}`),
    line(`recomendado: ${advice(s) ?? 'igual ao em uso'}`, advice(s) ? 'warn' : undefined),
    line(`por quê: ${last ? why(last.reason) : 'nenhum prompt avaliado ainda'}`),
    note('confiança: o classificador não informa'),
    GAP,
    title('NESTA SESSÃO'),
    line(`subiu ${t.up} · desceu ${t.down} · segurou ${t.held}`),
    line(`só recomendou (dry-run): ${t.advised}`),
    line(`turnos: haiku ${s.turnsByTier.haiku} · sonnet ${s.turnsByTier.sonnet} · opus ${s.turnsByTier.opus}`),
    GAP,
    title('HISTÓRICO (mais novo primeiro)'),
    ...(list.length ? list.flatMap(e => [
      line(`${clock(e.at)} ${LABEL[e.type]} ${move(e)}`.trimEnd(), e.type === 'MODEL_SWITCH_FAILED' ? 'bad' : undefined),
      ...(compact ? [] : [note(`  ${why(e.reason)}`)]),
    ]) : [note('nada ainda')]),
  ]
}

function cache({ s, view }: PanelInput): PanelRow[] {
  const all = s.tally.read + s.tally.write + s.tally.input
  return [
    ...cacheRows(s, view),
    GAP,
    title('TOKENS DE ENTRADA NESTA SESSÃO'),
    line(`lidos do cache: ${tokens(s.tally.read)}${all ? ` (${Math.round((100 * s.tally.read) / all)}%)` : ''}`),
    line(`escritos no cache: ${tokens(s.tally.write)}`),
    line(`fora do cache: ${tokens(s.tally.input)}`),
    ...(s.lastSwitch ? [GAP, title('IMPACTO DA ÚLTIMA TROCA'), ...switchRows(s.lastSwitch)] : []),
  ]
}

function context({ s, breakdown, cfg, rows }: PanelInput): PanelRow[] {
  const h = contextHealth(breakdown)
  const grown = s.trail.length > 1 ? s.trail.at(-1)! - s.trail.at(-2)! : null
  const limit = breakdown?.isAutoCompactEnabled ? breakdown.autoCompactThreshold : undefined
  return [
    title('USO DA JANELA'),
    windowRow(s),
    ...(s.trail.length > 1 ? [line(`por turno: ${spark(s.trail)}`), line(`último turno: ${grown! < 0 ? '−' : '+'}${tokens(Math.abs(grown!))} tokens`)] : []),
    ...(limit ? [line(`compacta sozinho em: ${tokens(limit)} tokens`)] : []),
    line(`compactações: ${s.tally.compactions}`),
    note('checkpoints: o Claude Code não oferece a plugins'),
    GAP,
    title('O QUE É ENVIADO (estimado)'),
    ...(h ? h.rows.slice(0, Math.max(4, rows - 18)).map(r => line(`${String(r.pct).padStart(2)}% ${r.name}: ${tokens(r.tokens)}`)) : [line('lendo a composição...')]),
    ...(h ? [line(`memória permanente: ${tokens(h.memory)} tokens em toda requisição`)] : []),
    GAP,
    title('DESPERDÍCIOS'),
    ...(h?.tips.map(t => line(t, 'warn')) ?? []),
    ...(s.last && s.last.context > cfg.contextLimit ? [line(`contexto acima do seu limite (${tokens(cfg.contextLimit)})`, 'warn')] : []),
    ...(h && !h.tips.length && !(s.last && s.last.context > cfg.contextLimit) ? [line('nenhum identificado', 'good')] : []),
  ]
}

function tools({ s, cfg, breakdown, rows, output = [], efficiency }: PanelInput): PanelRow[] {
  const by = breakdown?.messageBreakdown?.toolCallsByType
  const heavy = [...(by ?? [])].map(t => ({ name: t.name, all: t.callTokens + t.resultTokens })).sort((a, b) => b.all - a.all).slice(0, Math.max(4, rows - 16 - output.length - (efficiency ? 9 : 0)))
  return [
    title('FERRAMENTAS QUE MAIS OCUPAM O CONTEXTO'),
    ...(by ? (heavy.length ? heavy.map(t => line(`${t.name}: ${tokens(t.all)} tokens`)) : [note('nenhuma chamada nesta conversa')]) : [line(breakdown ? 'indisponível nesta sessão' : 'lendo a composição...')]),
    note('estimativa do Claude Code, só do que ainda está na conversa'),
    GAP,
    ...(efficiency ? [...callRows(efficiency.work), GAP] : []),
    ...(output.length ? [...output, GAP] : []),
    title('RELEITURAS DE ARQUIVO'),
    line(`filtro de releituras: ${cfg.dedupeReads ? 'ligado' : 'desligado'} (opção dedupeReads)`),
    line(`releituras evitadas: ${s.tally.stubs}`),
    line(`tokens evitados: cerca de ${tokens(s.tally.stubTokens)}`),
    GAP,
    title('FALLBACKS'),
    line(`rota que falhou: ${s.tally.fallbacks}`, s.tally.fallbacks ? 'warn' : undefined),
  ]
}

function finops({ s, cfg, view, efficiency }: PanelInput): PanelRow[] {
  const by = savingsByStrategy(s)
  const net = pluginSavedUsd(s)
  const t = s.tally
  return [
    title('CUSTO EQUIVALENTE (preço de lista)'),
    line(`requisições principais: ${usd(s.costUsd)}`),
    line(`sessão sem otimizações: ${usd(s.sessionUsd + s.keep.avoidedUsd)}`),
    line(`tudo em ${cfg.baselineTier}: ${usd(s.baselineUsd + s.keep.avoidedUsd)}`),
    ...TIERS.map(tier => line(`${tier}: ${fine(s.costByTier[tier])}`)),
    line(`subagentes à parte: ${tokens(s.agentTokens)} tokens · ${fine(s.agentUsd)}`),
    ...(s.unpriced || s.unknownClassifications ? [note(`parcial · sem preço: ${s.unpriced} passos, ${s.unknownClassifications} classificações`)] : []),
    note('em assinatura, é equivalente e não cobrança'),
    GAP,
    title('ECONOMIA POR ESTRATÉGIA'),
    ...(Object.keys(by) as (keyof typeof by)[]).map(k => line(`${STRATEGY_NAME[k]}: ${fine(by[k])}`, signed(by[k]))),
    line(`líquido: ${fine(net)}`, signed(net)),
    note(`contra tudo em ${cfg.baselineTier}: ${usd(savedUsd(s))}, inclui a sua escolha de modelo`),
    ...(t.stubs ? [note(`releituras evitadas: ${tokens(t.stubTokens)} tokens, sem valor em US$`)] : []),
    GAP,
    title('GASTO DO PLUGIN'),
    line(`classificador ${fine(s.classifierUsd)} · pings ${fine(s.keep.usd)}`),
    ...(s.costUsd > 0 ? [line(`${((100 * overheadUsd(s)) / s.costUsd).toFixed(1)}% do consumo`)] : []),
    ...(view.day ? [note(`hoje, em todas as sessões: consumo ${usd(view.day.costUsd)}, plugin ${fine(view.day.classifierUsd + view.day.keepUsd)}`)] : []),
    ...(efficiency ? [GAP, ...efficiencyRows(efficiency.wanted, cfg.mode, efficiency.guide, efficiency.work)] : []),
    GAP,
    title('SINAIS DE QUALIDADE'),
    line(`você relatou falha: ${many(t.reworks, 'vez', 'vezes')}`, t.reworks ? 'warn' : undefined),
    line(`subidas por retrabalho: ${t.escalations}`),
    note('a qualidade das respostas não é medida'),
  ]
}

function settings({ cfg }: PanelInput): PanelRow[] {
  return [
    title('REGRAS DE ECONOMIA (mude em /config)'),
    line(`faixa: ${cfg.minTier} a ${cfg.maxTier} · padrão ${cfg.defaultTier}`),
    line(`referência: ${cfg.baselineTier}`),
    line(`intervalo entre trocas: ${cfg.cooldown} prompts`),
    line(`limite de contexto: ${tokens(cfg.contextLimit)} tokens`),
    line(`classificador: ${cfg.useClassifier ? 'ligado' : 'desligado'} · regras extras: ${cfg.extraRules.length}`),
    line(`subir para o Opus: ${cfg.confirmOpus === false ? 'automático' : 'pergunta antes'}`),
    line(`envio a frio: ${cfg.coldGuard ?? 'warn'} a partir de US$ ${cfg.coldGuardUsd ?? 1}`),
  ]
}

const DRAW: Record<Tab, (i: PanelInput) => PanelRow[]> = { overview, routing, cache, context, tools, finops, settings }

/** Linhas de uma aba. Só a aba aberta é montada. */
export function tabRows(tab: Tab, input: PanelInput): PanelRow[] {
  const rows = DRAW[tab](input)
  return input.compact ? rows.filter(r => !r.dim) : rows
}

/** A aba mostra contagem regressiva? Só ela precisa de redesenho pelo relógio. */
export const ticks = (tab: Tab, s: State, now: number): boolean => tab === 'cache' && TIERS.some((t: Tier) => cacheStatus(s.caches[t], now) === 'warm')
/** A aba usa a composição do contexto? Só ela paga essa leitura. */
export const needsBreakdown = (tab: Tab): boolean => tab === 'overview' || tab === 'context' || tab === 'tools'
