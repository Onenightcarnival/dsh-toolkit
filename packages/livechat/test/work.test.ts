import test from 'node:test'
import assert from 'node:assert/strict'
import { POLL_MS, STOP_AFTERMATH_MS, STOP_GIVE_UP_MS, STOP_POLL_MS, STOP_RETRY_MS, WorkError, WorkTracker, type SessionReading } from '../src/work.ts'
import type { WorkEvent } from '../src/protocol.ts'

interface Harness {
  tracker: WorkTracker
  /** What the session reads as. */
  session: { running: boolean; queued: number; pending: string[]; jobs: number }
  /** Calls into the session, in order. */
  log: string[]
  /** Whether a cancellation ends the running turn and the background jobs. */
  cancellable: { value: boolean }
  /** Runs after each cancellation. */
  afterCancel: { run?: () => void }
  /** Advance the clock, running due timers. */
  advance(ms: number): Promise<void>
  /** Events of the session so far, as `kind` or `kind:text`. */
  events(): Promise<string[]>
  turn(kind: 'start' | 'end', reason?: Record<string, unknown>): void
  says(text: string, tools?: string[]): void
}

const SESSION = 'session-1'

function harness(overrides: { prompt?: (mode: string, text: string) => void } = {}): Harness {
  const session = { running: false, queued: 0, pending: [] as string[], jobs: 0 }
  const log: string[] = []
  const cancellable = { value: true }
  const afterCancel: Harness['afterCancel'] = {}
  let now = 0
  let ids = 0
  let timers: Array<{ at: number; run: () => void }> = []
  const settle = async (): Promise<void> => { for (let turn = 0; turn < 20; turn += 1) await Promise.resolve() }
  const tracker = new WorkTracker({
    read: async (): Promise<SessionReading> => ({ ...session }),
    prompt: async (_session, requestId, text, mode) => {
      overrides.prompt?.(mode, text)
      log.push(`${mode}:${text}:${requestId}`)
      if (mode === 'queue') session.queued += 1
    },
    cancel: async () => {
      log.push('cancel')
      session.queued = 0
      if (cancellable.value) {
        session.running = false
        session.jobs = 0
      }
      afterCancel.run?.()
    },
    selectModel: async (_session, model) => { log.push(`model:${model.provider}/${model.model}`) },
    now: () => now,
    later: (ms, run) => {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => { timers = timers.filter(other => other !== timer) }
    },
    id: () => `r${String(++ids)}`,
  })
  const h: Harness = {
    tracker, session, log, cancellable, afterCancel,
    advance: async (ms) => {
      const end = now + ms
      await settle()
      for (;;) {
        const next = timers.filter(timer => timer.at <= end).sort((a, b) => a.at - b.at)[0]
        if (next === undefined) break
        timers = timers.filter(timer => timer !== next)
        now = next.at
        next.run()
        await settle()
      }
      now = end
    },
    events: async () => (await tracker.wait(SESSION, 0, 0)).events.map((event: WorkEvent) => event.text === undefined ? event.kind : `${event.kind}:${event.text}`),
    turn: (kind, reason = { kind: 'completed' }) => {
      if (kind === 'start') {
        session.queued = Math.max(0, session.queued - 1)
        session.running = true
        tracker.onEvent(SESSION, { type: 'turn/start', data: { turn: 1 } })
      } else {
        session.running = false
        tracker.onEvent(SESSION, { type: 'turn/end', data: { turn: 1, reason } })
      }
    },
    says: (text, tools = []) => {
      const content = [...(text === '' ? [] : [{ type: 'text', text }]), ...tools.map(name => ({ type: 'tool-call', id: name, name, arguments: '{}' }))]
      tracker.onEvent(SESSION, { type: 'assistant/message', data: { turn: 1, message: { content } } })
    },
  }
  return h
}

test('new work selects the task model, queues the instruction and ends with the agent\'s last text', async () => {
  const h = harness()
  const started = await h.tracker.start(SESSION, '整理下载目录', { provider: 'p', model: 'm' })
  assert.equal(started.outcome, 'started')
  assert.equal(started.work.phase, 'running')
  assert.deepEqual(h.log, ['model:p/m', 'queue:整理下载目录:r1'])
  h.turn('start')
  h.says('', ['bash'])
  h.says('先看看目录', ['bash'])
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.progress, '先看看目录')
  h.says('已整理 12 个文件。')
  h.turn('end')
  await h.advance(POLL_MS)
  const { work } = await h.tracker.wait(SESSION, 0, 0)
  assert.equal(work.phase, 'idle')
  assert.equal(work.result?.kind, 'done')
  assert.equal(work.result?.text, '已整理 12 个文件。')
  assert.deepEqual(await h.events(), ['started:整理下载目录', 'progress:bash', 'progress:先看看目录', 'done:已整理 12 个文件。'])
})

