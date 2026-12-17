const { test } = require('node:test')
const assert = require('node:assert/strict')
const { thinkActivity } = require('../../src/agent/think-activity.ts')

function timeline() {
  const events = []
  let ordinal = 0
  const nextOrdinal = () => ordinal++
  return {
    events,
    tool: () => events.push({ ordinal: nextOrdinal(), label: 'read_file', status: 'running' }),
    start: effort => thinkActivity({
      id: String(ordinal), runId: 'test', nextOrdinal, effort, emit: step => events.push(step)
    })
  }
}

test('un effort ou un compteur seul ne crée aucune étape Think dans la chronologie', () => {
  const { events, tool, start } = timeline()
  const first = start('High')
  first.preview('  \n ')
  first.finish()
  first.finish('completed', 75)
  tool()
  const second = start('Low')
  second.preview('Résumé')
  second.finish('interrupted')
  const steps = [...new Map(events.map(step => [step.ordinal, step])).values()]
  assert.deepEqual(steps.map(step => step.label), ['read_file', 'Think'])
  assert.equal(steps[0].ordinal, 0)
  assert.equal(steps[1].detail, 'Résumé')
  assert.equal(steps[1].status, 'interrupted')
})

test('sans effort ni signal du modèle, aucune étape Think n’est créée', () => {
  const { events, start } = timeline()
  start().finish()
  assert.deepEqual(events, [])
  const think = start()
  think.preview()
  assert.deepEqual(events, [])
  think.preview('Résumé')
  assert.equal(events[0].status, 'running')
  think.finish('failed')
  assert.equal(events[1].status, 'failed')
})

test('Think conserve le début et la fin du texte transmis, même entre deux mises à jour', () => {
  const { events, start } = timeline()
  const think = start('High')
  think.preview('a'.repeat(500))
  think.preview('fin')
  think.finish()
  think.finish()
  assert.equal(events.filter(step => step.status === 'completed').length, 1)
  assert.equal(events.at(-1).detail, 'a'.repeat(500) + 'fin')
  think.finish('completed', 75)
  assert.equal(events.at(-1).detail, 'a'.repeat(500) + 'fin')
  assert.equal(events.at(-1).tokens, 75)
})
