import test from 'node:test'
import assert from 'node:assert/strict'
import { POLL_MS, STOP_AFTERMATH_MS, STOP_GIVE_UP_MS, STOP_POLL_MS, STOP_RETRY_MS, WorkError, WorkTracker, type SessionReading } from '../src/work.ts'
import { openingAction, openingRequest, type ActionEntry, type NoticeEntry, type WorkEvent } from '../src/protocol.ts'

interface Harness {
  tracker: WorkTracker
  /** What the session reads as. */
  session: { running: boolean; queued: number; pending: string[]; jobs: number }
  /** Calls into the session, in order. */
  log: string[]
  /** Entries written to the voice record, as `kind:name:text`. */
  record: string[]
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
  /** The user sends the agent a message on screen. */
  types(text: string): void
}

const SESSION = 'session-1'

function harness(overrides: { prompt?: (mode: string, text: string) => void } = {}): Harness {
  const session = { running: false, queued: 0, pending: [] as string[], jobs: 0 }
  const log: string[] = []
  const record: string[] = []
  const cancellable = { value: true }
  const afterCancel: Harness['afterCancel'] = {}
  let now = 0
  let ids = 0
  let requests = 0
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
    record: (_session, entry: ActionEntry | NoticeEntry) => {
      record.push(`${entry.kind}:${entry.kind === 'action' ? entry.action : entry.event}:${entry.text}${entry.request === undefined ? '' : `@${entry.request}`}`)
    },
    now: () => now,
    later: (ms, run) => {
      const timer = { at: now + ms, run }
      timers.push(timer)
      return () => { timers = timers.filter(other => other !== timer) }
    },
    id: () => `e${String(++ids)}`,
    requestId: action => openingRequest(action, `r${String(++requests)}`),
  })
  const h: Harness = {
    tracker, session, log, record, cancellable, afterCancel,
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
    types: (text) => {
      tracker.onEvent(SESSION, { type: 'user/message', data: { id: 'm', content: [{ type: 'text', text }], source: { kind: 'user', rpcId: 'browser-1' } } })
    },
    says: (text, tools = []) => {
      const content = [...(text === '' ? [] : [{ type: 'text', text }]), ...tools.map(name => ({ type: 'tool-call', id: name, name, arguments: '{}' }))]
      tracker.onEvent(SESSION, { type: 'assistant/message', data: { turn: 1, message: { content } } })
    },
  }
  return h
}

test('new work queues the instruction under a marked request id and ends with the agent\'s last text', async () => {
  const h = harness()
  const started = await h.tracker.send(SESSION, '整理下载目录', 'add')
  assert.equal(started.outcome, 'started')
  assert.equal(started.work.phase, 'running')
  assert.equal(started.work.origin, 'voice')
  assert.deepEqual(h.log, ['queue:整理下载目录:dsh-livechat:r1'])
  h.turn('start')
  h.says('', ['bash'])
  h.says('先看看目录', ['bash'])
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.progress, '先看看目录')
  h.says('已整理 12 个文件，见 [报告](<out/report.md>)。')
  h.turn('end')
  await h.advance(POLL_MS)
  const { work } = await h.tracker.wait(SESSION, 0, 0)
  assert.equal(work.phase, 'idle')
  assert.equal(work.result?.kind, 'done')
  assert.equal(work.result?.text, '已整理 12 个文件，见 [报告](<out/report.md>)。')
  assert.deepEqual(await h.events(), ['started:整理下载目录', 'progress:bash', 'progress:先看看目录', 'done:已整理 12 个文件，见 [报告](<out/report.md>)。'])
  // The assistant speaks of how its own work ended; the command and the outcome are in the record, linked to the message.
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).events.at(-1)?.speak, true)
  assert.deepEqual(h.record, ['action:start:整理下载目录@dsh-livechat:r1', 'notice:done:已整理 12 个文件，见 报告。@dsh-livechat:r1'])
})

