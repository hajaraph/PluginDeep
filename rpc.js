function rpc(socket, onClose) {
  const requests = new Map()
  let sequence = 0
  const send = frame => socket.send(JSON.stringify(frame))

  function finish(id, error, value) {
    const pending = requests.get(id)
    if (!pending) return
    requests.delete(id)
    clearTimeout(pending.timer)
    if (error) pending.reject(error)
    else pending.resolve(value)
  }

  function request(tag, payload, onChunk) {
    const id = String(++sequence)
    return new Promise((resolve, reject) => {
      if (socket.readyState !== 1) return reject(new Error('Connexion echouée.'))
      const timer = setTimeout(() => {
        interrupt(id)
        reject(new Error('DeepAI ne répond pas. Vérifiez le fil avant de renvoyer le message.'))
      }, 20000)
      requests.set(id, { resolve, reject, timer, onChunk })
      send({ _tag: 'Request', id, tag, payload, headers: [] })
    })
  }

  function interrupt(id) {
    if (!requests.has(id)) return
    if (socket.readyState === 1) send({ _tag: 'Interrupt', requestId: id })
    clearTimeout(requests.get(id).timer)
    requests.delete(id)
  }

  socket.onmessage = ({ data }) => {
    try {
      const { _tag, requestId, values, exit } = JSON.parse(data)
      if (_tag === 'Ping') return send({ _tag: 'Pong' })
      const task = requests.get(requestId)
      if (!task) return
      if (_tag === 'Chunk') {
        send({ _tag: 'Ack', requestId })
        clearTimeout(task.timer)
        for (const item of values) task.onChunk(item)
      } else if (_tag === 'Exit') {
        if (exit._tag === 'Success') finish(requestId, null, exit.value)
        else finish(requestId, new Error('DeepAI a refusé la demande. Vérifiez vos droits et le modèle choisi.'))
      }
    } catch {
      socket.close()
    }
  }
  socket.onclose = event => {
    for (const id of requests.keys()) finish(id, new Error('Connexion echouée.'))
    onClose(event.code)
  }
  socket.onerror = () => socket.close()
  return {
    call: request,
    subscribe(tag, payload, handle, onError) {
      request(tag, payload, handle).catch(onError)
      const id = String(sequence)
      return () => interrupt(id)
    },
    close: () => socket.close()
  }
}

module.exports = { rpc }
