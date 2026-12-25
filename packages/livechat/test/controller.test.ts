import test from 'node:test'
import assert from 'node:assert/strict'
import type { CaptureOptions } from '../../voice/src/client/capture.ts'
import { EXCHANGE_IDLE_MS, isSpeech, LiveController, PROGRESS_NOTE_MS, USER_QUIET_MS, type LiveDeps, type SessionEvents, type SessionLike, type SpeechEntry } from '../src/client/controller.ts'
import {
  DEFAULT_SETTINGS, type ComputerEvent, type ComputerMessage, type LiveStatus, type RecordEntry, type WorkCommand, type WorkEvent, type WorkEventKind, type WorkOrigin, type WorkOutcome,
  type WorkSnapshot,
} from '../src/protocol.ts'

const STATUS: LiveStatus = {
  ok: true,
  configured: true,
  credentials: ['GOOGLE_API_KEY'],
  providers: {
    gemini: { configured: true, credentials: ['GOOGLE_API_KEY'] }, qwen: { configured: false, credentials: ['DASHSCOPE_API_KEY'] },
    doubao: { configured: false, credentials: ['VOLCENGINE_SPEECH_API_KEY'] },
    gpt: { configured: false, credentials: ['OPENAI_API_KEY'] },
    gptlive: { configured: false, credentials: ['OPENAI_API_KEY'] },
    geminiduplex: { configured: true, credentials: ['GOOGLE_API_KEY'] },
    qwenlive: { configured: false, credentials: ['DASHSCOPE_API_KEY'] },
  },
  tasks: true,
  computer: false,
  settings: DEFAULT_SETTINGS,
}

const IDLE: WorkSnapshot = { phase: 'idle', origin: 'screen', instruction: '', progress: '', jobs: 0, seq: 0 }

function event(seq: number, kind: WorkEventKind, text?: string, speak?: true): WorkEvent {
  return { seq, kind, time: 0, ...(text === undefined ? {} : { text }), ...(speak === true ? { speak } : {}) }
}

type Events = SessionEvents

interface Harness {
  controller: LiveController
  log: string[]
  stored: Array<{ session: string; entries: readonly RecordEntry[] }>
  player: { playing: boolean; idle?: () => void }
  timers: Array<() => void>
  shown: { value: boolean }
  clock: { value: number }
  /** Commands the controller sent, as `by:action:instruction`. */
  commands: string[]
  /** What the next command returns. */
  reply: { work: WorkSnapshot; outcome: WorkOutcome }
  /** Whether the session takes a note. */
  takesNotes: { value: boolean }
  /** Answer the held work read. */
  push(work: WorkSnapshot, events?: readonly WorkEvent[]): Promise<void>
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
  const shown = { value: false }
  let capture: CaptureOptions | undefined
  let events: Events | undefined
  const clock = { value: 1000 }
  const commands: string[] = []
  const takesNotes = { value: true }
  let work = IDLE
  const held: Array<(value: { work: WorkSnapshot; events: readonly WorkEvent[] }) => void> = []
  const h = { reply: { work: IDLE, outcome: 'none' as WorkOutcome } }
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
        start: () => { log.push('session.start') },
        stop: () => { log.push('session.stop') },
        sendAudio: (pcm) => { log.push(`send:${String(pcm.length)}`) },
        pauseAudio: () => { log.push('pause') },
        respond: (call, response) => { log.push(`respond:${call.name}:${String(response.result)}`) },
        note: (note) => {
          if (takesNotes.value) log.push(`note${note.announce ? '!' : ''}:${note.text}`)
          return takesNotes.value
        },
        seed: (turns) => {
          log.push(`seed:${turns.map(turn => `${turn.role}=${turn.text}`).join(' | ')}`)
          return true
        },
      }
    },
    work: async (_session, _after, waitMs, signal) => waitMs === 0
      ? { work, events: [] }
      : await new Promise((resolve, reject) => {
        held.push(resolve)
        signal.addEventListener('abort', () => { reject(new Error('aborted')) })
      }),
    command: async (_session: string, action: WorkCommand, by: WorkOrigin, instruction?: string) => {
      commands.push(instruction === undefined ? `${by}:${action}` : `${by}:${action}:${instruction}`)
      work = h.reply.work
      return h.reply
    },
    status: async () => STATUS,
    transcript: async () => [],
    appendTranscript: async (session, entries) => { stored.push({ session, entries }) },
    clearTranscript: async (session) => { log.push(`clear:${session}`) },
    isShown: () => shown.value,
    now: () => clock.value,
    later: (_ms, run) => {
      timers.push(run)
      return () => undefined
    },
    ...overrides,
  })
  const settle = async (): Promise<void> => { for (let turn = 0; turn < 10; turn += 1) await Promise.resolve() }
  return Object.assign(h, {
    controller, log, stored, player, timers, shown, clock, commands, takesNotes,
    events: () => {
      assert.ok(events)
      return events
    },
    frame: () => { capture?.onFrame(new Float32Array(320).fill(0.5)) },
    settle,
    push: async (next: WorkSnapshot, list: readonly WorkEvent[] = []) => {
      await settle()
      work = next
      held.shift()?.({ work: next, events: list })
      await settle()
    },
  })
}

