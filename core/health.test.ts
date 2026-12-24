import { expect, test } from 'claude-code/testing'
import { DEFAULT_PRICES, healthText } from './index'

test('composição do contexto: ordena, ignora livre e adiado, e sugere só o que pesa', () => {
  const out = healthText({
    categories: [
      { name: 'Messages', tokens: 50_000 }, { name: 'Memory files', tokens: 30_000 }, { name: 'MCP tools', tokens: 15_000 },
      { name: 'Free space', tokens: 900_000 }, { name: 'Autocompact buffer', tokens: 33_000 }, { name: 'MCP tools (deferred)', tokens: 80_000, isDeferred: true },
    ],
    memoryFiles: [{ tokens: 30_000 }],
    mcpTools: [{ serverName: 'grande', tokens: 14_000, isLoaded: true }, { serverName: 'adiado', tokens: 80_000, isLoaded: false }],
    skills: { tokens: 500 },
  }, 'opus', DEFAULT_PRICES)
  expect(out).toContain('Messages: 50.000 tokens (53%)')
  expect(out.includes('Free') || out.includes('buffer')).toBe(false)
  expect(out).toContain('memória')
  expect(out).toContain('a maior é grande')
  expect(out.includes('skills passam')).toBe(false)
})

test('sem composição, diz que não sabe', () => {
  expect(healthText(undefined, 'opus', DEFAULT_PRICES)).toContain('indisponível')
})