test('an instruction given while work runs joins it; adding to nothing is refused', async () => {
  const h = harness()
  assert.equal((await h.tracker.add(SESSION, '顺便去重')).outcome, 'none')
  await h.tracker.start(SESSION, '整理下载目录')
  h.turn('start')
  assert.equal((await h.tracker.start(SESSION, '顺便去重')).outcome, 'merged')
  const added = await h.tracker.add(SESSION, '跳过压缩包')
  assert.equal(added.outcome, 'merged')
  assert.equal(added.work.instruction, '整理下载目录\n顺便去重\n跳过压缩包')
  assert.deepEqual(h.log, ['queue:整理下载目录:r1', 'steer:顺便去重:r2', 'steer:跳过压缩包:r3'])
  assert.deepEqual(await h.events(), ['started:整理下载目录', 'merged:顺便去重', 'merged:跳过压缩包'])
})

test('the work is not over while an input is still queued', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '第一步')
  h.turn('start')
  h.session.queued = 1
  h.turn('end')
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'running')
  h.turn('start')
  h.says('都做完了')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.deepEqual((await h.events()).at(-1), 'done:都做完了')
})

test('a stop drops queued inputs and is reported once the session confirms it', async () => {
  const h = harness()
  assert.equal((await h.tracker.stop(SESSION)).outcome, 'none')
  await h.tracker.start(SESSION, '跑一个很长的任务')
  h.turn('start')
  h.session.queued = 1
  const stopped = await h.tracker.stop(SESSION)
  assert.equal(stopped.outcome, 'stopping')
  assert.equal(stopped.work.phase, 'idle')
  assert.equal(stopped.work.result?.kind, 'stopped')
  assert.deepEqual(h.log.slice(1), ['cancel'])
  assert.deepEqual((await h.events()).slice(1), ['stopping', 'stopped'])
})

test('an unconfirmed stop is sent again, then reported as stuck, and settles when the turn ends', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '跑一个很长的任务')
  h.turn('start')
  h.cancellable.value = false
  const first = await h.tracker.stop(SESSION)
  assert.equal(first.work.phase, 'stopping')
  // Nothing new is taken while the stop is unconfirmed.
  assert.equal((await h.tracker.start(SESSION, '另一个任务')).outcome, 'stopping')
  assert.equal((await h.tracker.add(SESSION, '补充')).outcome, 'stopping')
  const cancels = (): number => h.log.filter(entry => entry === 'cancel').length
  await h.advance(STOP_RETRY_MS - STOP_POLL_MS)
  assert.equal(cancels(), 1)
  await h.advance(STOP_POLL_MS * 2)
  assert.equal(cancels(), 2)
  await h.advance(STOP_GIVE_UP_MS - STOP_RETRY_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'stuck')
  assert.equal((await h.tracker.start(SESSION, '另一个任务')).outcome, 'stuck')
  // A stuck stop sends nothing by itself; the on-screen retry runs the stop again.
  const sent = cancels()
  await h.advance(STOP_GIVE_UP_MS)
  assert.equal(cancels(), sent)
  h.cancellable.value = true
  const retried = await h.tracker.stop(SESSION)
  assert.equal(retried.work.phase, 'idle')
  assert.deepEqual((await h.events()).slice(1), ['stopping', 'stuck', 'stopping', 'stopped'])
  assert.equal(h.log.some(entry => entry.startsWith('steer') || entry.includes('另一个任务')), false)
})

test('a stop ends background jobs and cancels the turn their completion opens', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '在后台跑一个长命令')
  h.turn('start')
  h.session.jobs = 1
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.jobs, 1)
  // A stop that met a job is confirmed by two quiet reads in a row.
  const stopped = await h.tracker.stop(SESSION)
  assert.equal(stopped.work.phase, 'stopping')
  await h.advance(STOP_POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'idle')
  assert.deepEqual((await h.events()).slice(1), ['stopping', 'stopped'])
  // The killed job's completion notice wakes the agent: that turn is cancelled, not reported as new work.
  const before = h.log.filter(entry => entry === 'cancel').length
  h.turn('start')
  assert.equal(h.log.filter(entry => entry === 'cancel').length, before + 1)
  assert.deepEqual((await h.events()).at(-1), 'stopped')
  // A turn that opens after the aftermath is work again.
  await h.advance(STOP_AFTERMATH_MS)
  h.turn('start')
  assert.deepEqual((await h.events()).at(-1), 'started')
})