test('an instruction given while work runs joins it by default', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '整理下载目录', 'add')
  h.turn('start')
  assert.equal((await h.tracker.send(SESSION, '顺便去重', 'add')).outcome, 'merged')
  const added = await h.tracker.send(SESSION, '跳过压缩包', 'add')
  assert.equal(added.outcome, 'merged')
  assert.equal(added.work.instruction, '整理下载目录\n顺便去重\n跳过压缩包')
  // An added instruction is headed by the text the conversation shows as its mark.
  assert.deepEqual(h.log, ['queue:整理下载目录:dsh-livechat:r1', 'steer:[voice assistant] 顺便去重:dsh-livechat:r2', 'steer:[voice assistant] 跳过压缩包:dsh-livechat:r3'])
  // A merged input shows no mark in the conversation: its entry points at the message that began the work.
  assert.deepEqual(h.record.slice(1), ['action:add:顺便去重@dsh-livechat:r1', 'action:add:跳过压缩包@dsh-livechat:r1'])
  assert.deepEqual(await h.events(), ['started:整理下载目录', 'merged:顺便去重', 'merged:跳过压缩包'])
})

test('the work is not over while an input is still queued', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '第一步', 'add')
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
  assert.equal((await h.tracker.stop(SESSION, 'voice')).outcome, 'none')
  await h.tracker.send(SESSION, '跑一个很长的任务', 'add')
  h.turn('start')
  h.session.queued = 1
  const stopped = await h.tracker.stop(SESSION, 'voice')
  assert.equal(stopped.outcome, 'stopping')
  assert.equal(stopped.work.phase, 'idle')
  assert.equal(stopped.work.result?.kind, 'stopped')
  assert.deepEqual(h.log.slice(1), ['cancel'])
  assert.deepEqual((await h.events()).slice(1), ['stopping', 'stopped'])
})

test('an unconfirmed stop is sent again, then reported as stuck, and settles when the turn ends', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '跑一个很长的任务', 'add')
  h.turn('start')
  h.cancellable.value = false
  const first = await h.tracker.stop(SESSION, 'voice')
  assert.equal(first.work.phase, 'stopping')
  const cancels = (): number => h.log.filter(entry => entry === 'cancel').length
  await h.advance(STOP_RETRY_MS - STOP_POLL_MS)
  assert.equal(cancels(), 1)
  await h.advance(STOP_POLL_MS * 2)
  assert.equal(cancels(), 2)
  await h.advance(STOP_GIVE_UP_MS - STOP_RETRY_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'stuck')
  assert.equal((await h.tracker.send(SESSION, '另一个任务', 'add')).outcome, 'stuck')
  // A stuck stop sends nothing by itself; the on-screen retry runs the stop again.
  const sent = cancels()
  await h.advance(STOP_GIVE_UP_MS)
  assert.equal(cancels(), sent)
  h.cancellable.value = true
  const retried = await h.tracker.stop(SESSION, 'voice')
  assert.equal(retried.work.phase, 'idle')
  assert.deepEqual((await h.events()).slice(1), ['stopping', 'stuck', 'stopping', 'stopped'])
  assert.equal(h.log.some(entry => entry.startsWith('steer') || entry.includes('另一个任务')), false)
})

