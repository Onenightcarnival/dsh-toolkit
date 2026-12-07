import test from 'node:test'
import assert from 'node:assert/strict'
import type { CaptureOptions } from '../../voice/src/client/capture.ts'
import { LiveController, type LiveDeps, type SessionEvents, type SessionLike } from '../src/client/controller.ts'
import type { LiveStatus, LiveTask, TranscriptEntry } from '../src/protocol.ts'

const STATUS: LiveStatus = {
  ok: true,
  configured: true,
  credentials: ['GOOGLE_API_KEY'],
  tasks: true,
  settings: { model: 'm', voice: 'v', instructions: '', taskProvider: '', taskModel: '' },
}

type Events = SessionEvents

interface Harness {
  controller: LiveController
  log: string[]
  stored: Array<{ session: string; entries: readonly TranscriptEntry[] }>
  player: { playing: boolean; idle?: () => void }
  timers: Array<() => void>
  /** Session double: connection counter and what was sent to the model. */
  link: { connection: number; live: boolean }
  /** Tasks by id, settled by the test. */
  tasks: Map<string, LiveTask>
  shown: { value: boolean }
  /** Events of the latest session. */
  events(): Events
  /** Feed one 20 ms microphone frame. */
  frame(): void
  settle(): Promise<void>
}

function harness(overrides: Partial<LiveDeps> = {}): Harness {
  const log: string[] = []
  const stored: Harness['stored'] = []
  const player: Harness['player'] = { playing: false }
  const timers: Array<() => void> = []
  const link = { connection: 1, live: true }
  const tasks = new Map<string, LiveTask>()
  const shown = { value: false }
  let capture: CaptureOptions | undefined
  let events: Events | undefined
  let clock = 1000
  const controller = new LiveController({
    createCapture: () => ({
      start: async (options) => { capture = options },
      stop: () => { log.push('capture.stop') },
    }),
    createPlayer: (onIdle) => {
      player.idle = onIdle
      return {
        get playing() { return player.playing },
        enqueue: (bytes, rate) => {
          player.playing = true
          log.push(`play:${String(bytes.length)}@${String(rate)}`)
        },
        stop: () => {
          player.playing = false
          log.push('player.stop')
        },
        dispose: () => { log.push('player.dispose') },
      }
    },
    createSession: (next): SessionLike => {
      events = next
      return {
        get connection() { return link.connection },
        start: () => { log.push('session.start') },
        stop: () => { log.push('session.stop') },
        sendAudio: (pcm) => { log.push(`send:${String(pcm.length)}`) },
        pauseAudio: () => { log.push('pause') },
        respond: (call, response) => {
          log.push(`respond:${call.id}:${JSON.stringify(response)}`)
          return link.live
        },
        sendText: (text) => {
          log.push(`text:${text}`)
          return link.live
        },
      }
    },
    status: async () => STATUS,
    transcript: async () => [],
    appendTranscript: async (session, entries) => { stored.push({ session, entries }) },
    clearTranscript: async (session) => { log.push(`clear:${session}`) },
    startTask: async (session, instruction) => {
      const task: LiveTask = { id: `t${String(tasks.size + 1)}`, session, instruction, state: 'running', output: '', startedAt: 0 }
      tasks.set(task.id, task)
      log.push(`task.start:${instruction}`)
      return task
    },
    readTask: async (id) => {
      const task = tasks.get(id)
      if (task === undefined) throw new Error('unknown task')
      return task
    },
    cancelTask: async (id) => {
      log.push(`task.cancel:${id}`)
      return tasks.get(id) as LiveTask
    },
    isShown: () => shown.value,
    now: () => clock++,
    later: (_ms, run) => {
      timers.push(run)
      return () => undefined
    },
    ...overrides,
  })
  return {
    controller, log, stored, player, timers, link, tasks, shown,
    events: () => {
      assert.ok(events)
      return events
    },
    frame: () => { capture?.onFrame(new Float32Array(320).fill(0.5)) },
    settle: async () => { for (let turn = 0; turn < 10; turn += 1) await Promise.resolve() },
  }
}

