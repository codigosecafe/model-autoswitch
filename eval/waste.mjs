// Decompõe o custo das sessões locais do Claude Code em fontes de desperdício.
// Só lê transcripts locais (inclui subagentes) e imprime agregados: nenhum texto, caminho ou projeto sai daqui.
//
//   node eval/waste.mjs [--days 30]
//
// Preços de lista (conferidos em 2026-12-23), TTL reportado. Custo de pedido, não de fatura.
// Deduplica pedidos por requestId em todos os arquivos (sessões retomadas copiam registros).
import { readFileSync, readdirSync, statSync } from 'node:fs'
import './load.mjs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const days = args[0] === '--days' ? Number(args[1]) : 0
const cutoff = days ? Date.now() - days * 864e5 : 0
const { tierOf, pricesForModel, priceAt, DEFAULT_PRICES } = await import('../core/index.ts')
const TTL = 3600_000
const root = join(homedir(), '.claude/projects')

function* jsonlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* jsonlFiles(p)
    else if (e.name.endsWith('.jsonl')) yield p
  }
}

// 1) Lê tudo, deduplicando pedidos globalmente (último registro de cada requestId vence).
const requests = new Map() // requestId -> {ts, session, side, model, usage}
const toolBytes = new Map(), toolCount = new Map(), toolImages = new Map()
const reads = new Map() // arquivo -> {n, bytes}: releituras por sessão
let resultTextTotal = 0, imagesTotal = 0, compactions = []
const seenTools = new Set()
for (const proj of readdirSync(root)) {
  const dir = join(root, proj)
  if (!statSync(dir).isDirectory()) continue
  for (const file of jsonlFiles(dir)) {
    const toolName = new Map(), fileOf = new Map()
    for (const l of readFileSync(file, 'utf8').split('\n')) {
      let d; try { d = JSON.parse(l) } catch { continue }
      const ts = Date.parse(d.timestamp ?? '')
      if (d.type === 'system' && d.subtype === 'compact_boundary' && (!cutoff || ts >= cutoff)) {
        const m = d.compactMetadata ?? {}
        compactions.push({ trigger: m.trigger, pre: m.preTokens, post: m.postTokens, side: !!d.isSidechain, session: d.sessionId, ts })
      }
      if (cutoff && ts < cutoff) continue
      if (d.type === 'assistant') {
        for (const b of d.message?.content ?? []) if (b.type === 'tool_use') {
          toolName.set(b.id, b.name)
          if (b.name === 'Read' && b.input?.file_path) fileOf.set(b.id, b.input.file_path)
        }
        if (d.message?.usage && d.requestId) {
          requests.set(d.requestId, { ts, session: d.sessionId, side: !!d.isSidechain, model: d.message.model, usage: d.message.usage, file: `${proj}/${file}` })
        }
      }
      if (d.type === 'user' && Array.isArray(d.message?.content)) for (const b of d.message.content) {
        if (b.type !== 'tool_result' || !b.tool_use_id || seenTools.has(b.tool_use_id)) continue
        seenTools.add(b.tool_use_id)
        const tool = toolName.get(b.tool_use_id) ?? 'desconhecida'
        const name = tool.startsWith('mcp__') ? 'MCP' : tool
        const parts = typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : Array.isArray(b.content) ? b.content : [{ type: 'text', text: JSON.stringify(b.content ?? '') }]
        let n = 0, imgs = 0
        for (const c of parts) {
          if (c.type === 'image') imgs++
          else n += (c.text ?? '').length
        }
        resultTextTotal += n; imagesTotal += imgs
        toolBytes.set(name, (toolBytes.get(name) ?? 0) + n)
        toolCount.set(name, (toolCount.get(name) ?? 0) + 1)
        toolImages.set(name, (toolImages.get(name) ?? 0) + imgs)
        const fp = fileOf.get(b.tool_use_id)
        if (fp) {
          const key = `${d.sessionId}|${fp}`
          const r = reads.get(key) ?? { n: 0, bytes: 0 }
          r.n++; r.bytes += n; reads.set(key, r)
        }
      }
    }
  }
}

