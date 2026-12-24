// Contrato autocontido (sem import): espelha State e Mode de ../core/types.ts.
declare module 'claude-code' {
  interface PluginState {
    'model-autoswitch': {
      state: {
        promptsSinceSwitch: number
        silenceLeft: number
        strikes: number
        switches: number
        estSavedUsd: number
        turns: number
        costUsd: number
        baselineUsd: number
        turnsByTier: { haiku: number; sonnet: number; opus: number }
        sessionUsd: number
        classifierUsd: number
        route: 'haiku' | 'sonnet' | 'opus' | null
        resume: 'haiku' | 'sonnet' | 'opus' | null
        sessionModel: string | null
        last: { tier: 'haiku' | 'sonnet' | 'opus'; context: number; routed: boolean } | null
      }
      /** Últimas decisões, mais recente primeiro. */
      log: string[]
      /** Modo escolhido em /autoswitch; null usa o da configuração. */
      mode: 'off' | 'dry-run' | 'auto' | null
      /** Última leitura completa de cada arquivo nesta sessão, para deduplicar releituras. */
      reads: Record<string, { id: string; sig: string; lines: number }>
    }
  }
}
