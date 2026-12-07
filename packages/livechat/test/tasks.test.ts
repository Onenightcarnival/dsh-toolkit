import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_RESULT_CHARS, TaskError, TaskRunner, type TaskRunnerDeps } from '../src/tasks.ts'

interface Harness {
  runner: TaskRunner
  log: string[]
  /** Request id of the latest prompt. */
  requestId(): string
  /** Wake functions of pending sleeps. */
  sleeps: Array<() => void>
  sleep(ms: number, wake: () => void): () => void
}

function harness(overrides: Partial<TaskRunnerDeps> = {}): Harness {
  const log: string[] = []
  const sleeps: Array<() => void> = []
  let request = ''
  let clock = 100
  return {
    log, sleeps,
    requestId: () => request,
    sleep: (ms, wake) => {
      log.push(`sleep:${String(ms)}`)
      sleeps.push(wake)
      return () => { log.push('sleep.cancel') }
    },
    runner: new TaskRunner({
      prompt: async (sessionId, requestId, text) => {
        request = requestId
        log.push(`prompt:${sessionId}:${text}`)
      },
      cancel: (sessionId) => { log.push(`cancel:${sessionId}`) },
      selectModel: async (sessionId, model) => { log.push(`model:${sessionId}:${model.provider}/${model.model}`) },
      now: () => clock++,
      ...overrides,
    }),
  }
}

const message = (turn: number, text: string): { type: string; data: unknown } => ({
  type: 'assistant/message',
  data: { turn, step: 0, message: { content: [{ type: 'reasoning', text: '想' }, { type: 'text', text }] } },
})

/** Drive the session events that claim the prompt for a turn. */
function claim(h: Harness, sessionId: string, turn: number): void {
  h.runner.onEvent(sessionId, { type: 'turn/start', data: { turn } })
  h.runner.onEvent(sessionId, { type: 'user/message', data: { source: { kind: 'user', rpcId: h.requestId() } } })
}

test('a task selects its model, queues the prompt and takes the last assistant text of its turn', async () => {
  const h = harness()
  const task = await h.runner.start('s1', '列出文件', { provider: 'p', model: 'm' })
  assert.equal(task.state, 'running')
  assert.deepEqual(h.log, ['model:s1:p/m', 'prompt:s1:列出文件'])
  h.runner.onEvent('s1', message(3, '更早回合的话'))
  claim(h, 's1', 4)
  h.runner.onEvent('s1', message(4, '我先看看目录。'))
  h.runner.onEvent('s2', message(4, '别的会话'))
  h.runner.onEvent('s1', { type: 'assistant/message', data: { turn: 4, step: 1, message: { content: [{ type: 'tool-call', id: 'x' }] } } })
  assert.equal(h.runner.get(task.id).output, '我先看看目录。')
  h.runner.onEvent('s1', message(4, '共 3 个文件。'))
  h.runner.onEvent('s1', { type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } })
  const done = h.runner.get(task.id)
  assert.equal(done.state, 'done')
  assert.equal(done.output, '共 3 个文件。')
  assert.equal(typeof done.endedAt, 'number')
  assert.equal(h.runner.runningIn('s1'), undefined)
})

test('a session runs one task at a time', async () => {
  const h = harness()
  await h.runner.start('s1', 'a')
  await assert.rejects(h.runner.start('s1', 'b'), (error: unknown) => error instanceof TaskError && error.reason === 'busy')
  assert.equal((await h.runner.start('s2', 'c')).state, 'running')
})

test('turn ends map to cancelled and failed, and a prompt failure fails the task at once', async () => {
  const h = harness()
  const cancelled = await h.runner.start('s1', 'a')
  claim(h, 's1', 1)
  assert.equal(h.runner.cancel(cancelled.id).state, 'running')
  h.runner.onEvent('s1', { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  assert.equal(h.runner.get(cancelled.id).state, 'cancelled')
  assert.equal(h.runner.cancel(cancelled.id).state, 'cancelled')
  assert.deepEqual(h.log.filter(entry => entry.startsWith('cancel')), ['cancel:s1'])

  const failed = await h.runner.start('s1', 'b')
  claim(h, 's1', 2)
  h.runner.onEvent('s1', { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { message: 'quota exceeded' } } } })
  assert.deepEqual([h.runner.get(failed.id).state, h.runner.get(failed.id).error], ['failed', 'quota exceeded'])

  const refused = harness({ prompt: async () => { throw new Error('session/not-found') } })
  const task = await refused.runner.start('s1', 'c')
  assert.deepEqual([task.state, task.error], ['failed', 'session/not-found'])
  assert.equal(refused.runner.runningIn('s1'), undefined)
})

test('wait resolves when the task settles or the wait elapses', async () => {
  const h = harness()
  const task = await h.runner.start('s1', 'a')
  const elapsed = h.runner.wait(task.id, 5000, h.sleep)
  await Promise.resolve()
  h.sleeps.shift()?.()
  assert.equal((await elapsed).state, 'running')
  const settled = h.runner.wait(task.id, 5000, h.sleep)
  await Promise.resolve()
  claim(h, 's1', 1)
  h.runner.onEvent('s1', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal((await settled).state, 'done')
  assert.equal((await h.runner.wait(task.id, 5000, h.sleep)).state, 'done')
  assert.deepEqual(h.log.filter(entry => entry.startsWith('sleep')), ['sleep:5000', 'sleep.cancel', 'sleep:5000', 'sleep.cancel'])
})

test('long results are clipped and unknown ids are refused', async () => {
  const h = harness()
  const task = await h.runner.start('s1', 'a')
  claim(h, 's1', 1)
  h.runner.onEvent('s1', message(1, 'x'.repeat(MAX_RESULT_CHARS + 50)))
  assert.equal(h.runner.get(task.id).output.length, MAX_RESULT_CHARS + 1)
  for (const id of ['nope', undefined, 7]) assert.throws(() => h.runner.get(id), (error: unknown) => error instanceof TaskError && error.reason === 'unknown')
})