/** The utterances of the test session's record. */
function speech(h: Harness): SpeechEntry[] {
  return (h.controller.getSnapshot().transcripts.s1 ?? []).filter(isSpeech)
}

/** The stored batches that hold utterances. */
function storedSpeech(h: Harness): Harness['stored'] {
  return h.stored.filter(batch => batch.entries.every(entry => !('kind' in entry)))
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
  assert.deepEqual(h.controller.getSnapshot(), {
    phase: 'idle', muted: false, speaking: false, transcripts: {}, work: {}, panels: [], error: { code: 'unconfigured', detail: 'GOOGLE_API_KEY' },
  })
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
  assert.deepEqual(speech(h), [
    { role: 'user', text: '今天天气怎么样', time: 1000, open: true },
    { role: 'model', text: '今天是晴天。', time: 1000, open: true },
  ])
  onTurnComplete()
  const closed = [{ role: 'user', text: '今天天气怎么样', time: 1000 }, { role: 'model', text: '今天是晴天。', time: 1000 }]
  assert.deepEqual(speech(h), closed)
  assert.deepEqual(storedSpeech(h), [{ session: 's1', entries: closed }])
  onTranscript('user', '谢谢')
  assert.equal(speech(h).length, 3)
})

test('an interruption silences playback and marks the cut-off reply', async () => {
  const h = await live()
  h.events().onTranscript('user', '讲个故事')
  h.events().onAudio(Uint8Array.of(0, 0), 24000)
  h.events().onTranscript('model', '从前有座山')
  h.events().onInterrupted()
  assert.ok(h.log.includes('player.stop'))
  assert.equal(h.controller.getSnapshot().speaking, false)
  assert.deepEqual(speech(h), [
    { role: 'user', text: '讲个故事', time: 1000 },
    { role: 'model', text: '从前有座山', time: 1000, interrupted: true },
  ])
})

test('a connection failure ends the call, releases the devices and reports the reason', async () => {
  const h = await live()
  h.events().onTranscript('model', '说到一半')
  h.events().onState('closed', 'connection closed (1006)')
  const state = h.controller.getSnapshot()
  assert.equal(state.phase, 'idle')
  assert.deepEqual(state.error, { code: 'connection', detail: 'connection closed (1006)' })
  assert.deepEqual(speech(h), [{ role: 'model', text: '说到一半', time: 1000 }])
  assert.ok(h.log.includes('capture.stop') && h.log.includes('player.dispose'))
})