async function live(overrides: Partial<LiveDeps> = {}): Promise<Harness> {
  const h = harness(overrides)
  await h.controller.start('s1')
  h.events().onState('live')
  return h
}

test('a call needs a configured key', async () => {
  const h = harness({ status: async () => ({ ...STATUS, configured: false }) })
  await h.controller.start('s1')
  assert.deepEqual(h.controller.getSnapshot(), { phase: 'idle', muted: false, speaking: false, transcripts: {}, error: { code: 'unconfigured', detail: 'GOOGLE_API_KEY' } })
})

test('a microphone failure ends the attempt with its reason', async () => {
  const h = harness({ createCapture: () => ({ start: async () => { throw new Error('Permission denied') }, stop: () => undefined }) })
  await h.controller.start('s1')
  assert.deepEqual(h.controller.getSnapshot().error, { code: 'microphone', detail: 'Permission denied' })
  assert.equal(h.controller.getSnapshot().phase, 'idle')
})

test('microphone frames are sent in 80 ms messages once the call is live', async () => {
  const h = harness()
  await h.controller.start('s1')
  assert.equal(h.controller.getSnapshot().phase, 'connecting')
  for (let count = 0; count < 4; count += 1) h.frame()
  assert.deepEqual(h.log, ['session.start'])
  h.events().onState('live')
  for (let count = 0; count < 9; count += 1) h.frame()
  assert.deepEqual(h.log, ['session.start', 'send:2560', 'send:2560'])
})

test('muting pauses the stream and drops buffered frames', async () => {
  const h = await live()
  h.frame()
  h.controller.setMuted(true)
  assert.equal(h.controller.getSnapshot().muted, true)
  for (let count = 0; count < 8; count += 1) h.frame()
  h.controller.setMuted(false)
  for (let count = 0; count < 4; count += 1) h.frame()
  assert.deepEqual(h.log, ['session.start', 'pause', 'send:2560'])
})

test('reply audio plays and marks the call as speaking until playback ends', async () => {
  const h = await live()
  h.events().onAudio(Uint8Array.of(0, 0, 0, 0), 24000)
  assert.equal(h.controller.getSnapshot().speaking, true)
  h.player.idle?.()
  assert.equal(h.controller.getSnapshot().speaking, false)
  assert.ok(h.log.includes('play:4@24000'))
})

test('transcripts accumulate per side and are stored when the turn completes', async () => {
  const h = await live()
  const { onTranscript, onTurnComplete } = h.events()
  onTranscript('user', '今天')
  onTranscript('model', '今天')
  onTranscript('user', '天气怎么样')
  onTranscript('model', '是晴天。')
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1, [
    { role: 'user', text: '今天天气怎么样', time: 1000, open: true },
    { role: 'model', text: '今天是晴天。', time: 1001, open: true },
  ])
  onTurnComplete()
  const closed = [{ role: 'user', text: '今天天气怎么样', time: 1000 }, { role: 'model', text: '今天是晴天。', time: 1001 }]
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1, closed)
  assert.deepEqual(h.stored, [{ session: 's1', entries: closed }])
  onTranscript('user', '谢谢')
  assert.equal(h.controller.getSnapshot().transcripts.s1?.length, 3)
})

test('an interruption silences playback and marks the cut-off reply', async () => {
  const h = await live()
  h.events().onTranscript('user', '讲个故事')
  h.events().onAudio(Uint8Array.of(0, 0), 24000)
  h.events().onTranscript('model', '从前有座山')
  h.events().onInterrupted()
  assert.ok(h.log.includes('player.stop'))
  assert.equal(h.controller.getSnapshot().speaking, false)
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1, [
    { role: 'user', text: '讲个故事', time: 1000 },
    { role: 'model', text: '从前有座山', time: 1001, interrupted: true },
  ])
})

