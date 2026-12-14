import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Evolve } from '../src/engine.ts'
import { REVIEW_PRESET, ReviewLog, renderTranscript, reviewDirectory, reviewTools, scheduledTask, syncSchedule, type LogEvent, type ScheduleService } from '../src/review.ts'
import { SignalLog } from '../src/signals.ts'

function temp(t: { after(fn: () => void): void }): string {
  const home = mkdtempSync(join(tmpdir(), 'evolve-review-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

const skillFiles = (id: string, body: string) =>
  new Map([['SKILL.md', { content: new TextEncoder().encode(`---\nname: ${id}\ndescription: Check invoices.\n---\n\n${body}\n`), executable: false }]])

test('the usage record keeps uses by time window and marks turns the user stopped', (t) => {
  const home = temp(t)
  let now = '2026-12-01T10:00:00.000Z'
  const usage = new SignalLog(home, () => new Date(now))
  usage.use('skill', 'invoice-check', 1, 's1', 3)
  usage.turnEnded('s1', 3, true)
  now = '2026-12-02T10:00:00.000Z'
  usage.use('skill', 'invoice-check', 1, 's2', 1)
  usage.turnEnded('s2', 1, false)
  // A stopped turn that used nothing is not recorded.
  usage.turnEnded('s9', 4, true)
  const reopened = new SignalLog(home)
  assert.deepEqual(reopened.read(undefined, '2026-12-03T00:00:00.000Z').map(use => [use.session, use.turn, use.stopped]), [['s1', 3, true], ['s2', 1, false]])
  assert.deepEqual(reopened.read('2026-12-01T10:00:00.000Z', '2026-12-03T00:00:00.000Z').map(use => use.session), ['s2'])
  assert.deepEqual(reopened.read(undefined, '2026-12-01T12:00:00.000Z').map(use => use.session), ['s1'])
})

test('a review run covers the time since the previous run and is recorded once per session', (t) => {
  const home = temp(t)
  const log = new ReviewLog(home)
  const first = log.begin('r1', new Date('2026-12-07T09:00:00.000Z'), () => 4)
  assert.deepEqual(first, { session: 'r1', time: '2026-12-07T09:00:00.000Z', until: '2026-12-07T09:00:00.000Z', uses: 4 })
  assert.deepEqual(log.begin('r1', new Date('2026-12-07T09:05:00.000Z'), () => 99), first)
  const second = new ReviewLog(home).begin('r2', new Date('2099-12-14T09:00:00.000Z'), (since) => { assert.equal(since, first.until); return 1 })
  assert.equal(second.since, first.until)
  assert.deepEqual(log.runs().map(run => run.session), ['r1', 'r2'])
})

const EVENTS: LogEvent[] = [
  { type: 'turn/start', data: { turn: 1 } },
  { type: 'user/message', data: { content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } } },
  { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  { type: 'turn/start', data: { turn: 2 } },
  { type: 'user/message', data: { content: [{ type: 'text', text: 'Check this invoice.' }], source: { kind: 'user', rpcId: 'x' } } },
  { type: 'user/message', data: { content: [{ type: 'text', text: 'x'.repeat(400) }], source: { kind: 'skill' } } },
  { type: 'assistant/message', data: { turn: 2, message: { content: [{ type: 'reasoning', text: 'hidden' }, { type: 'text', text: 'Loading the skill.' }] } } },
  { type: 'tool/call', data: { turn: 2, name: 'skill', arguments: '{"name":"invoice-check"}' } },
  { type: 'tool/result', data: { turn: 2, message: { content: [{ type: 'text', text: 'loaded' }], isError: true } } },
  { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
  { type: 'turn/start', data: { turn: 3 } },
  { type: 'user/message', data: { content: 'Wrong: compare amounts without separators.', source: { kind: 'user' } } },
  { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
]

test('a transcript renders the requested turns as labelled lines', () => {
  const text = renderTranscript(EVENTS, 2, 3)
  assert.deepEqual(text.split('\n'), [
    '--- turn 2 ---',
    'USER: Check this invoice.',
    'ASSISTANT: Loading the skill.',
    'CALL skill {"name":"invoice-check"}',
    'RESULT (error): loaded',
    '[the user stopped this turn]',
    '--- turn 3 ---',
    'USER: Wrong: compare amounts without separators.',
    '[turn ended: completed]',
  ])
  assert.equal(renderTranscript(EVENTS, 7, 8), '')
  assert.ok(renderTranscript([{ type: 'turn/start', data: { turn: 1 } }, ...Array.from({ length: 30 }, () => ({ type: 'user/message', data: { content: 'y'.repeat(1900) } }))], 1, 1).length < 16100)
})

test('the review tools report uses per object and read only turns the usage record names', async (t) => {
  const home = temp(t)
  const evolve = await Evolve.open({ home })
  await evolve.submit({ kind: 'skill', id: 'invoice-check', files: skillFiles('invoice-check', 'Steps.'), reason: 'Create.', actor: 'user', source: 'ui' })
  const usage = new SignalLog(home, () => new Date('2026-12-10T08:00:00.000Z'))
  usage.use('skill', 'invoice-check', 1, 's1', 2)
  usage.turnEnded('s1', 2, true)
  const log = new ReviewLog(home)
  // The review clock is later than every record the test creates, whenever the test runs.
  const tools = reviewTools({ evolve: Promise.resolve(evolve), signals: usage, log, readSession: () => Promise.resolve(EVENTS), now: () => new Date('2099-12-14T09:00:00.000Z') })
  const context = { callId: 'c', agent: { session: { id: 'review-1' } } } as unknown as ToolRunContext
  const run = async (name: string, args: unknown = {}) => JSON.parse(await tools.find(tool => tool.name === name)!.execute(args, context) as string)

  const input = await run('evolve_review_input')
  assert.deepEqual([input.ok, input.since, input.uses], [true, null, 1])
  assert.deepEqual(input.objects[0].turns, [{ session: 's1', turn: 2, version: 1, time: '2026-12-10T08:00:00.000Z', stopped: true }])
  assert.deepEqual([input.objects[0].id, input.objects[0].uses, input.objects[0].stopped, input.objects[0].changes.length], ['invoice-check', 1, 1, 1])
  assert.deepEqual(log.runs().map(entry => [entry.session, entry.uses]), [['review-1', 1]])

  const session = await run('evolve_review_session', { session: 's1', turn: 2 })
  assert.equal(session.ok, true)
  assert.match(session.transcript, /--- turn 3 ---\nUSER: Wrong/)
  assert.equal((await run('evolve_review_session', { session: 's1', turn: 2, following: 0 })).transcript.includes('turn 3'), false)
  assert.equal((await run('evolve_review_session', { session: 'other', turn: 1 })).error.code, 'missing')

  // The next review starts where this one ended and finds nothing new.
  const next = reviewTools({ evolve: Promise.resolve(evolve), signals: usage, log, readSession: undefined, now: () => new Date('2099-12-21T09:00:00.000Z') })
  const later = JSON.parse(await next[0]!.execute({}, { callId: 'c', agent: { session: { id: 'review-2' } } } as unknown as ToolRunContext) as string)
  assert.deepEqual([later.since, later.uses, later.objects[0].changes.length], ['2099-12-14T09:00:00.000Z', 0, 0])
  assert.match(later.next, /No managed object was used/)
  assert.equal(JSON.parse(await next[1]!.execute({ session: 's1', turn: 2 }, context) as string).error.code, 'unavailable')
})

test('the scheduled task follows the configuration and a task the user deleted turns the review off', async (t) => {
  const home = temp(t)
  const tasks = new Map<string, { id: string; request: Record<string, unknown> }>()
  const calls: string[] = []
  const schedule: ScheduleService = {
    catalog: () => Promise.resolve([...tasks.values()]),
    create: (request) => { calls.push('create'); tasks.set('schedule-1', { id: 'schedule-1', request }); return Promise.resolve({ id: 'schedule-1' }) },
    edit: (request) => {
      calls.push(request.action)
      if (request.action === 'delete') tasks.delete(request.id)
      else tasks.set(request.id, { id: request.id, request: { ...tasks.get(request.id)?.request, ...request.patch } })
      return Promise.resolve({})
    },
    run: () => Promise.resolve({}),
  }
  const base = { schedule, home, title: 'Evolve review', timeZone: 'Asia/Shanghai' }
  const config = { enabled: true, weekday: 1, time: '09:00' }

  assert.equal(await syncSchedule({ ...base, config }), 'created')
  assert.equal(scheduledTask(home), 'schedule-1')
  assert.ok(existsSync(reviewDirectory(home)))
  assert.deepEqual(tasks.get('schedule-1')?.request.timing, { kind: 'weekly', weekly: { time: '09:00:00', time_zone: 'Asia/Shanghai', weekdays: [1] } })
  assert.deepEqual(tasks.get('schedule-1')?.request.target, { kind: 'new', create: { cwd: reviewDirectory(home), agentPreset: REVIEW_PRESET } })
  assert.equal(await syncSchedule({ ...base, config }), 'kept')
  assert.equal(await syncSchedule({ ...base, config: { ...config, weekday: 5, time: '18:30' } }), 'updated')
  assert.deepEqual((tasks.get('schedule-1')?.request.timing as { weekly: unknown }).weekly, { time: '18:30:00', time_zone: 'Asia/Shanghai', weekdays: [5] })

  tasks.clear()
  assert.equal(await syncSchedule({ ...base, config }), 'removed')
  assert.equal(scheduledTask(home), undefined)
  assert.equal(await syncSchedule({ ...base, config: { ...config, enabled: false } }), 'off')
  assert.equal(await syncSchedule({ ...base, config }), 'created')
  assert.equal(await syncSchedule({ ...base, config: { ...config, enabled: false } }), 'deleted')
  assert.equal(tasks.size, 0)
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'review.json'), 'utf8')), {})
  assert.deepEqual(calls, ['create', 'update', 'create', 'delete'])
})