test('stop ends the call and later events are ignored', async () => {
  const h = await live()
  const events = h.events()
  h.controller.stop()
  events.onTranscript('user', '迟到的文字')
  events.onState('reconnecting')
  await h.settle()
  assert.deepEqual(h.controller.getSnapshot(), {
    phase: 'idle', muted: false, speaking: false, work: { s1: IDLE }, panels: [],
    transcripts: { s1: [{ kind: 'call', event: 'start', time: 1000 }, { kind: 'call', event: 'end', time: 1000 }] },
  })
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
  assert.deepEqual(speech(h).map(entry => entry.text), ['上次的话', '这次的话'])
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
  assert.equal(speech(h).length, 1)
  h.controller.stop()
  await h.controller.clear('s1')
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1, [])
  assert.deepEqual(h.log.filter(entry => entry.startsWith('clear')), ['clear:s1'])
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

const RUNNING: WorkSnapshot = { phase: 'running', origin: 'voice', instruction: '整理下载目录', progress: '', jobs: 0, seq: 1 }

function call(name: string, instruction?: string): { id: string; name: string; args: Record<string, unknown> } {
  return { id: `call-${name}`, name, args: instruction === undefined ? {} : { instruction } }
}

/** Notes and function replies the session received. */
function told(h: Harness): string[] {
  return h.log.filter(entry => entry.startsWith('note') || entry.startsWith('respond'))
}

test('send_task hands the instruction to the workspace and answers at once', async () => {
  const h = await live()
  h.reply = { work: RUNNING, outcome: 'started' }
  h.events().onFunctionCall(call('send_task', ' 整理下载目录 '))
  await h.settle()
  assert.deepEqual(h.commands, ['voice:add:整理下载目录'])
  assert.deepEqual(told(h), ['respond:send_task:Started. The agent is working; the workspace reports the outcome later.'])
  assert.equal(h.controller.getSnapshot().work.s1?.phase, 'running')
  // The event behind the reply is not told a second time.
  await h.push(RUNNING, [event(1, 'started', '整理下载目录')])
  assert.equal(told(h).length, 1)
})

test('a task function without its instruction is answered without a command', async () => {
  const h = await live()
  h.events().onFunctionCall(call('send_task'))
  await h.settle()
  assert.deepEqual(h.commands, [])
  assert.deepEqual(told(h), ['respond:send_task:The instruction is empty; nothing was taken.'])
})

test('send_task passes its mode on, and an unknown one joins the work', async () => {
  const h = await live()
  h.reply = { work: RUNNING, outcome: 'queued' }
  for (const mode of ['next', 'replace', 'later']) h.events().onFunctionCall({ id: mode, name: 'send_task', args: { instruction: '跑一遍测试', mode } })
  await h.settle()
  await h.settle()
  assert.deepEqual(h.commands, ['voice:next:跑一遍测试', 'voice:replace:跑一遍测试', 'voice:add:跑一遍测试'])
})

test('task_status gives the full result when asked for detail', async () => {
  const h = await live()
  await h.push({ ...IDLE, seq: 1, result: { kind: 'done', text: 'x'.repeat(4000), time: 5 } })
  h.events().onFunctionCall({ id: 'brief', name: 'task_status', args: {} })
  h.events().onFunctionCall({ id: 'full', name: 'task_status', args: { detail: true } })
  await h.settle()
  await h.settle()
  const [brief, full] = told(h)
  assert.ok(brief?.endsWith(`${'x'.repeat(1500)}…`) && !brief.includes('x'.repeat(1501)))
  assert.ok(full?.endsWith('x'.repeat(4000)))
})

test('a command the workspace refuses is answered with its reason', async () => {
  const h = await live({ command: async () => { throw new Error('tasks are not available in this composition') } })
  h.events().onFunctionCall(call('send_task', '查资料'))
  await h.settle()
  assert.deepEqual(told(h), ['respond:send_task:The workspace did not take the request: tasks are not available in this composition'])
})

test('native Doubao receives every update during playback and user speech without a turn timer', async () => {
  const h = await live({ status: async () => ({ ...STATUS, settings: { ...DEFAULT_SETTINGS, provider: 'doubao' } }) })
  h.events().onUserUtterance('继续')
  h.events().onAudio(Uint8Array.of(0, 0), 24000)
  await h.push({ ...RUNNING, seq: 3 }, [event(2, 'progress', '读取'), event(3, 'progress', '整理')])
  await h.push({ ...IDLE, seq: 4 }, [event(4, 'done', '完成', true)])
  assert.deepEqual(told(h), ['note:Progress: 读取', 'note:Progress: 整理', 'note!:The work is finished. Result: 完成'])
  assert.equal(h.controller.getSnapshot().speaking, true)
  assert.equal(h.timers.length, 0)
  h.events().onTurnComplete()
  h.player.idle?.()
  assert.equal(told(h).length, 3)
})

test('turn-based Doubao and other providers defer updates until an exchange ends', async () => {
  for (const provider of ['doubao', 'gemini', 'qwen', 'gpt'] as const) {
    const settings = { ...DEFAULT_SETTINGS, provider, doubaoMode: provider === 'doubao' ? 'turn' as const : 'duplex' as const }
    const h = await live({ status: async () => ({ ...STATUS, settings }) })
    h.events().onUserUtterance('继续')
    await h.push(RUNNING, [event(1, 'progress', '读取')])
    assert.deepEqual(told(h), [])
    h.events().onTurnComplete()
    assert.deepEqual(told(h), ['note:Progress: 读取'])
    h.controller.stop()
  }
})

test('a result is announced once the model and the user are silent', async () => {
  const h = await live()
  await h.push(RUNNING, [])
  h.events().onTranscript('user', '顺便问一下')
  h.events().onAudio(Uint8Array.of(0, 0), 24000)
  const done: WorkSnapshot = { phase: 'idle', origin: 'voice', instruction: '整理下载目录', progress: '', jobs: 0, seq: 2, result: { kind: 'done', text: '已整理 12 个文件。', time: 5 } }
  await h.push(done, [event(2, 'done', '已整理 12 个文件。', true)])
  assert.deepEqual(told(h), [], 'the model is speaking')
  h.player.playing = false
  h.player.idle?.()
  h.events().onTurnComplete()
  assert.deepEqual(told(h), [], 'the user spoke a moment ago')
  h.clock.value += USER_QUIET_MS
  h.timers.pop()?.()
  assert.deepEqual(told(h), ['note!:The work is finished. Result: 已整理 12 个文件。'])
})

test('a note waits for the open exchange to end, and progress is throttled', async () => {
  const h = await live()
  h.events().onTranscript('user', '帮我看看进度')
  await h.push({ ...RUNNING, seq: 2 }, [event(2, 'progress', '读取目录')])
  assert.deepEqual(told(h), [], 'the model has not answered the user yet')
  h.events().onTurnComplete()
  assert.deepEqual(told(h), ['note:Progress: 读取目录'])
  await h.push({ ...RUNNING, seq: 3 }, [event(3, 'progress', '移动文件')])
  assert.equal(told(h).length, 1)
  h.clock.value += PROGRESS_NOTE_MS
  await h.push({ ...RUNNING, seq: 4 }, [event(4, 'progress', '写入报告')])
  assert.deepEqual(told(h).slice(1), ['note:Progress: 写入报告'])
})

test('a stop asked by voice is confirmed by voice once the workspace confirms it', async () => {
  const h = await live()
  await h.push(RUNNING, [])
  h.reply = { work: { ...RUNNING, phase: 'stopping', seq: 2 }, outcome: 'stopping' }
  h.events().onFunctionCall(call('stop_task'))
  await h.settle()
  assert.deepEqual(h.commands, ['voice:stop'])
  assert.match(told(h)[0] ?? '', /^respond:stop_task:Stopping; not confirmed yet/)
  h.events().onTurnComplete()
  h.clock.value += USER_QUIET_MS
  const stopped: WorkSnapshot = { phase: 'idle', origin: 'voice', instruction: '整理下载目录', progress: '', jobs: 0, seq: 3, result: { kind: 'stopped', text: '', time: 9 } }
  await h.push(stopped, [event(2, 'stopping'), event(3, 'stopped', undefined, true)])
  assert.deepEqual(told(h).slice(1), ['note!:The work has stopped; nothing is running.'])
})

test('a stop pressed on screen reaches the model as background', async () => {
  const h = await live()
  await h.push(RUNNING, [])
  h.clock.value += USER_QUIET_MS
  h.reply = { work: { ...RUNNING, phase: 'stopping', seq: 2 }, outcome: 'stopping' }
  h.controller.stopWork('s1')
  await h.settle()
  assert.deepEqual(h.commands, ['screen:stop'])
  assert.equal(h.controller.getSnapshot().work.s1?.phase, 'stopping')
  const stopped: WorkSnapshot = { phase: 'idle', origin: 'voice', instruction: '整理下载目录', progress: '', jobs: 0, seq: 3, result: { kind: 'stopped', text: '', time: 9 } }
  await h.push(stopped, [event(2, 'stopping'), event(3, 'stopped')])
  assert.deepEqual(told(h), [
    'note:The user pressed the stop button on screen; the work is stopping. The user wants it stopped: do not start it again.',
    'note:The work has stopped; nothing is running.',
  ])
})

test('a stop the host does not take is reported on screen', async () => {
  const h = harness({ command: async () => { throw new Error('HTTP 503') } })
  h.controller.attach('s1')
  await h.settle()
  h.controller.stopWork('s1')
  await h.settle()
  assert.deepEqual(h.controller.getSnapshot().error, { code: 'work', detail: 'HTTP 503' })
})

test('a result that finds no call is announced when the next call is live', async () => {
  const h = harness()
  h.controller.attach('s1')
  await h.push(RUNNING, [])
  const failed: WorkSnapshot = { phase: 'idle', origin: 'voice', instruction: '整理下载目录', progress: '', jobs: 0, seq: 2, result: { kind: 'failed', text: '磁盘已满', time: 5 } }
  await h.push(failed, [event(2, 'failed', '磁盘已满', true)])
  assert.equal(h.controller.getSnapshot().work.s1?.result?.kind, 'failed')
  h.clock.value += USER_QUIET_MS
  await h.controller.start('s1')
  h.events().onState('live')
  assert.deepEqual(told(h), ['note!:The work failed: 磁盘已满'])
})

test('a call that goes live while work runs tells the model what runs', async () => {
  const h = harness()
  h.controller.attach('s1')
  await h.push({ ...RUNNING, progress: '读取目录' }, [])
  await h.controller.start('s1')
  h.events().onState('live')
  assert.deepEqual(told(h), ['note:The agent is working on: 整理下载目录. Latest progress: 读取目录'])
})

test('a note the session cannot take yet is offered again', async () => {
  const h = await live()
  h.takesNotes.value = false
  await h.push({ ...RUNNING, seq: 2 }, [event(2, 'merged', '顺便去重')])
  assert.deepEqual(told(h), [])
  h.takesNotes.value = true
  h.timers.pop()?.()
  assert.deepEqual(told(h), ['note:Added to the work: 顺便去重'])
})

test('work is followed while a control is mounted and released with it', async () => {
  const h = harness()
  const release = h.controller.attach('s1', false)
  await h.settle()
  assert.deepEqual(h.controller.getSnapshot().work, { s1: IDLE })
  assert.deepEqual(h.controller.getSnapshot().panels, [])
  const panel = h.controller.attach('s1')
  assert.deepEqual(h.controller.getSnapshot().panels, ['s1'])
  panel()
  assert.deepEqual(h.controller.getSnapshot().panels, [])
  release()
  for (const run of h.timers.splice(0)) run()
  await h.push(RUNNING, [])
  assert.deepEqual(h.controller.getSnapshot().work, { s1: IDLE }, 'the released read is dropped')
})

test('work the user started on screen reaches the model as background only', async () => {
  const h = await live()
  h.clock.value += USER_QUIET_MS
  const typing: WorkSnapshot = { phase: 'running', origin: 'screen', instruction: '把这三个用例修掉', progress: '', jobs: 0, seq: 2 }
  await h.push(typing, [event(1, 'started'), event(2, 'typed', '把这三个用例修掉')])
  const done: WorkSnapshot = { ...typing, phase: 'idle', seq: 3, result: { kind: 'done', text: '都修好了', time: 5 } }
  await h.push(done, [event(3, 'done', '都修好了')])
  assert.deepEqual(told(h), [
    'note:The agent started working.',
    'note:The user typed to the agent on screen: 把这三个用例修掉 (Background: do not mention it unless the user asks.)',
    'note:The work is finished. Result: 都修好了 (Background: do not mention it unless the user asks.)',
  ])
})

test('a call starts with the earlier record as memory and marks itself in the record', async () => {
  const earlier: RecordEntry[] = [
    { role: 'user', text: '帮我看看测试', time: 1 },
    { kind: 'action', id: 'a1', action: 'start', text: '排查测试', time: 2, request: 'dsh-livechat:r1' },
    { role: 'model', text: '好的。', time: 3 },
  ]
  const h = harness({ transcript: async () => earlier })
  await h.controller.start('s1')
  h.events().onState('live')
  assert.deepEqual(h.log.filter(entry => entry.startsWith('seed')), [
    'seed:user=[system note] The record of your earlier calls in this session follows. It is what you remember; do not answer it.\n'
    + '帮我看看测试\n[system note] You handed over: 排查测试 | model=好的。',
  ])
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1?.at(-1), { kind: 'call', event: 'start', time: 1000, restored: 3 })
  // A reconnection of the same call hands nothing over again.
  h.events().onState('reconnecting')
  h.events().onState('live')
  assert.equal(h.log.filter(entry => entry.startsWith('seed')).length, 1)
  h.controller.stop()
  assert.deepEqual(h.stored.flatMap(batch => batch.entries).map(entry => 'kind' in entry ? `${entry.kind}:${'event' in entry ? entry.event : ''}` : 'speech'), ['call:start', 'call:end'])
})