test('a connection failure ends the call, releases the devices and reports the reason', async () => {
  const h = await live()
  h.events().onTranscript('model', '说到一半')
  h.events().onState('closed', 'connection closed (1006)')
  const state = h.controller.getSnapshot()
  assert.equal(state.phase, 'idle')
  assert.deepEqual(state.error, { code: 'connection', detail: 'connection closed (1006)' })
  assert.deepEqual(state.transcripts.s1, [{ role: 'model', text: '说到一半', time: 1000 }])
  assert.ok(h.log.includes('capture.stop') && h.log.includes('player.dispose'))
})

test('stop ends the call and later events are ignored', async () => {
  const h = await live()
  const events = h.events()
  h.controller.stop()
  events.onTranscript('user', '迟到的文字')
  events.onState('reconnecting')
  assert.deepEqual(h.controller.getSnapshot(), { phase: 'idle', muted: false, speaking: false, transcripts: {} })
  assert.ok(h.log.includes('session.stop'))
})

test('the stored transcript loads once and precedes live entries', async () => {
  let reads = 0
  const h = harness({
    transcript: async () => {
      reads += 1
      return [{ role: 'user', text: '上次的话', time: 1 }]
    },
  })
  const release = h.controller.attach('s1')
  h.controller.attach('s1')
  await h.settle()
  await h.controller.start('s1')
  h.events().onState('live')
  h.events().onTranscript('user', '这次的话')
  assert.equal(reads, 1)
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1?.map(entry => entry.text), ['上次的话', '这次的话'])
  release()
  h.timers.shift()?.()
  assert.equal(h.controller.getSnapshot().phase, 'live')
})

test('the call ends when the last control of its session stays released', async () => {
  const h = harness()
  const release = h.controller.attach('s1')
  await h.controller.start('s1')
  h.events().onState('live')
  release()
  release()
  assert.equal(h.timers.length, 1)
  h.timers[0]?.()
  assert.equal(h.controller.getSnapshot().phase, 'idle')
})

test('a control that mounts again within the grace period keeps the call', async () => {
  const h = harness()
  const release = h.controller.attach('s1')
  await h.controller.start('s1')
  h.events().onState('live')
  release()
  h.controller.attach('s1')
  h.timers[0]?.()
  assert.equal(h.controller.getSnapshot().phase, 'live')
})

test('a transcript that fails to load is reported and retried on the next attach', async () => {
  let fail = true
  const h = harness({
    transcript: async () => {
      if (fail) throw new Error('HTTP 500')
      return []
    },
  })
  h.controller.attach('s1')
  await h.settle()
  assert.deepEqual(h.controller.getSnapshot().error, { code: 'history', detail: 'HTTP 500' })
  fail = false
  h.controller.attach('s1')
  await h.settle()
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1, [])
})

test('clearing removes the stored and shown transcript, except during that session\'s call', async () => {
  const h = harness({ transcript: async () => [{ role: 'user', text: '旧记录', time: 1 }] })
  h.controller.attach('s1')
  await h.settle()
  await h.controller.start('s1')
  h.events().onState('live')
  await h.controller.clear('s1')
  assert.equal(h.controller.getSnapshot().transcripts.s1?.length, 1)
  h.controller.stop()
  await h.controller.clear('s1')
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1, [])
  assert.deepEqual(h.log.filter(entry => entry.startsWith('clear')), ['clear:s1'])
})

test('run_task starts a task, shows it and answers the call when the task settles', async () => {
  const h = await live()
  h.log.length = 0
  h.events().onToolCall({ id: 'c1', name: 'run_task', args: { instruction: ' 列出文件 ' } })
  await h.settle()
  assert.deepEqual(h.controller.getSnapshot().task, { id: 't1', instruction: '列出文件' })
  h.events().onToolCall({ id: 'c2', name: 'task_status', args: {} })
  await h.settle()
  h.tasks.set('t1', { ...h.tasks.get('t1') as LiveTask, state: 'done', output: '共 3 个文件。' })
  await h.settle()
  assert.equal(h.controller.getSnapshot().task, undefined)
  assert.deepEqual(h.log, [
    'task.start:列出文件',
    'respond:c2:{"state":"running","latest":""}',
    'respond:c1:{"result":"共 3 个文件。","scheduling":"WHEN_IDLE"}',
  ])
})

