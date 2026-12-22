import test from 'node:test'
import assert from 'node:assert/strict'
import { commandReply, describeWork, MAX_MEMORY_ENTRIES, memoryTurns, noteOf, noteTurn, withState } from '../src/client/notes.ts'
import type { RecordEntry, WorkEventKind, WorkSnapshot } from '../src/protocol.ts'

const RUNNING: WorkSnapshot = { phase: 'running', origin: 'voice', instruction: '整理下载目录\n顺便去重', progress: '读取目录', jobs: 0, seq: 3 }
const DONE: WorkSnapshot = { phase: 'idle', origin: 'voice', instruction: '整理下载目录', progress: '', jobs: 0, seq: 4, result: { kind: 'done', text: '已整理 12 个文件。', time: 1 } }

test('describeWork states what runs and how the latest work ended', () => {
  assert.equal(describeWork(RUNNING), 'The agent is working on: 整理下载目录 顺便去重. Latest progress: 读取目录')
  assert.equal(describeWork({ ...RUNNING, phase: 'waiting' }), 'The agent is working on: 整理下载目录 顺便去重. It waits for the user to respond on screen.')
  assert.match(describeWork({ ...RUNNING, phase: 'stuck' }), /could not be stopped and is still running/)
  assert.equal(describeWork(DONE), 'Nothing is running. The latest work is finished. Result: 已整理 12 个文件。')
  assert.equal(describeWork({ phase: 'idle', origin: 'screen', instruction: '', progress: '', jobs: 0, seq: 0 }), 'Nothing is running.')
  assert.equal(describeWork({ ...DONE, jobs: 1 }), 'The agent is idle; 1 background job(s) it started still run. The latest work is finished. Result: 已整理 12 个文件。')
})

test('describeWork names what waits and gives a result in full when asked for detail', () => {
  assert.equal(describeWork({ ...RUNNING, next: ['跑一遍测试', '写总结'] }), 'The agent is working on: 整理下载目录 顺便去重. Latest progress: 读取目录 Next: 跑一遍测试; 写总结')
  assert.match(describeWork({ ...RUNNING, phase: 'stopping', next: ['改做注册页'] }), / Next: 改做注册页$/)
  const long = { ...DONE, result: { kind: 'done' as const, text: 'x'.repeat(4000), time: 1 } }
  assert.ok(describeWork(long).endsWith(`${'x'.repeat(1500)}…`))
  assert.ok(describeWork(long, true).endsWith(`Result: ${'x'.repeat(4000)}`))
  assert.doesNotMatch(describeWork({ ...RUNNING, result: DONE.result }), /12 个文件/)
  assert.match(describeWork({ ...RUNNING, result: DONE.result }, true), /The latest work is finished\. Result: 已整理 12 个文件。$/)
})

test('a note is announced exactly when its event says so', () => {
  const event = (kind: WorkEventKind, text?: string, speak?: true) => ({ seq: 1, kind, time: 0, ...(text === undefined ? {} : { text }), ...(speak === true ? { speak } : {}) })
  assert.deepEqual(noteOf(event('done', '好了', true)), { text: 'The work is finished. Result: 好了', announce: true })
  assert.deepEqual(noteOf(event('done', '好了')), { text: 'The work is finished. Result: 好了 (Background: do not mention it unless the user asks.)', announce: false })
  assert.deepEqual(noteOf(event('done', '好了'), true), { text: 'The work is finished. Result: 好了', announce: false })
  assert.equal(noteOf(event('stopped', undefined, true))?.announce, true)
  assert.equal(noteOf(event('stopped'))?.announce, false)
  assert.match(noteOf(event('stuck', '改做注册页', true))?.text ?? '', /This did not begin and no longer waits: 改做注册页$/)
  assert.deepEqual(noteOf(event('typed', '把这三个用例修掉')), { text: 'The user typed to the agent on screen: 把这三个用例修掉 (Background: do not mention it unless the user asks.)', announce: false })
  assert.match(noteOf(event('waiting', 'approval', true))?.text ?? '', /Ask the user to look at the screen/)
  assert.doesNotMatch(noteOf(event('waiting', 'approval'))?.text ?? '', /Ask the user/)
  assert.equal(noteOf(event('done', 'x'.repeat(5000), true))?.text.length, 'The work is finished. Result: '.length + 1501)
  assert.equal(noteOf(event('done', '已创建 [hello.txt](<hello.txt>)，见 [文档](https://example.test/a)。', true))?.text, 'The work is finished. Result: 已创建 hello.txt，见 文档。')
})

test('a stop is called confirmed only when the workspace shows nothing running', () => {
  assert.match(commandReply('stop', 'stopping', { ...RUNNING, phase: 'stopping' }), /^Stopping; not confirmed yet/)
  assert.match(commandReply('stop', 'stopping', { ...DONE, result: { kind: 'stopped', text: '', time: 1 } }), /^Stopped\. The workspace confirmed/)
  assert.match(commandReply('stop', 'none', DONE), /nothing to stop/)
  assert.match(commandReply('add', 'stuck', { ...RUNNING, phase: 'stuck' }), /stop button on screen/)
  assert.match(commandReply('add', 'merged', RUNNING), /^Added to the work in progress/)
  assert.match(commandReply('next', 'queued', RUNNING), /^Queued\. It begins by itself after the current work/)
  assert.match(commandReply('replace', 'replacing', { ...RUNNING, phase: 'stopping' }), /begins by itself once the stop is confirmed/)
  assert.match(commandReply('replace', 'replacing', RUNNING), /has started in its place/)
  assert.equal(commandReply('add', 'started', { ...DONE, result: { kind: 'failed', text: 'no model', time: 1 } }), 'The work could not start: no model')
})

