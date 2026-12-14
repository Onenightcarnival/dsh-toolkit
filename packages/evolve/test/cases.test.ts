import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CASES_FILE, readCases, runCases, type Ask } from '../src/cases.ts'
import type { Files } from '../src/model.ts'

const utf8 = (text: string) => ({ content: new TextEncoder().encode(text), executable: false })
const skill = (body: string, cases?: unknown): Files => new Map([
  ['SKILL.md', utf8(`---\nname: notes\ndescription: Notes.\n---\n\n${body}\n`)],
  ...(cases === undefined ? [] : [[CASES_FILE, utf8(typeof cases === 'string' ? cases : JSON.stringify(cases))] as const]),
])
const CASES = [
  { name: 'dates', input: 'Compare 2026/12/01 and 2026-12-01.', expect: 'Says the dates are equal.' },
  { name: 'amounts', input: 'Compare 1,200.00 and 1200.', expect: 'Says the amounts are equal.' },
]

/** A model that answers with the skill body it was given and passes an answer that mentions the case's keyword. */
const model: Ask = (system, user) => {
  if (system.startsWith('You grade')) {
    const keyword = /Says the (\w+) are equal/.exec(user)?.[1] ?? ''
    return Promise.resolve(user.slice(user.indexOf('Answer:')).includes(keyword) ? 'PASS. It says so.' : 'FAIL. It does not.')
  }
  return Promise.resolve(system)
}

test('cases are read from cases.json and malformed files are named', () => {
  assert.equal(readCases(skill('x')), undefined)
  assert.deepEqual(readCases(skill('x', CASES)), CASES)
  assert.throws(() => readCases(skill('x', 'not json')), /not valid JSON/)
  assert.throws(() => readCases(skill('x', [])), /non-empty array/)
  assert.throws(() => readCases(skill('x', [{ name: 'a', input: '' }])), /case 1 needs/)
  assert.throws(() => readCases(skill('x', Array.from({ length: 11 }, () => CASES[0]))), /more than 10/)
})

test('the check passes when the new version passes at least as many cases as the one in effect', async () => {
  assert.deepEqual(await runCases(skill('Handles dates.'), undefined, model), { check: 'cases', outcome: 'skipped', detail: 'no cases.json' })
  // First version: nothing to compare with; the count is reported.
  assert.deepEqual(await runCases(skill('Handles dates.', CASES), undefined, model), { check: 'cases', outcome: 'passed', detail: 'new 1/2; failing: amounts' })
  assert.deepEqual(await runCases(skill('Handles dates and amounts.', CASES), skill('Handles dates.', CASES), model), { check: 'cases', outcome: 'passed', detail: 'new 2/2, previous 1/2' })
  assert.deepEqual(await runCases(skill('Handles nothing.', CASES), skill('Handles dates.', CASES), model), { check: 'cases', outcome: 'failed', detail: 'new 0/2, previous 1/2; failing: dates, amounts' })
  // The cases in effect are the yardstick: rewriting or dropping them does not lower the bar.
  const easier = [{ name: 'easy', input: 'Anything.', expect: 'Says the nothing are equal.' }]
  assert.deepEqual(await runCases(skill('Handles nothing.', easier), skill('Handles dates.', CASES), model), {
    check: 'cases', outcome: 'failed', detail: 'new 0/2, previous 1/2; failing: dates, amounts; graded with the cases in effect; this submission changes cases.json',
  })
  assert.equal((await runCases(skill('Handles nothing.'), skill('Handles dates.', CASES), model)).outcome, 'failed')
  // Cases added to a skill that had none are graded on both versions.
  assert.deepEqual(await runCases(skill('Handles dates.', CASES), skill('Handles nothing.'), model), { check: 'cases', outcome: 'passed', detail: 'new 1/2, previous 0/2; failing: amounts' })
  assert.equal((await runCases(skill('x', 'broken'), undefined, model)).outcome, 'failed')
  const failing = await runCases(skill('x', CASES), undefined, () => Promise.reject(new Error('offline')))
  assert.deepEqual(failing, { check: 'cases', outcome: 'failed', detail: 'the cases could not be run: offline' })
})