test('a failed or cancelled task and a missing instruction are reported to the model', async () => {
  const h = await live()
  h.log.length = 0
  h.events().onToolCall({ id: 'c0', name: 'run_task', args: {} })
  await h.settle()
  h.events().onToolCall({ id: 'c1', name: 'run_task', args: { instruction: 'a' } })
  await h.settle()
  h.events().onToolCall({ id: 'c2', name: 'cancel_task', args: {} })
  await h.settle()
  h.tasks.set('t1', { ...h.tasks.get('t1') as LiveTask, state: 'cancelled' })
  await h.settle()
  h.events().onToolCall({ id: 'c3', name: 'run_task', args: { instruction: 'b' } })
  await h.settle()
  h.tasks.set('t2', { ...h.tasks.get('t2') as LiveTask, state: 'failed', error: 'model unavailable' })
  await h.settle()
  h.events().onToolCall({ id: 'c4', name: 'task_status', args: {} })
  h.events().onToolCall({ id: 'c5', name: 'nope', args: {} })
  await h.settle()
  assert.deepEqual(h.log, [
    'respond:c0:{"error":"instruction is required."}',
    'task.start:a',
    'task.cancel:t1',
    'respond:c2:{"result":"The task is being cancelled."}',
    'respond:c1:{"result":"The task was cancelled.","scheduling":"WHEN_IDLE"}',
    'task.start:b',
    'respond:c3:{"error":"model unavailable","scheduling":"WHEN_IDLE"}',
    'respond:c4:{"result":"No task is running."}',
    'respond:c5:{"error":"Unknown function nope."}',
  ])
})

test('the outcome of a withdrawn call or of a call from an earlier connection goes in as text', async () => {
  const h = await live()
  h.log.length = 0
  h.events().onToolCall({ id: 'c1', name: 'run_task', args: { instruction: '查天气' } })
  await h.settle()
  h.events().onToolCancel(['c1'])
  h.tasks.set('t1', { ...h.tasks.get('t1') as LiveTask, state: 'done', output: '晴' })
  await h.settle()
  h.events().onToolCall({ id: 'c2', name: 'run_task', args: { instruction: '查日期' } })
  await h.settle()
  h.link.connection = 2
  h.tasks.set('t2', { ...h.tasks.get('t2') as LiveTask, state: 'done', output: '周一' })
  await h.settle()
  assert.deepEqual(h.log, [
    'task.start:查天气',
    'text:[Result of the task "查天气"] {"result":"晴"}',
    'task.start:查日期',
    'text:[Result of the task "查日期"] {"result":"周一"}',
  ])
})

test('a task start that is refused answers the call with the reason', async () => {
  const h = await live({ startTask: async () => { throw new Error('a task is already running in this session') } })
  h.log.length = 0
  h.events().onToolCall({ id: 'c1', name: 'run_task', args: { instruction: 'x' } })
  await h.settle()
  assert.deepEqual(h.log, ['respond:c1:{"error":"a task is already running in this session"}'])
})

test('a call whose control unmounted stays while its session is shown and ends once it is not', async () => {
  const h = harness()
  const release = h.controller.attach('s1')
  await h.controller.start('s1')
  h.events().onState('live')
  h.shown.value = true
  release()
  h.timers.shift()?.()
  assert.equal(h.controller.getSnapshot().phase, 'live')
  assert.equal(h.timers.length, 1)
  h.shown.value = false
  h.timers.shift()?.()
  assert.equal(h.controller.getSnapshot().phase, 'idle')
})
