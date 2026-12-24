// Agregados locais, sem exportar caminhos, conteúdo, nomes de ferramentas ou IDs.
import { readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
const root = join(homedir(), '.claude/projects')
const cutoff = Date.now() - Number(process.argv[2] ?? 30) * 864e5
const seen = new Set(), starts = []
let returns = 0, substantial = 0, hit = 0, oneHour = 0, writes = 0, eligible = 0, versions = 0
for (const dir of readdirSync(root, { withFileTypes: true })) {
  if (!dir.isDirectory()) continue
  for (const f of readdirSync(join(root, dir.name)).filter(x => x.endsWith('.jsonl'))) {
    const steps = new Map()
    for (const line of readFileSync(join(root, dir.name, f), 'utf8').split('\n')) {
      if (!line.includes('"usage"')) continue
      let d
      try { d = JSON.parse(line) } catch { continue }
      const { usage: u, model, id } = d.message ?? {}
      if (d.type !== 'assistant' || d.isSidechain || !id || !u || !/claude-(opus|haiku|sonnet)/.test(model)) continue
      const read = u.cache_read_input_tokens ?? 0, write = u.cache_creation_input_tokens ?? 0
      steps.set(id, { model, at: Date.parse(d.timestamp), read, write, total: read + write + (u.input_tokens ?? 0), hour: u.cache_creation?.ephemeral_1h_input_tokens ?? 0 })
    }
    let prev
    const last = new Map()
    for (const [id, s] of steps) {
      if (seen.has(id)) continue
      seen.add(id)
      const prior = last.get(s.model)
      if (s.at >= cutoff) {
        if (!prev) starts.push(s.total)
        eligible++
        if (!/claude-(opus-5-6|sonnet-5-6|haiku-5-5)/.test(s.model)) versions++
        writes += s.write
        oneHour += s.hour
        if (prior && prev !== s.model && prior.total && s.at >= prior.at && s.at - prior.at < 3600000) {
          returns++
          if (s.read > 0) hit++
          if (s.read >= prior.total / 2) substantial++
        }
      }
      prev = s.model
      last.set(s.model, s)
    }
  }
}
starts.sort((a,b) => a-b)
console.log({ eligible, otherVersions: versions, starts: starts.length, firstRequestP50: starts[Math.floor(starts.length / 2)], writes, oneHour, returns, hit, substantial })