/** The voice assistant's message under `request` reaches the agent and opens its turn. */
function opens(h: Harness, request: string, text: string): void {
  h.turn('start')
  h.tracker.onEvent(SESSION, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user', rpcId: request } } })
}

test('a request id tells how its message came to open a turn', () => {
  assert.equal(openingRequest('start', 'a-b'), 'dsh-livechat:a-b')
  for (const action of ['start', 'next', 'replace'] as const) assert.equal(openingAction(openingRequest(action, 'a-b')), action)
})

test('every mode begins new work when nothing runs', async () => {
  for (const mode of ['add', 'next', 'replace'] as const) {
    const h = harness()
    assert.equal((await h.tracker.send(SESSION, '整理下载目录', mode)).outcome, 'started')
    assert.deepEqual(h.log, ['queue:整理下载目录:dsh-livechat:r1'])
    assert.deepEqual(h.record, ['action:start:整理下载目录@dsh-livechat:r1'])
  }
})

test('an instruction for later waits for a turn of its own, and each outcome is told', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '修登录页', 'add')
  opens(h, 'dsh-livechat:r1', '修登录页')
  const queued = await h.tracker.send(SESSION, '跑一遍测试', 'next')
  assert.equal(queued.outcome, 'queued')
  assert.equal(queued.work.instruction, '修登录页')
  assert.deepEqual(queued.work.next, ['跑一遍测试'])
  h.says('登录页修好了')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'running')
  opens(h, 'dsh-livechat:next:r2', '跑一遍测试')
  const { work } = await h.tracker.wait(SESSION, 0, 0)
  assert.equal(work.instruction, '跑一遍测试')
  assert.equal(work.next, undefined)
  assert.equal(work.result?.text, '登录页修好了', 'the first result can still be asked for')
  h.says('测试全部通过')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.deepEqual((await h.tracker.wait(SESSION, 0, 0)).events.map(event => `${event.kind}:${String(event.speak === true)}:${event.text ?? ''}`), [
    'started:false:修登录页', 'queued:false:跑一遍测试', 'done:true:登录页修好了', 'started:false:跑一遍测试', 'done:true:测试全部通过',
  ])
  assert.deepEqual(h.record, [
    'action:start:修登录页@dsh-livechat:r1', 'action:next:跑一遍测试@dsh-livechat:next:r2',
    'notice:done:登录页修好了@dsh-livechat:r1', 'notice:done:测试全部通过@dsh-livechat:next:r2',
  ])
})

test('an instruction the queue refuses is reported and does not wait', async () => {
  let refuse = false
  const h = harness({ prompt: () => { if (refuse) throw new Error('queue is full') } })
  await h.tracker.send(SESSION, '修登录页', 'add')
  h.turn('start')
  refuse = true
  await assert.rejects(h.tracker.send(SESSION, '跑一遍测试', 'next'), WorkError)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.next, undefined)
  assert.equal(h.record.length, 1)
})

test('a replacement cancels the work and what waits, then begins without the stop being spoken of', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '修登录页', 'add')
  h.turn('start')
  await h.tracker.send(SESSION, '跑一遍测试', 'next')
  const replaced = await h.tracker.send(SESSION, '改做注册页', 'replace')
  assert.equal(replaced.outcome, 'replacing')
  assert.equal(replaced.work.phase, 'running')
  assert.equal(replaced.work.instruction, '改做注册页')
  assert.equal(replaced.work.next, undefined)
  assert.deepEqual(h.log.slice(2), ['cancel', 'queue:改做注册页:dsh-livechat:replace:r3'])
  const { events } = await h.tracker.wait(SESSION, 0, 0)
  assert.deepEqual(events.slice(2).map(event => `${event.kind}:${String(event.speak === true)}`), ['stopping:false', 'stopped:false', 'started:false'])
  assert.deepEqual(h.record.slice(2), ['action:replace:改做注册页@dsh-livechat:replace:r3', 'notice:stopped:@dsh-livechat:r1'])
  h.turn('start')
  h.says('注册页改好了')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).events.at(-1)?.speak, true)
})

test('a replacement begins only after the stop is confirmed and is dropped when the stop fails', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '停不下来的任务', 'add')
  h.turn('start')
  h.cancellable.value = false
  const replacing = await h.tracker.send(SESSION, '改做注册页', 'replace')
  assert.equal(replacing.work.phase, 'stopping')
  assert.deepEqual(replacing.work.next, ['改做注册页'])
  await h.advance(STOP_GIVE_UP_MS + STOP_POLL_MS)
  const { work, events } = await h.tracker.wait(SESSION, 0, 0)
  assert.equal(work.phase, 'stuck')
  assert.equal(work.next, undefined)
  assert.deepEqual([events.at(-1)?.kind, events.at(-1)?.text, events.at(-1)?.speak], ['stuck', '改做注册页', true])
  h.turn('end')
  await h.advance(STOP_POLL_MS + POLL_MS)
  assert.equal(h.log.some(entry => entry.includes('改做注册页')), false)
})

