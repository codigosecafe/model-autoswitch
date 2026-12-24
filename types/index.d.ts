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
        /** Cache observado por modelo nesta conversa. */
        caches: { [tier in 'haiku' | 'sonnet' | 'opus']?: { model: string; tokens: number; at: number; ttl: '5m' | '1h'; read: number; write: number } }
        keep: {
          pings: number
          skipped: number
          tokens: number
          usd: number
          avoidedUsd: number
          pauseUsd: number
          pausePings: number
          idleSince: number
          naturalExpiry: number
          lastPing: { usd: number; tokens: number } | null
          nextAt: number | null
          strategy: 'KEEP' | 'KEEPWARM' | 'EXPIRE' | 'SWITCH' | 'COMPACT' | 'RENEW'
          reason: string
          pingUsd: number | null
          budgetLeft: number | null
        }
        warmSwitches: number
        coldSwitches: number
      }
      /** Últimas decisões, mais recente primeiro. */
      log: string[]
      /** Modo escolhido em /autoswitch; null usa o da configuração. */
      mode: 'off' | 'dry-run' | 'auto' | null
      /** Eventos observados nesta sessão, mais antigos primeiro (até 200). */
      events: {
        at: number
        type: 'MODEL_RECOMMENDED' | 'MODEL_SWITCH_REQUESTED' | 'MODEL_SWITCH_CONFIRMED' | 'MODEL_SWITCH_FAILED' | 'MODEL_RETAINED' | 'MANUAL_OVERRIDE' | 'CACHE_PROTECTED' | 'CONTEXT_WARNING' | 'CONTEXT_COMPACTED' | 'CLASSIFICATION_COMPLETED' | 'SAVINGS_UPDATED' | 'CACHE_PING' | 'CACHE_PING_SKIPPED' | 'CACHE_PING_FAILED' | 'CACHE_RECOVERED' | 'CACHE_POLICY' | 'COLD_SEND'
        origin: 'decision' | 'request' | 'user' | 'classifier' | 'compaction' | 'usage' | 'cache'
        reason: string
        from?: 'haiku' | 'sonnet' | 'opus'
        tier?: 'haiku' | 'sonnet' | 'opus'
        metrics?: Record<string, number>
      }[]
      /** Última leitura completa de cada arquivo nesta sessão, para deduplicar releituras. */
      reads: Record<string, { id: string; sig: string; lines: number }>
      /** Política do AutoKeepwarm em vigor; null antes da primeira leitura. */
      policy: 'off' | 'adaptive' | 'economic' | 'continuity' | null
      /** Livro do dia, somando todas as sessões. */
      day: { costUsd: number; sessionUsd: number; classifierUsd: number; keepUsd: number; avoidedUsd: number; pings: number; holders: Record<string, number> }
      /** Onde os botões do painel gravam a política. */
      scope: 'global' | 'project'
      /** Redução da saída de comandos: caracteres observados; `usd` é estimativa. */
      output: {
        seen: number
        seenChars: number
        applied: number
        savedChars: number
        measured: number
        wouldChars: number
        usd: number
        byTool: Record<string, { n: number; chars: number }>
      }
    }
  }
}