// 2) Agrupa por sessão, na ordem do tempo, e classifica cada escrita de cache.
const bySession = new Map()
for (const r of requests.values()) {
  if (!bySession.has(r.session)) bySession.set(r.session, [])
  bySession.get(r.session).push(r)
}
const acc = { req: 0, side: 0, usd: 0, sideUsd: 0, read: 0, in: 0, out: 0, first: 0, resume: 0, postCompact: 0, invalid: 0, growth: 0, switch: 0, ctx: 0, over100k: 0, other: 0 }
const firstCtx = []
const boundaries = new Map()
for (const c of compactions) if (!c.side) boundaries.set(c.session, [...(boundaries.get(c.session) ?? []), c.ts])
for (const rs of bySession.values()) {
  rs.sort((a, b) => a.ts - b.ts)
  let prev = null
  for (const r of rs) {
    const u = r.usage, t = tierOf(r.model)
    const i = u.input_tokens ?? 0, o = u.output_tokens ?? 0, rd = u.cache_read_input_tokens ?? 0, w = u.cache_creation_input_tokens ?? 0
    const ctx = i + rd + w
    const p = t && priceAt(t, ctx, pricesForModel(r.model, t, DEFAULT_PRICES))
    const hour = Math.min(w, u.cache_creation?.ephemeral_1h_input_tokens ?? 0)
    const wc = p ? ((w - hour) * p.cacheWrite + hour * p.cacheWrite1h) / 1e6 : 0
    const input = p ? i * p.input / 1e6 : 0, output = p ? o * p.output / 1e6 : 0, read = p ? rd * p.cacheRead / 1e6 : 0
    const cost = input + output + read + wc
    if (r.side) { acc.side++; acc.sideUsd += cost; continue }
    if (!t) acc.other++
    acc.req++; acc.usd += cost; acc.in += input; acc.out += output; acc.read += read
    acc.ctx += ctx; if (ctx > 100_000) acc.over100k++
    if (!prev) { acc.first += wc; firstCtx.push({ ctx }) }
    else if (r.ts - prev.ts > TTL) acc.resume += wc
    else if (boundaries.get(r.session)?.some(ts => ts > prev.ts && ts <= r.ts)) acc.postCompact += wc
    else if (prev.model !== r.model) acc.switch += wc
    else if (rd < 0.5 * prev.ctx && w > 0.5 * prev.ctx) acc.invalid += wc
    else acc.growth += wc
    prev = { ts: r.ts, model: r.model, ctx }
  }
}
const parts = acc.in + acc.out + acc.read + acc.first + acc.resume + acc.postCompact + acc.switch + acc.invalid + acc.growth
if (Math.abs(parts - acc.usd) > 1e-6) throw new Error('custos não reconciliados')

const f = (x, d = 2) => x.toFixed(d)
const share = x => (acc.usd ? ((100 * x) / acc.usd).toFixed(1) + '%' : '—')
console.log(`Sessões: ${bySession.size}; pedidos da conversa principal: ${acc.req}; de subagentes: ${acc.side}`)
console.log(`Pedidos principais fora da tabela (excluídos do custo): ${acc.other}`)
console.log(`Custo de lista, conversa principal: US$ ${f(acc.usd)}; subagentes: US$ ${f(acc.sideUsd)}`)
console.log(`Contexto médio por pedido: ${Math.round(acc.ctx / Math.max(acc.req, 1))} tokens; acima de 100 mil: ${((100 * acc.over100k) / Math.max(acc.req, 1)).toFixed(1)}%`)
console.log(`\nLeitura de cache (contexto reaproveitado): US$ ${f(acc.read)} (${share(acc.read)})`)
console.log(`Escrita de cache:`)
console.log(`  crescimento normal:                 US$ ${f(acc.growth)} (${share(acc.growth)})`)
console.log(`  primeira requisição da sessão:      US$ ${f(acc.first)} (${share(acc.first)}) em ${firstCtx.length} sessões`)
console.log(`  retomada após mais de 1 h:          US$ ${f(acc.resume)} (${share(acc.resume)})`)
console.log(`  após compactação nativa:            US$ ${f(acc.postCompact)} (${share(acc.postCompact)})`)
console.log(`  possível invalidação (lê pouco, reescreve muito): US$ ${f(acc.invalid)} (${share(acc.invalid)})`)
console.log(`  troca de modelo:                    US$ ${f(acc.switch)} (${share(acc.switch)})`)
console.log(`Entrada não cacheada: US$ ${f(acc.in)} (${share(acc.in)}); saída: US$ ${f(acc.out)} (${share(acc.out)})`)
if (firstCtx.length) {
  const ctxs = firstCtx.map(x => x.ctx).sort((a, b) => a - b)
  console.log(`\nPrimeira requisição de cada sessão: contexto mediano ${ctxs[ctxs.length >> 1]} tokens (p90 ${ctxs[Math.floor(ctxs.length * 0.9)]})`)
}
console.log(`\nCompactações nativas: ${compactions.filter(c => !c.side).length} na conversa principal (gatilhos: ${[...new Set(compactions.map(c => c.trigger))].join(', ')})`)
const cs = compactions.filter(c => !c.side && c.pre && c.post).sort((a, b) => a.pre - b.pre)
if (cs.length) console.log(`  antes → depois, mediana: ${cs[cs.length >> 1].pre} → ${cs[cs.length >> 1].post} tokens`)
console.log(`\nResultados de ferramenta: texto ${(resultTextTotal / 1e6).toFixed(2)} milhões de caracteres (≈ caracteres/4 tokens); imagens: ${imagesTotal}`)
for (const [n, b] of [...toolBytes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8))
  console.log(`  ${n}: ${(b / 1e6).toFixed(2)} milhões de caracteres em ${toolCount.get(n)} resultados, ${toolImages.get(n)} imagens (${((100 * b) / resultTextTotal).toFixed(1)}% do texto)`)
let rereads = 0, rereadBytes = 0, readBytes = 0
for (const v of reads.values()) { readBytes += v.bytes; if (v.n > 1) { rereads += v.n - 1; rereadBytes += v.bytes - v.bytes / v.n } }
console.log(`  leituras de arquivo: ${(readBytes / 1e6).toFixed(2)} milhões de caracteres; releituras do mesmo arquivo na mesma sessão: ${rereads} (≈ ${((100 * rereadBytes) / Math.max(readBytes, 1)).toFixed(1)}% dos caracteres lidos)`)
