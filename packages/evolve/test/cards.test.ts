import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CREATE_ACTION, IMPROVE_ACTION, parseDetails, START } from '../src/card-fields.ts'
import { PROPOSAL_SKILL, proposalSkill, registerCards, REQUEST_PREFIX, type ActionCardsService } from '../src/cards.ts'
import { Evolve } from '../src/engine.ts'
import type { SkillCandidate } from '@deepseek-ai/dsh-skill'

type Kind = Parameters<ActionCardsService['register']>[0]

function fakeCards() {
  const kinds = new Map<string, Kind>()
  const recorded: { action: string; phase: string }[] = []
  const service: ActionCardsService = {
    register: (kind) => { kinds.set(kind.action, kind); return () => { kinds.delete(kind.action) } },
    record: (_agent, decision) => { recorded.push({ action: decision.action, phase: decision.phase }) },
    skillProvider: (candidate, get) => () => ({ name: candidate.provider, list: () => Promise.resolve([candidate]), get }),
  }
  return { service, kinds, recorded }
}

async function fixture(t: { after(fn: () => void): void }) {
  const home = mkdtempSync(join(tmpdir(), 'evolve-cards-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const evolve = await Evolve.open({ home })
  const cards = fakeCards()
  const prompts: { session: string; request: string; text: string }[] = []
  let deliver: 'ok' | 'fail' | 'absent' = 'ok'
  const dispose = registerCards({
    cards: cards.service,
    evolve: Promise.resolve(evolve),
    prompter: () => deliver === 'absent' ? undefined : (session, request, text) => {
      if (deliver === 'fail') return Promise.reject(new Error('closed'))
      prompts.push({ session, request, text })
      return Promise.resolve()
    },
    warn: () => undefined,
  })
  const act = (action: string, id: string, payload?: Record<string, unknown>, verb = START) => {
    const kind = cards.kinds.get(action)
    assert.ok(kind)
    return kind.act({ session: { id: 's1' } }, { cardId: 'c1', action, title: 'Invoice check', brief: 'Checks invoices.', details: { kind: 'skill', id } }, verb, payload)
  }
  return { evolve, cards, prompts, act, dispose, delivery: (next: typeof deliver) => { deliver = next } }
}

test('card details accept a kind, an id and optional evidence only', () => {
  assert.deepEqual(parseDetails({ kind: 'skill', id: 'invoice-check', evidence: 'Three times.', extra: 1 }), { success: true, data: { kind: 'skill', id: 'invoice-check', evidence: 'Three times.' } })
  assert.deepEqual(parseDetails({ kind: 'plugin', id: 'word-count' }), { success: true, data: { kind: 'plugin', id: 'word-count' } })
  for (const bad of [null, 'x', { kind: 'tool', id: 'a' }, { kind: 'skill', id: 'Bad Id' }, { kind: 'skill' }, { kind: 'skill', id: 'a', evidence: 5 }, { kind: 'skill', id: 'a', evidence: 'x'.repeat(2001) }]) {
    assert.deepEqual(parseDetails(bad), { success: false })
  }
})

test('starting a create card records the phase and puts the request into the session', async (t) => {
  const { cards, prompts, act, dispose } = await fixture(t)
  assert.deepEqual([...cards.kinds.keys()], [CREATE_ACTION, IMPROVE_ACTION])
  const result = await act(CREATE_ACTION, 'invoice-check', { request: '  按卡片创建技能\n「发票核对」。 ' })
  assert.deepEqual(result, { status: 'settled', decision: { cardId: 'c1', action: CREATE_ACTION, phase: 'started', data: { kind: 'skill', id: 'invoice-check' } } })
  assert.deepEqual(cards.recorded, [{ action: CREATE_ACTION, phase: 'started' }])
  assert.equal(prompts.length, 1)
  assert.deepEqual([prompts[0]?.session, prompts[0]?.text], ['s1', '按卡片创建技能 「发票核对」。'])
  assert.ok(prompts[0]?.request.startsWith(REQUEST_PREFIX))

  // Without a request from the client the host words one.
  await act(CREATE_ACTION, 'other', undefined)
  assert.equal(prompts[1]?.text, 'Create the skill "Invoice check" (other) as proposed in the card.')
  assert.deepEqual(await act(CREATE_ACTION, 'invoice-check', undefined, 'undo'), { status: 'refused', reason: 'unavailable' })
  dispose()
  assert.equal(cards.kinds.size, 0)
})

test('a card is refused when its object does not fit, and a lost request leaves it open', async (t) => {
  const { evolve, cards, act, delivery } = await fixture(t)
  assert.deepEqual(await act(IMPROVE_ACTION, 'invoice-check'), { status: 'refused', reason: 'missing' })
  await evolve.submit({
    kind: 'skill', id: 'invoice-check', reason: 'Create.', actor: 'user', source: 'ui',
    files: new Map([['SKILL.md', { content: new TextEncoder().encode('---\nname: invoice-check\ndescription: Check invoices.\n---\n\nSteps.\n'), executable: false }]]),
  })
  assert.deepEqual(await act(CREATE_ACTION, 'invoice-check'), { status: 'refused', reason: 'exists' })
  evolve.setPaused('skill', 'invoice-check', true)
  assert.deepEqual(await act(IMPROVE_ACTION, 'invoice-check'), { status: 'refused', reason: 'paused' })
  evolve.setPaused('skill', 'invoice-check', false)
  delivery('absent')
  assert.deepEqual(await act(IMPROVE_ACTION, 'invoice-check'), { status: 'refused', reason: 'unavailable' })
  assert.equal(cards.recorded.length, 0)
  delivery('fail')
  const failed = await act(IMPROVE_ACTION, 'invoice-check')
  assert.deepEqual(failed, { status: 'settled', decision: { cardId: 'c1', action: IMPROVE_ACTION, phase: 'failed', data: { kind: 'skill', id: 'invoice-check' } } })
  assert.deepEqual(cards.recorded.map(entry => entry.phase), ['started', 'failed'])
})

test('the proposal skill names both actions and is offered through the card service', async () => {
  const { service } = fakeCards()
  const provider = proposalSkill(service)({ invalidate: () => undefined, signal: new AbortController().signal })
  const listed = await provider.list({})
  const candidate = Array.isArray(listed) ? (listed as SkillCandidate[])[0] : undefined
  assert.equal(candidate?.name, PROPOSAL_SKILL)
  assert.deepEqual(candidate?.invocation, { modelInvocable: true, userInvocable: false })
  const skill = candidate === undefined ? undefined : await provider.get(candidate, {})
  assert.match(skill?.content ?? '', new RegExp(`"action":"${CREATE_ACTION}"`))
  assert.match(skill?.content ?? '', new RegExp(IMPROVE_ACTION))
  // The example block is valid JSON with valid details.
  const block = /```action-card\n(.*)\n```/.exec(skill?.content ?? '')?.[1] ?? ''
  assert.deepEqual(parseDetails((JSON.parse(block) as { details: unknown }).details).success, true)
})
