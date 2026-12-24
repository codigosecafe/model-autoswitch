import { expect, test } from 'claude-code/testing'

// Os subcomandos de leitura respondem pela ferramenta, sem mudar o modo.
test('/autoswitch stats responde sem mudar o modo', { options: { mode: 'dry-run' } }, async ($: any) => {
  const out = await $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action: 'stats' })
  const text = JSON.stringify(out)
  expect(text.includes('AUTOSWITCH · DRY-RUN')).toBe(true)
  expect(text.includes('turnos medidos: 0')).toBe(true)
})

test('/autoswitch config mostra a configuração efetiva', { options: { mode: 'dry-run' } }, async ($: any) => {
  const text = JSON.stringify(await $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action: 'config' }))
  expect(text.includes('modo: dry-run')).toBe(true)
})

test('/autoswitch history sem eventos avisa', async ($: any) => {
  const text = JSON.stringify(await $.tool.call({ tool: 'mcp__model-autoswitch__autoswitch', action: 'history' }))
  expect(text.includes('nenhum evento nesta sessão ainda')).toBe(true)
})
