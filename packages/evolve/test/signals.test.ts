import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { signalFeed } from '../src/signals-host.ts'
import { SignalLog } from '../src/signals.ts'
import type { Evolve } from '../src/engine.ts'

function log(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'evolve-signals-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let tick = 0
  const signals = new SignalLog(home, () => new Date(Date.UTC(2026, 11, 1, 0, 0, tick++)))
  return { home, signals }
}

test('three strong signals within the latest ten uses mark an object, and a new version starts clean', (t) => {
  const { signals } = log(t)
  for (let turn = 1; turn <= 12; turn++) signals.use('skill', 'notes', 1, 's1', turn)
  assert.equal(signals.summary('skill', 'notes', 1).needsImprovement, false)
  signals.signal({ kind: 'skill', id: 'notes', version: 1, type: 'problem', detail: '  Dates   are wrong.  ' })
  signals.signal({ kind: 'skill', id: 'notes', version: 1, type: 'feedback', session: 's1', turn: 12 })
  assert.deepEqual([signals.summary('skill', 'notes', 1).recentStrong, signals.summary('skill', 'notes', 1).needsImprovement], [2, false])
  signals.signal({ kind: 'skill', id: 'notes', version: 1, type: 'tool-failure', detail: 'x'.repeat(400) })
  const marked = signals.summary('skill', 'notes', 1)
  assert.deepEqual([marked.uses, marked.strong, marked.recentStrong, marked.needsImprovement], [12, 3, 3, true])
  assert.deepEqual(signals.signals('skill', 'notes').map(signal => [signal.type, signal.detail?.length]), [['tool-failure', 300], ['feedback', undefined], ['problem', 16]])
  // Another object and another version are not affected.
  assert.equal(signals.summary('skill', 'other', 1).needsImprovement, false)
  assert.deepEqual([signals.summary('skill', 'notes', 2).strong, signals.summary('skill', 'notes', 2).needsImprovement], [0, false])
  // Ten later uses move the old signals out of the recent window.
  for (let turn = 13; turn <= 23; turn++) signals.use('skill', 'notes', 1, 's1', turn)
  assert.deepEqual([signals.summary('skill', 'notes', 1).recentStrong, signals.summary('skill', 'notes', 1).needsImprovement], [0, false])
})

test('a new version is compared with the one before it after five uses', (t) => {
  const { signals } = log(t)
  for (let turn = 1; turn <= 5; turn++) signals.use('skill', 'notes', 1, 'old', turn)
  signals.turnEnded('old', 2, true)
  for (let turn = 1; turn <= 4; turn++) signals.use('skill', 'notes', 2, 'new', turn)
  assert.equal(signals.summary('skill', 'notes', 2, 1).observation, undefined)
  signals.turnEnded('new', 1, true)
  signals.signal({ kind: 'skill', id: 'notes', version: 2, type: 'problem', detail: 'Worse than before.' })
  signals.use('skill', 'notes', 2, 'new', 5)
  assert.deepEqual(signals.summary('skill', 'notes', 2, 1).observation, { previous: 1, uses: 5, signals: 2, previousSignals: 1, worse: true })
  // Without a previous version, or without uses of it, nothing is compared.
  assert.equal(signals.summary('skill', 'notes', 2).observation, undefined)
  assert.equal(signals.summary('skill', 'notes', 2, 7).observation, undefined)
})

test('the feed records skill loads, plugin tool calls, their failures and stopped turns', (t) => {
  const { signals } = log(t)
  let on = true
  const store = {
    get config() { return { signals: on } },
    list: () => [{ kind: 'skill', id: 'notes', effective: 2 }, { kind: 'plugin', id: 'counter', effective: 1 }, { kind: 'skill', id: 'draft', effective: null }],
  } as unknown as Evolve
  const feed = signalFeed({ signals, store: () => store, toolOwner: tool => tool === 'count_words' ? 'counter' : undefined })
  const send = (type: string, data: unknown) => { feed.onEvent({ id: 's1' }, { type, data }) }
  send('tool/call', { turn: 1, callId: 'c1', name: 'skill', arguments: '{"name":"notes"}' })
  send('tool/call', { turn: 1, callId: 'c2', name: 'skill', arguments: '{"name":"draft"}' })
  send('tool/call', { turn: 1, callId: 'c3', name: 'skill', arguments: 'not json' })
  send('tool/call', { turn: 1, callId: 'c4', name: 'read', arguments: '{}' })
  send('tool/call', { turn: 1, callId: 'c5', name: 'count_words', arguments: '{}' })
  send('tool/result', { turn: 1, message: { toolCallId: 'c5', isError: true, content: [{ type: 'text', text: 'text is required' }] }, error: { code: 'INVALID' } })
  send('tool/result', { turn: 1, message: { toolCallId: 'c4', isError: true, content: [] } })
  send('turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  on = false
  send('tool/call', { turn: 2, callId: 'c6', name: 'skill', arguments: '{"name":"notes"}' })
  assert.deepEqual(signals.read(undefined, '9999').map(use => [use.kind, use.id, use.version, use.stopped]), [['skill', 'notes', 2, true], ['plugin', 'counter', 1, true]])
  assert.deepEqual(signals.signals('plugin', 'counter').map(signal => [signal.type, signal.detail, signal.turn]), [['tool-failure', 'INVALID: text is required', 1]])
  assert.equal(signals.signals('skill', 'notes').length, 0)
})

test('a negative rating of an answer is a strong signal for every object its turn used, once per answer', (t) => {
  const { signals } = log(t)
  const store = { config: { signals: true }, list: () => [{ kind: 'skill', id: 'notes', effective: 2 }, { kind: 'plugin', id: 'counter', effective: 1 }] } as unknown as Evolve
  const feed = signalFeed({ signals, store: () => store, toolOwner: tool => tool === 'count_words' ? 'counter' : undefined })
  const send = (type: string, data: unknown) => { feed.onEvent({ id: 's1' }, { type, data }) }
  send('tool/call', { turn: 4, callId: 'c1', name: 'skill', arguments: '{"name":"notes"}' })
  send('tool/call', { turn: 4, callId: 'c2', name: 'count_words', arguments: '{"text":"a b"}' })
  send('tool/call', { turn: 4, callId: 'c3', name: 'skill', arguments: '{"name":"notes"}' })
  send('assistant/message', { turn: 4, message: { id: 'm4', content: [] } })
  send('assistant/message', { turn: 5, message: { id: 'm5', content: [] } })
  send('turn/end', { turn: 4, reason: { kind: 'completed' } })
  send('feedback/message-put', { sessionId: 's1', item: { messageId: 'm4', rating: 'positive' } })
  send('feedback/message-put', { sessionId: 's1', item: { messageId: 'm5', rating: 'negative', note: 'Unrelated turn.' } })
  send('feedback/message-put', { sessionId: 's1', item: { messageId: 'unknown', rating: 'negative' } })
  assert.equal(signals.signals('skill', 'notes').length, 0)
  send('feedback/message-put', { sessionId: 's1', item: { messageId: 'm4', rating: 'negative', category: 'task-result', note: 'The dates are wrong.' } })
  send('feedback/message-put', { sessionId: 's1', item: { messageId: 'm4', rating: 'negative', note: 'Edited note.' } })
  assert.deepEqual(signals.signals('skill', 'notes').map(signal => [signal.type, signal.version, signal.turn, signal.detail]), [['feedback', 2, 4, 'task-result: The dates are wrong.']])
  assert.deepEqual(signals.signals('plugin', 'counter').map(signal => signal.type), ['feedback'])
})