test('an instruction that follows a stop is held until the stop is confirmed', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '修登录页', 'add')
  h.turn('start')
  h.cancellable.value = false
  await h.tracker.stop(SESSION, 'voice')
  assert.equal((await h.tracker.send(SESSION, '改做注册页', 'add')).outcome, 'replacing')
  const more = await h.tracker.send(SESSION, '做完跑测试', 'next')
  assert.deepEqual(more.work.next, ['改做注册页\n做完跑测试'])
  h.cancellable.value = true
  await h.advance(STOP_RETRY_MS + STOP_POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'running')
  assert.equal(h.log.at(-1), 'queue:改做注册页\n做完跑测试:dsh-livechat:r2')
  assert.deepEqual(h.record.slice(1), [
    'action:stop:', 'action:start:改做注册页@dsh-livechat:r2', 'action:add:做完跑测试@dsh-livechat:r2', 'notice:stopped:@dsh-livechat:r1',
  ])
})

test('another stop drops the instruction held for a replacement', async () => {
  for (const by of ['voice', 'screen'] as const) {
    const h = harness()
    await h.tracker.send(SESSION, '修登录页', 'add')
    h.turn('start')
    h.cancellable.value = false
    await h.tracker.send(SESSION, '改做注册页', 'replace')
    assert.equal((await h.tracker.stop(SESSION, by)).work.next, undefined)
    h.cancellable.value = true
    await h.advance(STOP_RETRY_MS + STOP_POLL_MS)
    const { work, events } = await h.tracker.wait(SESSION, 0, 0)
    assert.equal(work.phase, 'idle')
    assert.equal(events.at(-1)?.speak === true, by === 'voice')
    assert.equal(h.log.some(entry => entry.includes('改做注册页')), false)
    assert.equal(h.record.includes('action:stop:'), by === 'voice')
  }
})

test('a replacement waits out the turn a killed background job opens', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '启动服务', 'add')
  h.turn('start')
  h.session.jobs = 1
  h.says('服务已启动')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'idle')
  assert.equal((await h.tracker.send(SESSION, '改做注册页', 'replace')).work.phase, 'stopping')
  await h.advance(STOP_POLL_MS * 2)
  h.turn('start')
  await h.advance(STOP_AFTERMATH_MS)
  assert.equal(h.session.running, false, 'the turn of the killed job is cancelled')
  assert.equal(h.log.some(entry => entry.includes('改做注册页')), false)
  await h.advance(STOP_AFTERMATH_MS)
  assert.equal(h.log.at(-1), 'queue:改做注册页:dsh-livechat:replace:r2')
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'running')
})

test('a stop ends background jobs and cancels the turn their completion opens', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '在后台跑一个长命令', 'add')
  h.turn('start')
  h.session.jobs = 1
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.jobs, 1)
  // A stop that met a job is confirmed by two quiet reads in a row.
  const stopped = await h.tracker.stop(SESSION, 'voice')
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
  await h.tracker.send(SESSION, '启动服务', 'add')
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
  assert.equal((await h.tracker.stop(SESSION, 'voice')).outcome, 'stopping')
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
  await h.tracker.send(SESSION, '快结束的任务', 'add')
  h.turn('start')
  h.cancellable.value = false
  await h.tracker.stop(SESSION, 'voice')
  h.says('做完了')
  h.turn('end')
  await h.advance(STOP_POLL_MS)
  assert.deepEqual((await h.events()).slice(-2), ['stopping', 'done:做完了'])
})