test('starting a call waits for the record already loading for its open panel', async () => {
  let finish!: (entries: RecordEntry[]) => void
  let reads = 0
  const h = harness({ transcript: async () => {
    reads += 1
    return await new Promise<RecordEntry[]>((resolve) => { finish = resolve })
  } })
  const detach = h.controller.attach('s1')
  const starting = h.controller.start('s1')
  await h.settle()
  assert.ok(!h.log.includes('session.start'))
  finish([{ role: 'user', text: '先写三国演义', time: 1 }])
  await starting
  h.events().onState('live')
  assert.equal(reads, 1)
  assert.ok(h.log.some(entry => entry.startsWith('seed:') && entry.includes('先写三国演义')))
  h.controller.stop()
  detach()
})

test('a service that takes workspace notes apart is seeded with them as turns of their own', async () => {
  const earlier: RecordEntry[] = [{ role: 'user', text: '帮我看看测试', time: 1 }, { kind: 'action', id: 'a1', action: 'start', text: '排查测试', time: 2 }]
  const seeded: string[] = []
  let events: SessionEvents | undefined
  const h = harness({
    transcript: async () => earlier,
    createSession: (next) => {
      events = next
      return {
        separateNotes: true, start: () => undefined, stop: () => undefined,
        seed: (turns) => {
          seeded.push(...turns.map(turn => turn.role))
          return true
        },
      }
    },
  })
  await h.controller.start('s1')
  events?.onState('live')
  assert.deepEqual(seeded, ['note', 'user', 'note'])
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1?.at(-1), { kind: 'call', event: 'start', time: 1000, restored: 2 })
})

