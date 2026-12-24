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
        costByTier: Record<'haiku' | 'sonnet' | 'opus', number>
        agentUsd: number
        agentTokens: number
        unpriced: number
        unknownClassifications: number
        recentSteps: string[]
        turnsByTier: { haiku: number; sonnet: number; opus: number }
        sessionUsd: number
        classifierUsd: number
        route: 'haiku' | 'sonnet' | 'opus' | null
        resume: 'haiku' | 'sonnet' | 'opus' | null
        sessionModel: string | null
        last: { sessionModel?: string; tier: 'haiku' | 'sonnet' | 'opus'; context: number; routed: boolean; cache?: number | null } | null
        borrowed: number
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
        /** Contagens da sessão, só para o painel explicar o que houve. */
        tally: {
          up: number
          down: number
          held: number
          advised: number
          reworks: number
          escalations: number
          fallbacks: number
          compactions: number
          stubs: number
          stubTokens: number
          input: number
          output: number
          read: number
          write: number
        }
        lastSwitch: { at: number; from: 'haiku' | 'sonnet' | 'opus'; to: 'haiku' | 'sonnet' | 'opus'; reason: string; read: number; write: number; recacheUsd: number } | null
        /** Contexto no fim de cada turno (até 24). */
        trail: number[]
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
      /** Response Efficiency: chamadas (só hashes e contagens) e etapas da lista de tarefas. */
      work: {
        calls: Record<string, { result: string; same: number; fails: number; at: number; told: boolean }>
        epoch: number
        total: number
        errors: number
        repeats: number
        cycles: number
        notes: number
        byTool: Record<string, number>
        steps: { id: string; text: string; status: 'pending' | 'in_progress' | 'completed' }[]
        block: { tool: string; kind: 'denied' | 'cycle' } | null
        guideUsd: number
      }
      /** Nível que esta conversa recebeu; null antes da primeira requisição. */
      guide: { section: 'auto' | 'compact' | 'balanced' | 'detailed' | 'off'; said: 'auto' | 'compact' | 'balanced' | 'detailed' | 'off'; stale: boolean } | null
      /** Nível escolhido em /autoswitch respostas; null usa o da configuração. */
      level: 'auto' | 'compact' | 'balanced' | 'detailed' | 'off' | null
      /** Subida para o Opus nesta conversa: pergunta, ou a pessoa pediu para não perguntar mais (fica sem Opus). */
      opus: 'ask' | 'never'
      /** Teto diário de pings escolhido no painel; null usa o da configuração. */
      budget: number | null
      /** Preferências do painel; null antes da primeira leitura. */
      prefs: { auto: boolean; compact: boolean; tab: 'overview' | 'routing' | 'cache' | 'context' | 'tools' | 'finops' | 'settings' } | null
    }
  }
}
