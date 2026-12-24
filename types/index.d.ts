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
        last: { tier: 'haiku' | 'sonnet' | 'opus'; context: number; routed: boolean; cache?: number | null } | null
        window: number | null
        recommended: 'haiku' | 'sonnet' | 'opus' | null
      }
      /** Últimas decisões, mais recente primeiro. */
      log: string[]
      /** Modo escolhido em /autoswitch; null usa o da configuração. */
      mode: 'off' | 'dry-run' | 'auto' | null
      /** Eventos observados nesta sessão, mais antigos primeiro (até 200). */
      events: {
        at: number
        type: 'MODEL_RECOMMENDED' | 'MODEL_SWITCH_REQUESTED' | 'MODEL_SWITCH_CONFIRMED' | 'MODEL_SWITCH_FAILED' | 'MODEL_RETAINED' | 'MANUAL_OVERRIDE' | 'CACHE_PROTECTED' | 'CONTEXT_WARNING' | 'CONTEXT_COMPACTED' | 'CLASSIFICATION_COMPLETED' | 'SAVINGS_UPDATED'
        origin: 'decision' | 'request' | 'user' | 'classifier' | 'compaction' | 'usage'
        reason: string
        from?: 'haiku' | 'sonnet' | 'opus'
        tier?: 'haiku' | 'sonnet' | 'opus'
        metrics?: Record<string, number>
      }[]
      /** Última leitura completa de cada arquivo nesta sessão, para deduplicar releituras. */
      reads: Record<string, { id: string; sig: string; lines: number }>
    }
  }
}