test('an on-screen request shows as waiting until it is answered', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '删除旧日志', 'add')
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
  await h.tracker.send(SESSION, '调用模型', 'add')
  h.turn('start')
  h.turn('end', { kind: 'error', error: { message: 'HTTP 429' } })
  await h.advance(POLL_MS)
  assert.deepEqual((await h.events()).at(-1), 'failed:HTTP 429')

  const refused = harness({ prompt: () => { throw new Error('Select an available model before sending a message.') } })
  const result = await refused.tracker.send(SESSION, '调用模型', 'add')
  assert.equal(result.outcome, 'started')
  assert.equal(result.work.phase, 'idle')
  assert.deepEqual(result.work.result?.kind, 'failed')
  assert.deepEqual(await refused.events(), ['started:调用模型', 'failed:Select an available model before sending a message.'])

  const steering = harness({ prompt: (mode) => { if (mode === 'steer') throw new Error('prompt rejected') } })
  await steering.tracker.send(SESSION, '第一步', 'add')
  steering.turn('start')
  await assert.rejects(steering.tracker.send(SESSION, '第二步', 'add'), WorkError)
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
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).events.some(event => event.speak === true), false)
  // A turn that starts later in a session someone reads counts as work too.
  h.turn('start')
  assert.deepEqual((await h.events()).at(-1), 'started')
})

test('a held read returns with the next event, and a stale position restarts', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '整理下载目录', 'add')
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

test('work the user typed on screen is noted but not spoken of, until the assistant joins it', async () => {
  const h = harness()
  await h.tracker.wait(SESSION, 0, 0)
  h.turn('start')
  h.types('把这三个用例修掉')
  const typing = (await h.tracker.wait(SESSION, 0, 0)).work
  assert.equal(typing.origin, 'screen')
  assert.equal(typing.instruction, '把这三个用例修掉')
  h.session.pending = ['approval']
  await h.advance(POLL_MS)
  h.session.pending = []
  h.says('都修好了')
  h.turn('end')
  await h.advance(POLL_MS)
  const first = (await h.tracker.wait(SESSION, 0, 0)).events
  assert.deepEqual(first.map(event => event.kind), ['started', 'typed', 'waiting', 'done'])
  assert.equal(first.some(event => event.speak === true), false)
  assert.deepEqual(h.record, ['notice:typed:把这三个用例修掉', 'notice:waiting:approval', 'notice:done:都修好了'])
  // Messages of the assistant itself and of other sources are not typed messages.
  h.tracker.onEvent(SESSION, { type: 'user/message', data: { content: [{ type: 'text', text: 'x' }], source: { kind: 'user', rpcId: 'dsh-livechat:r9' } } })
  h.tracker.onEvent(SESSION, { type: 'user/message', data: { content: [{ type: 'text', text: 'job done' }], source: { kind: 'job' } } })
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).events.length, first.length)
  // Once the assistant adds to work the user started, the outcome is the assistant's to tell.
  h.turn('start')
  h.types('再跑一遍测试')
  assert.equal((await h.tracker.send(SESSION, '顺便更新快照', 'add')).work.origin, 'voice')
  h.says('测试通过')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).events.at(-1)?.speak, true)
})

test('who asks for a stop decides whether the assistant speaks of it', async () => {
  const screen = harness()
  await screen.tracker.send(SESSION, '跑一个很长的任务', 'add')
  screen.turn('start')
  await screen.tracker.stop(SESSION, 'screen')
  const byScreen = (await screen.tracker.wait(SESSION, 0, 0)).events
  assert.deepEqual(byScreen.slice(1).map(event => `${event.kind}:${String(event.speak === true)}`), ['stopping:false', 'stopped:false'])
  assert.deepEqual(screen.record.slice(1), ['notice:stopped:@dsh-livechat:r1'])

  const voice = harness()
  await voice.tracker.wait(SESSION, 0, 0)
  voice.turn('start')
  voice.types('用户自己发起的任务')
  await voice.tracker.stop(SESSION, 'voice')
  const byVoice = (await voice.tracker.wait(SESSION, 0, 0)).events
  assert.deepEqual(byVoice.slice(-2).map(event => `${event.kind}:${String(event.speak === true)}`), ['stopping:false', 'stopped:true'])
  assert.deepEqual(voice.record.slice(-2), ['action:stop:', 'notice:stopped:'])

  const stuck = harness()
  await stuck.tracker.send(SESSION, '停不下来的任务', 'add')
  stuck.turn('start')
  stuck.cancellable.value = false
  await stuck.tracker.stop(SESSION, 'screen')
  await stuck.advance(STOP_GIVE_UP_MS + STOP_POLL_MS)
  assert.deepEqual((await stuck.tracker.wait(SESSION, 0, 0)).events.at(-1)?.speak, undefined)
  assert.equal(stuck.record.at(-1), 'notice:stuck:@dsh-livechat:r1')
})

