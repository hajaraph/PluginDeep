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
  const start = Date.now()
  let step: ThinkStep | undefined
  let end: number | undefined
  let lastPreview: number | undefined
  let detail = ''

  function show() {
    if (step) return
    step = { id, runId, ordinal: nextOrdinal(), type: 'reasoning', label: 'Think', effort }
    emit({ ...step, status: 'running', detail })
  }

  function preview(delta = ''): void {
    if (end !== undefined) return
    const now = Date.now()
    if (delta) detail = (detail + delta).slice(-300)
    if (!step) show()
    else {
      if (!delta || (lastPreview && now - lastPreview < 400)) return
      emit({ ...step, status: 'running', detail })
    }
    lastPreview = now
  }

  // Les statistiques arrivent parfois après le premier fragment de la réponse.
  function finish(status: NonNullable<ThinkStep['status']> = 'completed', tokens = 0): void {
    if (tokens) show()
    if (!step || (end !== undefined && !tokens)) return
    end ??= Date.now()
    emit({ ...step, status, detail, elapsed: end - start, tokens })
  }

  if (effort) show()
  return { preview, finish }
}

export { thinkActivity }
