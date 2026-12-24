// Response Efficiency: custo das instruções (calculado) e repetições nas sessões locais (observado).
// Lê transcripts locais e imprime só agregados. Não chama modelo nem usa rede.
//
//   node eval/efficiency.mjs [dias]
//
// Conta repetições que o detector veria. O que um aviso evitaria não é observável aqui: isso é de eval/ab.mjs.
import './load.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const { DEFAULT_PRICES, LEVELS, TIERS, callKey, emptyWork, forgetCalls, guideTokens, isTracked, observeCall } = await import('../core/index.ts')

console.log('Custo das instruções, preço de lista, tokens estimados por caracteres ÷ 4.')
console.log('equilíbrio = tokens de saída a menos que pagam as instruções: na primeira requisição (escrita de 1 h) e em cada uma das seguintes (leitura).')
const table = {}
for (const level of LEVELS.filter(l => l !== 'off')) for (const tier of TIERS) {
  const n = guideTokens(level), p = DEFAULT_PRICES[tier]
  table[`${level} ${tier}`] = {
    tokens: n, 'US$/100 req': +((n * (p.cacheWrite1h + 99 * p.cacheRead)) / 1e6).toFixed(5),
    'equilíbrio 1ª': Math.ceil((n * p.cacheWrite1h) / p.output), 'equilíbrio seguintes': +((n * p.cacheRead) / p.output).toFixed(1),
  }
}
console.table(table)

const days = Number(process.argv[2] ?? 30)
const cutoff = Date.now() - days * 864e5
// Transcript não traz `isReadOnly`: aproxima pelo nome da ferramenta e pelo comando simples. No plugin, quem diz é o motor.
const READ = /^(Read|Grep|Glob|WebFetch|WebSearch|LSP)$/
const READ_MCP = /^mcp__.*(get|list|search|read|find|query|describe|fetch)/i
const READ_BASH = /^\s*(cat|ls|head|tail|wc|grep|rg|pwd|stat|git (status|log|diff|show|branch)|gh (pr|run) (view|list|checks))\b[^;&|<>`$]*$/
const readOnly = (tool, input) => READ.test(tool) || READ_MCP.test(tool) || (tool === 'Bash' && READ_BASH.test(input.command ?? ''))
const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => x.text ?? x.type).join('\n') : JSON.stringify(c ?? '')

function* files(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) yield* files(join(dir, e.name))
    else if (e.name.endsWith('.jsonl')) yield join(dir, e.name)
  }
}
const sum = { conversas: 0, comChamadas: 0, chamadas: 0, erros: 0, repetidas: 0, ciclosFalha: 0, ciclosRepeticao: 0, conversasComCiclo: 0, caracteresRepetidos: 0 }
const seen = new Set()
for (const file of files(join(homedir(), '.claude/projects'))) {
  let w = emptyWork(), cycles = 0
  const uses = new Map()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    let d; try { d = JSON.parse(line) } catch { continue }
    if (!(Date.parse(d.timestamp ?? '') >= cutoff)) continue
    if (d.type === 'system' && d.subtype === 'compact_boundary') { w = forgetCalls(w); continue }
    if (!Array.isArray(d.message?.content)) continue
    for (const b of d.message.content) {
      if (b.type === 'tool_use') uses.set(b.id, b)
      if (b.type !== 'tool_result' || seen.has(b.tool_use_id)) continue
      const use = uses.get(b.tool_use_id)
      if (!use || !isTracked(use.name)) continue
      seen.add(b.tool_use_id)
      const text = textOf(b.content), before = w.repeats
      const r = observeCall(w, { key: callKey({ ...use.input, tool: use.name, agentId: d.isSidechain ? d.agentId ?? 'side' : undefined }), tool: use.name, text, failed: b.is_error === true, denied: false, readOnly: readOnly(use.name, use.input ?? {}) })
      w = r.work
      if (w.repeats > before) sum.caracteresRepetidos += text.length
      if (r.cycle) { cycles++; sum[r.cycle === 'failure' ? 'ciclosFalha' : 'ciclosRepeticao']++ }
    }
  }
  sum.conversas++
  if (w.total) sum.comChamadas++
  sum.chamadas += w.total; sum.erros += w.errors; sum.repetidas += w.repeats
  if (cycles) sum.conversasComCiclo++
}
console.log(`\nTranscripts dos últimos ${days} dias (principal e subagentes, um arquivo = uma conversa):`)
console.log(sum)
console.log(`repetidas: ${(100 * sum.repetidas / Math.max(1, sum.chamadas)).toFixed(2)}% das chamadas; cerca de ${Math.round(sum.caracteresRepetidos / 4)} tokens de resultado repetido`)
