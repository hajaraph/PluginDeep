export interface ThinkStep {
  id: string
  runId: string
  ordinal: number
  type: 'reasoning'
  label: 'Think'
  effort?: string
  status?: 'running' | 'completed' | 'interrupted' | 'failed'
  detail?: string
  elapsed?: number
  tokens?: number
}

interface ThinkActivityOptions {
  runId: string
  id: string
  effort?: string
  nextOrdinal(): number
  emit(step: ThinkStep): void
}

function thinkActivity({ runId, id, effort, nextOrdinal, emit }: ThinkActivityOptions): {
  preview(delta?: string): void
  finish(status?: NonNullable<ThinkStep['status']>, tokens?: number): void
} {
  let start = 0
  let step: ThinkStep | undefined
  let end: number | undefined
  let lastPreview: number | undefined
  let detail = ''

  function preview(delta = ''): void {
    if (end !== undefined || !delta || (!step && !delta.trim())) return
    const now = Date.now()
    detail += delta
    if (!step) {
      start = now
      step = { id, runId, ordinal: nextOrdinal(), type: 'reasoning', label: 'Think', effort }
    }
    if (lastPreview !== undefined && now - lastPreview < 150) return
    emit({ ...step, status: 'running', detail })
    lastPreview = now
  }

  // Les statistiques arrivent parfois après le premier fragment de la réponse.
  function finish(status: NonNullable<ThinkStep['status']> = 'completed', tokens = 0): void {
    if (end !== undefined && !tokens) return
    end ??= Date.now()
    if (!step) return
    emit({ ...step, status, detail, elapsed: end - start, tokens })
  }

  return { preview, finish }
}

export { thinkActivity }