test('a session that opens with its memory gets it before the call starts, and the call takes updates while either side speaks', async () => {
  const order: string[] = []
  let events: Events | undefined
  const h = harness({
    status: async () => ({ ...STATUS, settings: { ...DEFAULT_SETTINGS, provider: 'gptlive' } }),
    transcript: async () => [{ role: 'user', text: '之前的话', time: 1 }],
    createCapture: () => assert.fail('the call carries the microphone itself'),
    createSession: (next) => {
      events = next
      return {
        separateNotes: true, seedsAtStart: true, start: () => { order.push('start') }, stop: () => undefined,
        seed: (turns) => {
          order.push(`seed:${String(turns.length)}`)
          return true
        },
        note: (note) => {
          order.push(`note:${note.text}`)
          return true
        },
      }
    },
  })
  await h.controller.start('s1')
  assert.deepEqual(order, ['seed:2', 'start'])
  events?.onState('live')
  assert.deepEqual(order, ['seed:2', 'start'])
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1?.at(-1), { kind: 'call', event: 'start', time: 1000, restored: 1 })

  // Overlapping speech: the user's utterance ends while the model's goes on.
  events?.onTranscript('model', '第一处')
  events?.onTranscript('user', '嗯')
  events?.onUtteranceEnd('user')
  events?.onTranscript('model', '是超时提示')
  events?.onTranscript('user', '对了')
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1?.filter(isSpeech).slice(1).map(({ text, open }) => [text, open === true]), [['第一处是超时提示', true], ['嗯', false], ['对了', true]])
  await h.push(RUNNING, [])
  await h.push(RUNNING, [event(1, 'progress', '读取')])
  assert.equal(order.at(-1), 'note:Progress: 读取')
})

