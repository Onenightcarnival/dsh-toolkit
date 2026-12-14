import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStore } from '../src/client/api.ts'
import { hunks, lineDiff } from '../src/client/diff.ts'
import { en, zh } from '../src/client/locales.ts'
import { DEFAULT_CONFIG, type ChangeRecord } from '../src/model.ts'

test('line differences keep order and mark each side', () => {
  const diff = lineDiff('a\nb\nc\nd\n', 'a\nB\nc\nd\ne\n')
  assert.deepEqual(diff.map(line => `${line.type[0] ?? ''}${line.text}`), ['sa', 'rb', 'aB', 'sc', 'sd', 'ae'])
  assert.deepEqual(lineDiff('', 'x\n'), [{ type: 'added', text: 'x' }])
  assert.deepEqual(lineDiff('x', ''), [{ type: 'removed', text: 'x' }])
})

test('hunks keep context around changes and split distant changes', () => {
  const before = Array.from({ length: 20 }, (_, index) => `line ${String(index)}`)
  const after = [...before]
  after[2] = 'changed 2'
  after[15] = 'changed 15'
  const groups = hunks(lineDiff(before.join('\n'), after.join('\n')), 1)
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0]?.map(line => line.text), ['line 1', 'line 2', 'changed 2', 'line 3'])
  assert.deepEqual(hunks(lineDiff('same\n', 'same\n')), [])
})

test('dictionaries share keys and interpolation parameters', () => {
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort().join(',')
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  for (const key of Object.keys(zh) as Array<keyof typeof zh>) assert.equal(parameters(en[key]), parameters(zh[key]), key)
})

test('the store polls while subscribed, follows watched sessions and reports failures', async () => {
  const record = { id: 'r1', source: 'session:s1', turn: 3 } as ChangeRecord
  let fail = false
  const calls: string[] = []
  let tick: (() => void) | undefined
  const store = createStore({
    state: async () => {
      calls.push('state')
      if (fail) throw new Error('offline')
      return { objects: [], pending: [record], config: DEFAULT_CONFIG, review: { available: true, scheduled: false, runs: [] }, adoptable: [], hook: { attached: true } }
    },
    session: async (id) => { calls.push(`session:${id}`); return { records: [record] } },
  }, { set: (run) => { tick = run; return 1 }, clear: () => { tick = undefined }, visible: () => true })
  const settle = () => new Promise<void>((resolve) => { setImmediate(resolve) })

  let notified = 0
  const unsubscribe = store.subscribe(() => { notified++ })
  await settle()
  assert.equal(store.getSnapshot().pending.length, 1)
  assert.equal(notified, 1)

  // An unchanged answer does not notify.
  tick?.()
  await settle()
  assert.equal(notified, 1)

  const unwatch = store.watchSession('s1')
  await settle()
  assert.deepEqual(store.getSnapshot().sessions.s1, [record])

  store.focus('r1')
  assert.equal(store.getSnapshot().focus, 'r1')

  fail = true
  await store.refresh()
  assert.equal(store.getSnapshot().error, 'offline')
  assert.equal(store.getSnapshot().pending.length, 1)

  unwatch()
  fail = false
  calls.length = 0
  await store.refresh()
  assert.deepEqual(calls, ['state'])
  assert.equal(store.getSnapshot().error, undefined)

  unsubscribe()
  assert.equal(tick, undefined)
})
