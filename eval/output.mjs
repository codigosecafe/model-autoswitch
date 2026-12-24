// Quanto o motor de saída (core/output) teria tirado das saídas reais de Bash guardadas nos transcripts locais.
// Só lê arquivos locais e só imprime agregados: nenhum comando, texto, caminho ou projeto sai daqui.
//
//   node eval/output.mjs [--days 30]
//
// OBSERVADO sobre o que ficou no transcript: se o RTK (ou outro filtro) estava ativo, o número é o resíduo depois dele.
// Saída grande que o Claude Code gravou em arquivo e erros (exit ≠ 0) contam no total e passam intactos, como no hook.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith('.') && ctx.parentURL) for (const ext of ['.ts', '/index.ts']) {
      const p = resolve(dirname(fileURLToPath(ctx.parentURL)), spec + ext)
      if (existsSync(p)) return next(pathToFileURL(p).href, ctx)
    }
    return next(spec, ctx)
  },
})
const { ADAPTERS, parseCommand, createEngine } = await import('../core/output/index.ts')
const optimize = createEngine(ADAPTERS)

const args = process.argv.slice(2)
const days = args[0] === '--days' ? Number(args[1]) : 30
const cutoff = Date.now() - days * 864e5
function* jsonl(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) yield* jsonl(p)
    else if (e.name.endsWith('.jsonl')) yield p
  }
}

const ids = new Set(), tools = new Map(), all = { n: 0, chars: 0, errN: 0, errChars: 0, fileChars: 0, unread: 0, unreadChars: 0, saved: 0, reduced: 0, ms: 0 }
const mcp = { chars: 0, compact: 0 }
for (const file of jsonl(join(homedir(), '.claude/projects'))) {
  const calls = new Map()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue
    let d; try { d = JSON.parse(line) } catch { continue }
    if (Date.parse(d.timestamp ?? '') < cutoff || !Array.isArray(d.message?.content)) continue
    for (const b of d.message.content) {
      if (b.type === 'tool_use') { calls.set(b.id, b); continue }
      if (b.type !== 'tool_result' || ids.has(b.tool_use_id) || !calls.has(b.tool_use_id)) continue
      ids.add(b.tool_use_id)
      const call = calls.get(b.tool_use_id)
      const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(x => x.text ?? '').join('') : ''
      if (call.name.startsWith('mcp__')) {
        mcp.chars += text.length
        if (/^\s*[[{]/.test(text)) try { mcp.compact += text.length - JSON.stringify(JSON.parse(text)).length } catch { /* não é JSON puro */ }
        continue
      }
      if (call.name !== 'Bash') continue
      all.n++; all.chars += text.length
      if (b.is_error) { all.errN++; all.errChars += text.length; continue }
      if (text.includes('<persisted-output>')) { all.fileChars += text.length; continue }
      const command = call.input?.command ?? ''
      if (!parseCommand(command)) { all.unread++; all.unreadChars += text.length; continue }
      const t0 = performance.now()
      const r = optimize(command, text)
      all.ms += performance.now() - t0
      if (!r) continue
      all.saved += r.saved; all.reduced++
      const t = tools.get(r.tool) ?? { n: 0, before: 0, saved: 0 }
      t.n++; t.before += text.length; t.saved += r.saved
      tools.set(r.tool, t)
    }
  }
}
const k = x => `${(x / 1000).toFixed(0)} mil`, pct = (a, b) => `${((100 * a) / Math.max(b, 1)).toFixed(2)}%`
console.log(`Saídas de Bash em ${days} dias: ${all.n}, ${k(all.chars)} caracteres`)
console.log(`  erros: ${all.errN} (${pct(all.errChars, all.chars)}) · gravadas em arquivo: ${pct(all.fileChars, all.chars)} · comando não lido com certeza: ${all.unread} (${pct(all.unreadChars, all.chars)})`)
console.log(`Reduzidas: ${all.reduced} (${pct(all.reduced, all.n)}) · a menos: ${k(all.saved)} caracteres (${pct(all.saved, all.chars)} do total)`)
for (const [t, v] of [...tools].sort((a, b) => b[1].saved - a[1].saved)) console.log(`  ${t}: ${v.n} saídas, ${k(v.before)} → ${k(v.before - v.saved)} (−${pct(v.saved, v.before)})`)
console.log(`Tempo do motor: ${(all.ms / Math.max(all.n, 1)).toFixed(3)} ms por saída`)
console.log(`Fora do escopo, para comparar: resultados de MCP ${k(mcp.chars)} caracteres; só espaço em JSON: ${k(mcp.compact)}`)