test('memory is not handed over when the setting is off or the record is empty', async () => {
  const off = harness({
    status: async () => ({ ...STATUS, settings: { ...DEFAULT_SETTINGS, restoreMemory: false } }),
    transcript: async () => [{ role: 'user', text: '之前的话', time: 1 }],
  })
  await off.controller.start('s1')
  off.events().onState('live')
  assert.equal(off.log.some(entry => entry.startsWith('seed')), false)
  assert.deepEqual(off.controller.getSnapshot().transcripts.s1?.at(-1), { kind: 'call', event: 'start', time: 1000 })
  const empty = await live()
  assert.equal(empty.log.some(entry => entry.startsWith('seed')), false)
})

test('record entries the host stored show once, and a message can point at its command', async () => {
  const h = await live()
  const action = { kind: 'action' as const, id: 'a1', action: 'start' as const, text: '整理下载目录', time: 3, request: 'dsh-livechat:r1' }
  await h.push(RUNNING, [{ ...event(1, 'started', '整理下载目录'), entry: action }])
  await h.push({ ...RUNNING, seq: 2 }, [{ ...event(1, 'started', '整理下载目录'), entry: action }, event(2, 'progress', '读取目录')])
  assert.deepEqual(h.controller.getSnapshot().transcripts.s1?.filter(entry => 'kind' in entry && entry.kind === 'action'), [action])
  assert.equal(h.stored.some(batch => batch.entries.includes(action)), false, 'the host stored it already')
  h.controller.focusEntry('s1', { request: 'dsh-livechat:r1' })
  h.controller.focusEntry('s1', { request: 'dsh-livechat:r1' })
  assert.deepEqual(h.controller.getSnapshot().focus, { sessionId: 's1', request: 'dsh-livechat:r1', serial: 2 })
  h.controller.focusEntry('s1', { text: '顺便去重' })
  assert.deepEqual(h.controller.getSnapshot().focus, { sessionId: 's1', text: '顺便去重', serial: 3 })
})