test('a typed message queued behind the assistant\'s turn gets its own outcome, and the assistant speaks of its own turn only', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '写一段三国演义书评', 'add')
  h.turn('start')
  h.tracker.onEvent(SESSION, { type: 'user/message', data: { content: [{ type: 'text', text: '写一段三国演义书评' }], source: { kind: 'user', rpcId: 'dsh-livechat:r1' } } })
  await h.tracker.send(SESSION, '改成水浒传', 'add')
  // The user types while the turn runs: the message waits in the queue.
  h.session.queued = 1
  h.says('水浒传书评：聚义与招安。')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.phase, 'running', 'the queued message keeps the work going')
  h.turn('start')
  h.types('顺便看一下数据库插件有哪些数据源')
  const between = (await h.tracker.wait(SESSION, 0, 0)).work
  assert.equal(between.origin, 'screen')
  assert.equal(between.instruction, '顺便看一下数据库插件有哪些数据源')
  assert.deepEqual(between.result, { kind: 'done', text: '水浒传书评：聚义与招安。', time: between.result?.time })
  h.says('已配置 5 个数据源。')
  h.turn('end')
  await h.advance(POLL_MS)
  const events = (await h.tracker.wait(SESSION, 0, 0)).events
  assert.deepEqual(events.map(event => `${event.kind}:${String(event.speak === true)}:${event.text ?? ''}`), [
    'started:false:写一段三国演义书评',
    'merged:false:改成水浒传',
    'done:true:水浒传书评：聚义与招安。',
    'typed:false:顺便看一下数据库插件有哪些数据源',
    'done:false:已配置 5 个数据源。',
  ])
  // The typed message and its outcome are not linked to the assistant's message.
  assert.deepEqual(h.record, [
    'action:start:写一段三国演义书评@dsh-livechat:r1',
    'action:add:改成水浒传@dsh-livechat:r1',
    'notice:done:水浒传书评：聚义与招安。@dsh-livechat:r1',
    'notice:typed:顺便看一下数据库插件有哪些数据源',
    'notice:done:已配置 5 个数据源。',
  ])
})

test('a turn no message opens keeps the origin of the turn before it', async () => {
  const h = harness()
  await h.tracker.send(SESSION, '在后台跑测试，跑完告诉我', 'add')
  h.turn('start')
  h.says('已在后台启动。')
  h.turn('end')
  await h.advance(POLL_MS)
  // The background job finishes and its notice opens a turn by itself.
  h.turn('start')
  h.tracker.onEvent(SESSION, { type: 'user/message', data: { content: [{ type: 'text', text: 'job finished' }], source: { kind: 'job' } } })
  h.says('测试全部通过。')
  h.turn('end')
  await h.advance(POLL_MS)
  const events = (await h.tracker.wait(SESSION, 0, 0)).events
  assert.deepEqual(events.map(event => `${event.kind}:${String(event.speak === true)}`), ['started:false', 'done:true', 'started:false', 'done:true'])
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).work.instruction, '在后台跑测试，跑完告诉我')
  // A message the user then types opens a turn of the user's own.
  h.turn('start')
  h.types('把报告发我')
  h.says('报告在 out/report.md。')
  h.turn('end')
  await h.advance(POLL_MS)
  assert.equal((await h.tracker.wait(SESSION, 0, 0)).events.at(-1)?.speak, undefined)
})
