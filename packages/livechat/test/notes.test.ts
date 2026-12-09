import test from 'node:test'
import assert from 'node:assert/strict'
import { commandReply, describeWork, noteOf, noteTurn, withState } from '../src/client/notes.ts'
import type { WorkSnapshot } from '../src/protocol.ts'

const RUNNING: WorkSnapshot = { phase: 'running', instruction: '整理下载目录\n顺便去重', progress: '读取目录', jobs: 0, seq: 3 }
const DONE: WorkSnapshot = { phase: 'idle', instruction: '整理下载目录', progress: '', jobs: 0, seq: 4, result: { kind: 'done', text: '已整理 12 个文件。', time: 1 } }

test('describeWork states what runs and how the latest work ended', () => {
  assert.equal(describeWork(RUNNING), 'The agent is working on: 整理下载目录 顺便去重. Latest progress: 读取目录')
  assert.equal(describeWork({ ...RUNNING, phase: 'waiting' }), 'The agent is working on: 整理下载目录 顺便去重. It waits for the user to respond on screen.')
  assert.match(describeWork({ ...RUNNING, phase: 'stuck' }), /could not be stopped and is still running/)
  assert.equal(describeWork(DONE), 'Nothing is running. The latest work is finished. Result: 已整理 12 个文件。')
  assert.equal(describeWork({ phase: 'idle', instruction: '', progress: '', jobs: 0, seq: 0 }), 'Nothing is running.')
  assert.equal(describeWork({ ...DONE, jobs: 1 }), 'The agent is idle; 1 background job(s) it started still run. The latest work is finished. Result: 已整理 12 个文件。')
})

test('outcomes are announced unless the user stopped the work on screen', () => {
  const event = (kind: 'done' | 'stopped' | 'stuck' | 'stopping' | 'progress', text?: string) => ({ seq: 1, kind, time: 0, ...(text === undefined ? {} : { text }) })
  assert.deepEqual(noteOf(event('done', '好了'), false), { text: 'The work is finished. Result: 好了', announce: true })
  assert.equal(noteOf(event('stopped'), false)?.announce, true)
  assert.equal(noteOf(event('stopped'), true)?.announce, false)
  assert.equal(noteOf(event('stuck'), true)?.announce, false)
  assert.equal(noteOf(event('stopping'), false), undefined)
  assert.equal(noteOf(event('progress', '读取'), false)?.announce, false)
  assert.equal(noteOf(event('done', 'x'.repeat(5000)), false)?.text.length, 'The work is finished. Result: '.length + 1501)
})

test('a stop is called confirmed only when the workspace shows nothing running', () => {
  assert.match(commandReply('stop', 'stopping', { ...RUNNING, phase: 'stopping' }), /^Stopping; not confirmed yet/)
  assert.match(commandReply('stop', 'stopping', { ...DONE, result: { kind: 'stopped', text: '', time: 1 } }), /^Stopped\. The workspace confirmed/)
  assert.match(commandReply('stop', 'none', DONE), /nothing to stop/)
  assert.match(commandReply('start', 'stuck', { ...RUNNING, phase: 'stuck' }), /stop button on screen/)
  assert.match(commandReply('add', 'none', DONE), /Use start_task/)
  assert.match(commandReply('start', 'merged', RUNNING), /^Added to the work in progress/)
  assert.equal(commandReply('start', 'started', { ...DONE, result: { kind: 'failed', text: 'no model', time: 1 } }), 'The work could not start: no model')
})

test('notes are marked for the model in both channels', () => {
  assert.equal(noteTurn({ text: 'Progress: x', announce: false }), '[system note] Progress: x')
  assert.equal(noteTurn({ text: 'Done.', announce: true }), '[system note] (tell the user) Done.')
  assert.equal(withState('Base.', 'Nothing is running.', 'Done.'), 'Base.\n\nWorkspace state:\nNothing is running.\n(tell the user) Done.')
})
