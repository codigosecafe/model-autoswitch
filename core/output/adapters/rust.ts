// Rust: cargo build, check, clippy e test.
import type { Adapter, Op, Rule } from '../types'

const CARGO: readonly Rule[] = [
  { id: 'crates compiladas', re: /^ +(Compiling|Checking|Fresh|Downloaded) \S+ v\S+( \(.+\))?$/, named: true },
]
const PASSED: Rule = { id: 'testes aprovados', re: /^test .+ \.\.\. ok$/, named: true }
const OPS: Record<string, Op> = { build: 'build', b: 'build', check: 'typecheck', c: 'typecheck', clippy: 'lint', test: 'test', t: 'test' }

export const rust: Adapter = {
  id: 'rust',
  ecosystem: 'Rust',
  commands: ['cargo'],
  match({ args }) {
    const op = OPS[args.find(a => !a.startsWith('+')) ?? '']
    return op ? { tool: 'cargo', op, rules: op === 'test' ? [...CARGO, PASSED] : CARGO } : undefined
  },
}