test('a note that arrives between a function call and the reply to its result is held', async () => {
  const h = await live()
  h.reply = { work: RUNNING, outcome: 'started' }
  h.events().onTranscript('user', '跑一下测试')
  h.events().onFunctionCall(call('send_task', '跑一下测试'))
  await h.settle()
  // The user stops on screen before the model has said that the work started.
  await h.push({ ...RUNNING, phase: 'stopping', seq: 2 }, [event(2, 'stopping')])
  assert.equal(told(h).length, 1, 'only the function reply')
  h.events().onAudio(Uint8Array.of(0, 0), 24000)
  h.player.playing = false
  h.player.idle?.()
  assert.equal(told(h).length, 1)
  h.events().onTurnComplete()
  assert.equal(told(h).length, 2)
  // An exchange the model never completes releases the queue by itself.
  h.events().onTranscript('user', '嗯')
  await h.push({ ...RUNNING, phase: 'idle', seq: 3 }, [event(3, 'stopped')])
  assert.equal(told(h).length, 2)
  h.clock.value += EXCHANGE_IDLE_MS
  h.timers.pop()?.()
  assert.equal(told(h).length, 3)
})

test('an announcement never carries background notes: they are handed over apart', async () => {
  const h = await live()
  h.events().onAudio(Uint8Array.of(0, 0), 24000)
  // Queued while the model speaks: the outcome of the assistant's work, then what the user typed meanwhile.
  await h.push({ ...RUNNING, phase: 'idle', seq: 2 }, [event(2, 'done', '读后感写好了', true)])
  await h.push({ ...RUNNING, origin: 'screen', seq: 4 }, [event(3, 'started'), event(4, 'typed', '顺便查一下数据源')])
  assert.deepEqual(told(h), [])
  h.clock.value += USER_QUIET_MS
  h.player.playing = false
  h.player.idle?.()
  h.events().onTurnComplete()
  assert.deepEqual(told(h), [
    'note:The agent started working.\nThe user typed to the agent on screen: 顺便查一下数据源 (Background: do not mention it unless the user asks.)',
    'note!:The work is finished. Result: 读后感写好了',
  ])
})

test('screen belongs to one call, survives microphone mute and releases on stop or late permission', async () => {
  let send!: (image: string) => void
  let end!: () => void
  let grant!: () => void
  const frames: string[] = []
  let stops = 0
  const h = harness({
    createScreen: () => ({
      start: (frame, ended) => new Promise<void>((resolve) => { send = frame; end = ended; grant = resolve }),
      stop: () => { stops++ },
    }),
    createSession: events => ({
      start: () => events.onState('live'), stop: () => {},
      framesPerMessage: 1,
      sendAudio: (pcm) => { frames.push(String(pcm.length)) },
      sendVideoFrame: (image) => { frames.push(image) },
      endVideo: () => { frames.push('end') },
    }),
  })
  const c = h.controller
  await c.start('s1')
  h.frame()
  assert.equal(c.getSnapshot().screen, 'off')
  const sharing = c.shareScreen()
  assert.equal(c.getSnapshot().screen, 'choosing')
  grant()
  await sharing
  assert.equal(c.getSnapshot().screen, 'sharing')
  c.setMuted(true)
  h.frame()
  send('one')
  end()
  send('late')
  assert.equal(c.getSnapshot().screen, 'off')
  const late = c.shareScreen()
  await c.start('s2')
  grant()
  await late
  send('stale')
  assert.equal(c.getSnapshot().screen, 'off')
  assert.deepEqual(frames, ['640', 'one', 'end', 'end'])
  assert.equal(c.getSnapshot().provider, 'gemini')
  assert.equal(stops, 2)
  c.stop()
})

