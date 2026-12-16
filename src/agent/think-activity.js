function thinkActivity({ runId, id, effort, nextOrdinal, emit }) {
  const start = Date.now()
  let step, end, lastPreview
  let detail = ''

  function show() {
    if (step) return
    step = { id, runId, ordinal: nextOrdinal(), type: 'reasoning', label: 'Think', effort }
    emit({ ...step, status: 'running', detail })
  }

  function preview(delta) {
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
  function finish(status = 'completed', tokens = 0) {
    if (tokens) show()
    if (!step || (end !== undefined && !tokens)) return
    end ??= Date.now()
    emit({ ...step, status, detail, elapsed: end - start, tokens })
  }

  if (effort) show()
  return { preview, finish }
}

module.exports = { thinkActivity }