test('a job that keeps running after its turn is stopped on request and holds the confirmation until it ends', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '启动服务')
  h.turn('start')
  h.session.jobs = 1
  h.says('服务已启动')
  h.turn('end')
  await h.advance(POLL_MS)
  const idle = (await h.tracker.wait(SESSION, 0, 0)).work
  assert.equal(idle.phase, 'idle')
  assert.equal(idle.result?.kind, 'done')
  assert.equal(idle.jobs, 1)
  h.cancellable.value = false
  assert.equal((await h.tracker.stop(SESSION)).outcome, 'stopping')
  await h.advance(STOP_RETRY_MS + STOP_POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'stopping')
  h.cancellable.value = true
  await h.advance(STOP_RETRY_MS + STOP_POLL_MS * 2)
  const after = (await h.tracker.wait(SESSION, 0, 0)).work
  assert.equal(after.phase, 'idle')
  assert.equal(after.jobs, 0)
  assert.equal(after.result?.kind, 'stopped')
})

test('a turn that completes during a stop is reported as finished', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '快结束的任务')
  h.turn('start')
  h.cancellable.value = false
  await h.tracker.stop(SESSION)
  h.says('做完了')
  h.turn('end')
  await h.advance(STOP_POLL_MS)
  assert.deepEqual((await h.events()).slice(-2), ['stopping', 'done:做完了'])
})

test('an on-screen request shows as waiting until it is answered', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '删除旧日志')
  h.turn('start')
  h.session.pending = ['approval']
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'waiting')
  h.session.pending = []
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'running')
  assert.deepEqual((await h.events()).slice(1), ['waiting:approval', 'resumed'])
})

test('a failed turn and an instruction the session refuses end as failed', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '调用模型')
  h.turn('start')
  h.turn('end', { kind: 'error', error: { message: 'HTTP 429' } })
  await h.advance(POLL_MS)
  assert.deepEqual((await h.events()).at(-1), 'failed:HTTP 429')

  const refused = harness({ prompt: () => { throw new Error('Select an available model before sending a message.') } })
  const result = await refused.tracker.start(SESSION, '调用模型')
  assert.equal(result.outcome, 'started')
  assert.equal(result.work.phase, 'idle')
  assert.deepEqual(result.work.result?.kind, 'failed')
  assert.deepEqual(await refused.events(), ['started:调用模型', 'failed:Select an available model before sending a message.'])

  const steering = harness({ prompt: (mode) => { if (mode === 'steer') throw new Error('prompt rejected') } })
  await steering.tracker.start(SESSION, '第一步')
  steering.turn('start')
  await assert.rejects(steering.tracker.add(SESSION, '第二步'), WorkError)
  assert.equal((await steering.tracker.wait(SESSION, 0, 0)).work.instruction, '第一步')
})

test('work that began outside a call is followed from the session', async () => {
  const h = harness()
  h.session.running = true
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'running')
  h.says('在做别的事')
  h.turn('end', { kind: 'aborted', reason: { kind: 'user' } })
  await h.advance(POLL_MS)
  assert.deepEqual(await h.events(), ['started', 'stopped'])
  // A turn that starts later in a session someone reads counts as work too.
  h.turn('start')
  assert.deepEqual((await h.events()).at(-1), 'started')
})

test('a held read returns with the next event, and a stale position restarts', async () => {
  const h = harness()
  await h.tracker.start(SESSION, '整理下载目录')
  const held = h.tracker.wait(SESSION, 1, 25_000)
  let returned = false
  void held.then(() => { returned = true })
  await h.advance(10)
  assert.equal(returned, false)
  h.turn('start')
  h.says('读取目录', ['bash'])
  const { work, events } = await held
  assert.equal(work.seq, 2)
  assert.deepEqual(events.map(event => event.kind), ['progress'])
  const timeout = h.tracker.wait(SESSION, 2, 500)
  await h.advance(500)
  assert.deepEqual((await timeout).events, [])
  assert.deepEqual((await h.tracker.wait(SESSION, 99, 0)).events.map(event => event.seq), [1, 2])
})