test('a call that reconnects keeps the shared screen and sends no picture meanwhile', async () => {
  let send!: (image: string) => void
  let events: Events | undefined
  const frames: string[] = []
  const h = harness({
    createScreen: () => ({ start: async (frame) => { send = frame }, stop: () => { frames.push('stopped') } }),
    createSession: (next) => {
      events = next
      return { start: () => next.onState('live'), stop: () => undefined, sendVideoFrame: (image) => { frames.push(image) } }
    },
  })
  await h.controller.start('s1')
  await h.controller.shareScreen()
  send('one')
  events?.onState('reconnecting')
  send('lost')
  assert.equal(h.controller.getSnapshot().screen, 'sharing')
  events?.onState('live')
  send('two')
  assert.equal(h.controller.getSnapshot().screen, 'sharing')
  assert.deepEqual(frames, ['one', 'two'])
  h.controller.stop()
  assert.deepEqual(frames, ['one', 'two', 'stopped'])
})

test('a call captures and sends the shared screen at one rate: the prescribed one, or the setting of GPT-Live', async () => {
  const rates: Array<[string, number, number | undefined]> = []
  for (const provider of ['doubao', 'geminiduplex', 'gptlive'] as const) {
    let sent = 0
    const h = harness({
      status: async () => ({ ...STATUS, settings: { ...DEFAULT_SETTINGS, provider, gptLiveFrameRate: 5 } }),
      createScreen: (frameRate) => {
        rates.push([provider, sent, frameRate])
        return { start: async () => undefined, stop: () => undefined }
      },
      createSession: (events, _provider, frameRate) => {
        sent = frameRate
        return { start: () => events.onState('live'), stop: () => undefined, sendVideoFrame: () => undefined }
      },
    })
    await h.controller.start('s1')
    assert.equal(h.controller.getSnapshot().frameRate, sent)
    await h.controller.shareScreen()
    h.controller.stop()
    assert.equal(h.controller.getSnapshot().frameRate, undefined)
  }
  assert.deepEqual(rates, [['doubao', 2, 2], ['geminiduplex', 1, 1], ['gptlive', 5, 5]])
})

test('computer work starts by function, passes on answers, announces its outcome and ends with the call', async () => {
  const said: ComputerMessage[] = []
  let tell!: (event: ComputerEvent) => void
  let stops = 0
  let opened = 0
  const h = harness({
    status: async () => ({ ...STATUS, settings: { ...DEFAULT_SETTINGS, provider: 'gptlive', gptLiveComputer: true } }),
    openComputer: (onEvent) => {
      opened += 1
      tell = onEvent
      return { say: (message) => { said.push(message) }, stop: () => { stops += 1 } }
    },
  })
  const c = h.controller
  await c.start('s1')
  h.events().onState('live')
  const use = async (args: Record<string, unknown>, name = 'use_computer'): Promise<void> => {
    h.events().onFunctionCall({ id: name, name, args })
    await h.settle()
  }
  await use({ goal: '打开备忘录', approval: 'none' })
  assert.deepEqual(c.getSnapshot().computer, { goal: '打开备忘录' })
  tell({ type: 'step', text: '', action: 'click' })
  assert.equal(c.getSnapshot().computer?.action, 'click')
  tell({ type: 'ask', text: '发送？' })
  assert.equal(c.getSnapshot().computer?.question, '发送？')
  await use({ goal: '可以', approval: 'yes' })
  assert.deepEqual([said, opened], [[{ text: '打开备忘录' }, { text: '可以', approval: 'yes' }], 1])
  tell({ type: 'done', text: '好了。' })
  assert.equal(c.getSnapshot().computer, undefined)
  assert.deepEqual(told(h).filter(line => line.startsWith('note')), ['note!:The computer work waits for the user\'s answer: 发送？', 'note!:The computer work has ended. 好了。'])
  await use({}, 'stop_computer')
  assert.equal(stops, 0)
  await use({ goal: '再来' })
  await use({}, 'stop_computer')
  assert.equal(stops, 1)
  await use({ goal: '最后一次' })
  c.stop()
  assert.equal(stops, 2)
})

test('screen denial leaves the call running and never starts another capture automatically', async () => {
  let stops = 0
  const h = harness({
    createScreen: () => ({
      start: async () => { throw new DOMException('Denied', 'NotAllowedError') },
      stop: () => { stops++ },
    }),
    createSession: events => ({
      start: () => events.onState('live'), stop: () => {}, sendVideoFrame: () => assert.fail(),
    }),
  })
  await h.controller.start('s1')
  await h.controller.shareScreen()
  assert.equal(h.controller.getSnapshot().screen, 'denied')
  assert.equal(h.controller.getSnapshot().phase, 'live')
  assert.equal(stops, 1)
  h.controller.stop()
})