test('notes are marked for the model in both channels', () => {
  assert.equal(noteTurn({ text: 'Progress: x', announce: false }), '[system note] Progress: x')
  assert.equal(noteTurn({ text: 'Done.', announce: true }), '[system note] (tell the user) Done.')
  assert.equal(withState('Base.', 'Nothing is running.', 'Done.'), 'Base.\n\nWorkspace state:\nNothing is running.\n(tell the user) Done.')
})

test('the record becomes the memory of the next call', () => {
  assert.deepEqual(memoryTurns([]), { turns: [], count: 0 })
  assert.deepEqual(memoryTurns([{ kind: 'call', event: 'start', time: 1 }]), { turns: [], count: 0 })
  const record: RecordEntry[] = [
    { kind: 'call', event: 'start', time: 1 },
    { role: 'user', text: '帮我看看测试为什么挂了', time: 2 },
    { kind: 'action', id: 'a1', action: 'start', text: '排查 pnpm test 为什么失败', time: 3, request: 'dsh-livechat:r1' },
    { role: 'model', text: '好，已经开始查了。', time: 4 },
    { kind: 'notice', id: 'n1', event: 'done', text: '3 个用例失败', time: 5 },
    { role: 'model', text: '查完了，有三个用例没过。', time: 6, interrupted: true },
    { kind: 'notice', id: 'n2', event: 'typed', text: '把这三个用例修掉', time: 7 },
    { kind: 'action', id: 'a2', action: 'stop', text: '', time: 8 },
    { kind: 'call', event: 'end', time: 9 },
  ]
  const { turns, count } = memoryTurns(record)
  assert.equal(count, 7)
  assert.deepEqual(turns, [
    {
      role: 'user',
      text: '[system note] The record of your earlier calls in this session follows. It is what you remember; do not answer it.\n'
        + '帮我看看测试为什么挂了\n[system note] You handed over: 排查 pnpm test 为什么失败',
    },
    { role: 'model', text: '好，已经开始查了。' },
    { role: 'user', text: '[system note] The work is finished. Result: 3 个用例失败' },
    { role: 'model', text: '查完了，有三个用例没过。' },
    { role: 'user', text: '[system note] The user typed to the agent on screen: 把这三个用例修掉\n[system note] You asked to stop the work.' },
  ])
})

test('memory can keep workspace notes apart from the user\'s turns', () => {
  const record: RecordEntry[] = [
    { role: 'user', text: '帮我看看测试', time: 1 },
    { kind: 'action', id: 'a1', action: 'start', text: '排查测试', time: 2 },
    { kind: 'notice', id: 'n1', event: 'done', text: '3 个用例失败', time: 3 },
    { role: 'model', text: '有三个用例没过。', time: 4 },
  ]
  assert.deepEqual(memoryTurns(record, { separateNotes: true }), {
    count: 4,
    turns: [
      { role: 'note', text: '[system note] The record of your earlier calls in this session follows. It is what you remember; do not answer it.' },
      { role: 'user', text: '帮我看看测试' },
      { role: 'note', text: '[system note] You handed over: 排查测试\n[system note] The work is finished. Result: 3 个用例失败' },
      { role: 'model', text: '有三个用例没过。' },
    ],
  })
})

test('memory tells queued and replacing instructions apart', () => {
  const { turns } = memoryTurns([
    { kind: 'action', id: 'a1', action: 'next', text: '跑一遍测试', time: 1 },
    { kind: 'action', id: 'a2', action: 'replace', text: '改做注册页', time: 2 },
  ])
  assert.match(turns[0]?.text ?? '', /You queued after the work: 跑一遍测试\n\[system note\] You cancelled the work and handed over in its place: 改做注册页$/)
})

test('memory keeps the latest entries within its limits', () => {
  const many: RecordEntry[] = Array.from({ length: 100 }, (_, index) => ({ role: index % 2 === 0 ? 'user' as const : 'model' as const, text: `第 ${String(index)} 句`, time: index }))
  const latest = memoryTurns(many)
  assert.equal(latest.count, MAX_MEMORY_ENTRIES)
  assert.equal(latest.turns.at(-1)?.text, '第 99 句')
  assert.ok(latest.turns[0]?.text.endsWith('\n第 40 句'), 'the oldest kept utterance joins the leading note of its side')
  const long: RecordEntry[] = [{ role: 'user', text: 'x'.repeat(5000), time: 1 }, { role: 'model', text: 'y'.repeat(5000), time: 2 }, { role: 'user', text: '最后一句', time: 3 }]
  assert.deepEqual(memoryTurns(long).turns.slice(1).map(turn => turn.text.length), [5000, 4])
})
