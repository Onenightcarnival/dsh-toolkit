import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import type { ApplyResult, PluginHost } from '../src/apply.ts'
import { Evolve, type Deps } from '../src/engine.ts'
import { EvolveError, type Files } from '../src/model.ts'

const utf8 = (text: string) => ({ content: new TextEncoder().encode(text), executable: false })
const skill = (id: string, body: string, description = 'Check invoices against the expense sheet.'): Files =>
  new Map([['SKILL.md', utf8(`---\nname: ${id}\ndescription: ${description}\n---\n\n${body}\n`)]])
function plugin(id: string, version: string, extra: Record<string, unknown> = {}, source = 'export function apply() {}\n'): Files {
  const manifest = {
    name: `@dsh-evolve/${id}`, version, type: 'module', engines: { dsh: '>=0.3.0-rc.1' },
    dsh: { bundle: { patch: './cordis.patch.yml' } }, ...extra,
  }
  return new Map([
    ['package.json', utf8(JSON.stringify(manifest))],
    ['cordis.patch.yml', utf8(`- insert:\n    - id: dsh-evolve-${id}\n      name: '@dsh-evolve/${id}'\n`)],
    ['src/index.js', utf8(source)],
  ])
}

interface FakeHost extends PluginHost {
  installs: { spec: string; expected: { name: string; version: string } }[]
  removed: string[]
  next: ApplyResult[]
  /** Outcomes of the next checks of what the host serves. */
  served: ('live' | 'restart')[]
}

function fakeHost(): FakeHost {
  const host: FakeHost = {
    installs: [], removed: [], next: [], served: [],
    install: (spec, expected) => { host.installs.push({ spec, expected }); return Promise.resolve(host.next.shift() ?? { ok: true }) },
    remove: (name) => { host.removed.push(name); return Promise.resolve() },
    settle: () => Promise.resolve(host.served.shift() ?? 'live'),
  }
  return host
}

async function fixture(t: { after(fn: () => void): void }, deps: Partial<Deps> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'evolve-engine-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const host = fakeHost()
  let skillChanges = 0
  const open = () => Evolve.open({ home, host, skillsChanged: () => { skillChanges++ }, ...deps })
  const evolve = await open()
  const submit = (kind: 'skill' | 'plugin', id: string, files: Files, reason = 'Add the missing step.') =>
    evolve.submit({ kind, id, files, reason, actor: 'agent', source: 'session:s1' })
  const live = (id: string) => readFileSync(join(home, 'live', 'skills', id, 'SKILL.md'), 'utf8')
  return { home, host, evolve, open, submit, live, skillChanges: () => skillChanges }
}

const code = (error: unknown) => error instanceof EvolveError ? error.code : String(error)

test('a skill change takes effect at once, becomes version 1 and survives reopening the store', async (t) => {
  const { evolve, submit, live, open, skillChanges } = await fixture(t)
  const record = await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  assert.equal(record.status, 'effective')
  assert.equal(record.version, 1)
  assert.equal(record.base, null)
  assert.deepEqual(record.gate, [{ check: 'format', outcome: 'passed' }])
  assert.match(live('invoice-check'), /Step one\./)
  assert.equal(skillChanges(), 1)
  assert.deepEqual(evolve.list().map(o => [o.kind, o.id, o.effective, o.versions, o.pending]), [['skill', 'invoice-check', 1, 1, 0]])
  const reopened = await open()
  assert.deepEqual(reopened.list(), evolve.list())
  assert.equal(reopened.history('skill', 'invoice-check')[0]!.status, 'effective')
  assert.match(Buffer.from((await reopened.checkout('skill', 'invoice-check'))!.files.get('SKILL.md')!.content).toString(), /Step one\./)
})

test('a failed format check rejects the change and leaves nothing live', async (t) => {
  const { home, evolve, submit } = await fixture(t)
  const wrongName = await submit('skill', 'invoice-check', skill('other-name', 'Body.'))
  assert.equal(wrongName.status, 'rejected')
  assert.match(wrongName.gate[0]!.detail!, /frontmatter name/)
  const noDescription = await submit('skill', 'invoice-check', new Map([['SKILL.md', utf8('---\nname: invoice-check\n---\nBody\n')]]))
  assert.match(noDescription.gate[0]!.detail!, /description/)
  assert.equal(existsSync(join(home, 'live', 'skills', 'invoice-check')), false)
  assert.equal(evolve.list()[0]!.effective, null)
})

test('identical content, an empty reason, a bad id and a paused object are refused before anything is recorded', async (t) => {
  const { evolve, submit } = await fixture(t)
  await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  await assert.rejects(submit('skill', 'invoice-check', skill('invoice-check', 'Step one.')), e => code(e) === 'unchanged')
  await assert.rejects(submit('skill', 'invoice-check', skill('invoice-check', 'Step two.'), ' '), e => code(e) === 'invalid')
  await assert.rejects(submit('skill', 'Bad_Id', skill('Bad_Id', 'Body.')), e => code(e) === 'invalid')
  evolve.setPaused('skill', 'invoice-check', true)
  await assert.rejects(submit('skill', 'invoice-check', skill('invoice-check', 'Step two.')), e => code(e) === 'paused')
  assert.equal(evolve.history('skill', 'invoice-check').length, 1)
})

test('with approval on, a change waits; approving applies it and rejecting keeps the effective version', async (t) => {
  const { evolve, submit, live } = await fixture(t)
  await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  evolve.setConfig({ gate: { skill: { approval: true } } })
  const second = await submit('skill', 'invoice-check', skill('invoice-check', 'Step two.'))
  assert.equal(second.status, 'pending')
  assert.deepEqual(second.gate.at(-1), { check: 'approval', outcome: 'waiting' })
  assert.match(live('invoice-check'), /Step one\./)
  assert.equal(evolve.pending().length, 1)
  const rejected = await evolve.reject(second.id, 'Not what I meant.')
  assert.equal(rejected.status, 'rejected')
  assert.match(live('invoice-check'), /Step one\./)
  const third = await submit('skill', 'invoice-check', skill('invoice-check', 'Step three.'))
  const approved = await evolve.approve(third.id)
  assert.equal(approved.status, 'effective')
  assert.equal(approved.version, 2)
  assert.deepEqual(approved.gate.at(-1), { check: 'approval', outcome: 'passed' })
  assert.match(live('invoice-check'), /Step three\./)
  await assert.rejects(evolve.approve(third.id), e => code(e) === 'state')
})

test('the user rolls back at once; the left version is marked rolled-back and the next change continues the numbering', async (t) => {
  const { evolve, submit, live } = await fixture(t)
  const first = await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  const second = await submit('skill', 'invoice-check', skill('invoice-check', 'Step two.'))
  const rollback = await evolve.rollback({ kind: 'skill', id: 'invoice-check', version: 1, actor: 'user', source: 'ui' })
  assert.equal(rollback.type, 'rollback')
  assert.equal(rollback.status, 'effective')
  assert.equal(rollback.base, 2)
  assert.equal(rollback.version, 1)
  assert.match(live('invoice-check'), /Step one\./)
  assert.equal(evolve.list()[0]!.effective, 1)
  assert.equal(evolve.record(second.id).status, 'rolled-back')
  assert.equal(evolve.record(first.id).status, 'effective')
  await assert.rejects(evolve.rollback({ kind: 'skill', id: 'invoice-check', version: 1, actor: 'user', source: 'ui' }), e => code(e) === 'unchanged')
  await assert.rejects(evolve.rollback({ kind: 'skill', id: 'invoice-check', version: 9, actor: 'user', source: 'ui' }), e => code(e) === 'missing')
  const third = await submit('skill', 'invoice-check', skill('invoice-check', 'Step three.'))
  assert.equal(third.version, 3)
  assert.equal(third.base, 1)
  assert.deepEqual((await evolve.diff(third.id)).map(f => [f.path, f.change]), [['SKILL.md', 'modified']])
})

test('a plugin change waits for approval by default, then installs an immutable tarball with the expected name and version', async (t) => {
  const { evolve, submit, host } = await fixture(t)
  const record = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.0'))
  assert.equal(record.status, 'pending')
  assert.deepEqual(record.gate.map(c => [c.check, c.outcome]), [['format', 'passed'], ['packageCheck', 'skipped'], ['approval', 'waiting']])
  assert.equal(host.installs.length, 0)
  const approved = await evolve.approve(record.id)
  assert.equal(approved.status, 'effective')
  assert.equal(approved.packageVersion, '1.0.0')
  assert.deepEqual(host.installs[0]!.expected, { name: '@dsh-evolve/weekly-report', version: '1.0.0' })
  const spec = host.installs[0]!.spec
  assert.match(spec.replaceAll('\\', '/'), /^file:.*artifacts\/weekly-report\/1\.0\.0-[0-9a-f]{12}\.tgz$/)
  const tar = gunzipSync(readFileSync(spec.slice('file:'.length)))
  assert.equal(tar.subarray(0, 100).toString().replace(/\0+$/, ''), 'package/cordis.patch.yml')
  assert.equal(tar.subarray(257, 262).toString(), 'ustar')
  assert.ok(tar.includes(Buffer.from('package/src/index.js')))
  assert.equal(evolve.list()[0]!.packageVersion, '1.0.0')
})

test('a plugin version that does not increase, a missing engine declaration and a wrong package name are rejected', async (t) => {
  const { evolve, submit } = await fixture(t)
  evolve.setConfig({ gate: { plugin: { approval: false } } })
  assert.equal((await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.1'))).status, 'effective')
  const same = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.1', {}, 'export function apply() { /* changed */ }\n'))
  assert.equal(same.status, 'rejected')
  assert.match(same.gate[0]!.detail!, /greater than 1\.0\.1/)
  const noEngine = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.2', { engines: {} }))
  assert.match(noEngine.gate[0]!.detail!, /engines\.dsh/)
  const wrongName = await submit('plugin', 'weekly-report', plugin('other', '1.0.2'))
  assert.match(wrongName.gate[0]!.detail!, /package name/)
  assert.equal((await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.2'))).version, 2)
})

test('a failed install marks the change failed and puts the previous version back; a failed first version is removed', async (t) => {
  const { evolve, submit, host } = await fixture(t)
  evolve.setConfig({ gate: { plugin: { approval: false } } })
  host.next.push({ ok: false, detail: 'entry did not activate' })
  const first = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.0'))
  assert.equal(first.status, 'failed')
  assert.equal(first.error, 'entry did not activate')
  assert.deepEqual(host.removed, ['@dsh-evolve/weekly-report'])
  assert.equal(evolve.list()[0]!.effective, null)
  assert.equal((await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.1'))).status, 'effective')
  host.next.push({ ok: false, detail: 'entry did not activate' })
  const broken = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.2'))
  assert.equal(broken.status, 'failed')
  assert.equal(broken.version, null)
  assert.deepEqual(host.installs.map(i => i.expected.version), ['1.0.0', '1.0.1', '1.0.2', '1.0.1'])
  assert.equal(evolve.list()[0]!.effective, 1)
  assert.equal(evolve.list()[0]!.packageVersion, '1.0.1')
})

test('a plugin change from a session takes effect only after its turn ends', async (t) => {
  const deferred: (() => Promise<void>)[] = []
  const { evolve, submit, host } = await fixture(t, { afterTurn: (_source, run) => { deferred.push(run) } })
  evolve.setConfig({ gate: { plugin: { approval: false } } })
  const record = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.0'))
  assert.equal(record.status, 'scheduled')
  assert.equal(host.installs.length, 0)
  assert.equal(deferred.length, 1)
  await deferred[0]!()
  assert.equal(evolve.record(record.id).status, 'effective')
  assert.equal(host.installs.length, 1)
  const skillRecord = await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  assert.equal(skillRecord.status, 'effective')
})

test('a store opened over the same home waits for the closing store and applies changes left waiting for a turn', async (t) => {
  let release: (() => void) | undefined
  const { evolve, host, open, submit } = await fixture(t, { afterTurn: () => undefined })
  const install = host.install
  host.install = async (spec, expected) => {
    await new Promise<void>((resolve) => { release = resolve })
    return install(spec, expected)
  }
  const first = await submit('plugin', 'slow', plugin('slow', '1.0.0'))
  assert.equal(first.status, 'pending')
  const approving = evolve.approve(first.id)
  evolve.close()
  let opened = false
  const next = open().then((store) => { opened = true; return store })
  await new Promise<void>((resolve) => { setImmediate(resolve) })
  assert.equal(opened, false)
  while (release === undefined) await new Promise<void>((resolve) => { setImmediate(resolve) })
  release()
  assert.equal((await approving).status, 'effective')
  const reopened = await next
  assert.equal(reopened.list()[0]?.effective, 1)
  assert.equal(reopened.pending().length, 0)

  // A change scheduled for the end of a turn: the reopened store applies it.
  host.install = install
  reopened.setConfig({ gate: { plugin: { approval: false } } })
  const waiting = await reopened.submit({ kind: 'plugin', id: 'slow', files: plugin('slow', '1.0.1'), reason: 'Fix the count.', actor: 'agent', source: 'session:s1' })
  assert.equal(waiting.status, 'scheduled')
  reopened.close()
  const last = await open()
  assert.deepEqual((await last.resumeScheduled()).map(record => [record.status, record.version]), [['effective', 2]])
  assert.equal(last.list()[0]?.packageVersion, '1.0.1')
  assert.deepEqual(await last.resumeScheduled(), [])
})

test('an edit made by hand to a live skill becomes a version attributed to the user', async (t) => {
  const { home, evolve, submit, live } = await fixture(t)
  await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  assert.deepEqual(await evolve.reconcile(), [])
  const path = join(home, 'live', 'skills', 'invoice-check', 'SKILL.md')
  writeFileSync(path, `${live('invoice-check')}Step two, by hand.\n`)
  const [manual] = await evolve.reconcile()
  assert.deepEqual([manual?.actor, manual?.source, manual?.status, manual?.base, manual?.version], ['user', 'manual', 'effective', 1, 2])
  assert.equal(evolve.list()[0]?.effective, 2)
  assert.match(new TextDecoder().decode((await evolve.checkout('skill', 'invoice-check'))?.files.get('SKILL.md')?.content), /by hand/)
  assert.deepEqual(await evolve.reconcile(), [])
  // A broken edit is not recorded; a submission records pending manual edits first and builds on them.
  writeFileSync(path, 'no frontmatter\n')
  assert.deepEqual(await evolve.reconcile(), [])
  writeFileSync(path, `${new TextDecoder().decode((await evolve.checkout('skill', 'invoice-check'))?.files.get('SKILL.md')?.content)}Step three, by hand.\n`)
  const next = await submit('skill', 'invoice-check', skill('invoice-check', 'Rewritten.'))
  assert.deepEqual([next.base, next.version], [3, 4])
  // The user rolls back to the hand-made version like to any other.
  assert.equal((await evolve.rollback({ kind: 'skill', id: 'invoice-check', version: 2, actor: 'user', source: 'ui' })).status, 'effective')
  assert.match(live('invoice-check'), /Step two, by hand/)
})

test('the user releases or deletes an object; a later submission brings it back with its history', async (t) => {
  const userSkills = mkdtempSync(join(tmpdir(), 'evolve-user-skills-'))
  t.after(() => rmSync(userSkills, { recursive: true, force: true }))
  const { home, evolve, host, submit, open } = await fixture(t, { userSkills })
  await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  evolve.setConfig({ gate: { skill: { approval: true } } })
  const waiting = await submit('skill', 'invoice-check', skill('invoice-check', 'Step two.'))
  assert.equal(waiting.status, 'pending')

  await evolve.remove('skill', 'invoice-check', 'release')
  assert.match(readFileSync(join(userSkills, 'invoice-check', 'SKILL.md'), 'utf8'), /Step one/)
  assert.equal(existsSync(join(home, 'live', 'skills', 'invoice-check')), false)
  assert.deepEqual(evolve.list(), [])
  assert.equal(evolve.record(waiting.id).status, 'rejected')
  assert.equal(await evolve.approve(waiting.id).catch(code), 'state')
  assert.equal(await evolve.remove('skill', 'invoice-check', 'delete').catch(code), 'missing')
  assert.deepEqual((await open()).list(), [])

  // Back under management: the numbering continues, nothing is effective until the change applies.
  evolve.setConfig({ gate: { skill: { approval: false } } })
  const back = await submit('skill', 'invoice-check', skill('invoice-check', 'Step three.'))
  assert.deepEqual([back.status, back.base, back.version], ['effective', null, 2])
  // The released copy still exists, so releasing again is refused; deleting removes the live skill.
  assert.equal(await evolve.remove('skill', 'invoice-check', 'release').catch(code), 'occupied')
  await evolve.remove('skill', 'invoice-check', 'delete')
  assert.equal(existsSync(join(home, 'live', 'skills', 'invoice-check')), false)

  evolve.setConfig({ gate: { plugin: { approval: false } } })
  await submit('plugin', 'counter', plugin('counter', '1.0.0'))
  await evolve.remove('plugin', 'counter', 'release')
  assert.deepEqual(host.removed, [])
  await evolve.submit({ kind: 'plugin', id: 'counter', files: plugin('counter', '1.0.1'), reason: 'Again.', actor: 'user', source: 'ui' })
  await evolve.remove('plugin', 'counter', 'delete')
  assert.deepEqual(host.removed, ['@dsh-evolve/counter'])
  assert.deepEqual(evolve.list(), [])
})

test('a package the host installed is taken under management under its own name and changed like any plugin', async (t) => {
  const { evolve, host } = await fixture(t)
  const name = '@dsh-local/view-abc'
  const page = (version: string, body = 'export function apply() {}\n'): Files => new Map([
    ['package.json', utf8(JSON.stringify({ name, version, type: 'module', engines: { dsh: '^0.3.0-rc.1' }, dsh: { bundle: { patch: './cordis.patch.yml' } } }))],
    ['cordis.patch.yml', utf8(`- insert:\n    - id: '${name}:page'\n      name: '${name}'\n`)],
    ['index.js', utf8(body)],
  ])
  const adopt = (files: Files, revive = true) => evolve.adoptInstalled({ id: 'view-abc', package: name, title: '计数器', files, reason: 'Created from a card.', revive })

  const first = await adopt(page('1.0.0'))
  assert.deepEqual([first?.status, first?.version, first?.source, first?.actor, first?.packageVersion], ['effective', 1, 'host', 'user', '1.0.0'])
  // Nothing is installed again, and the same content is not recorded twice.
  assert.equal(host.installs.length, 0)
  assert.equal(await adopt(page('1.0.0')), undefined)
  assert.deepEqual(evolve.list().map(object => [object.id, object.title, object.package, object.effective]), [['view-abc', '计数器', name, 1]])
  // A package under another name is not taken.
  assert.equal(await evolve.adoptInstalled({ id: 'view-other', package: '@dsh-local/view-other', title: '', files: page('1.0.0'), reason: 'x', revive: true }), undefined)

  // A change keeps the package name, needs a higher version, and installs under that name.
  evolve.setConfig({ gate: { plugin: { approval: false } } })
  const renamed = new Map(page('1.0.1'))
  renamed.set('package.json', utf8(JSON.stringify({ name: '@dsh-evolve/view-abc', version: '1.0.1', engines: { dsh: '*' }, dsh: { bundle: { patch: './cordis.patch.yml' } } })))
  const wrong = await evolve.submit({ kind: 'plugin', id: 'view-abc', files: renamed, reason: 'Rename.', actor: 'agent', source: 'ui' })
  assert.deepEqual([wrong.status, wrong.gate[0]?.detail], ['rejected', `package name must be "${name}"`])
  const changed = await evolve.submit({ kind: 'plugin', id: 'view-abc', files: page('1.0.1', 'export function apply() { /* plus one */ }\n'), reason: 'Rename the button.', actor: 'agent', source: 'ui' })
  assert.deepEqual([changed.status, changed.version], ['effective', 2])
  assert.deepEqual(host.installs.map(install => install.expected), [{ name, version: '1.0.1' }])

  // A change of version replaces the installed package in two steps.
  const withClient = (version: string): Files => {
    const files = new Map(page(version))
    files.set('package.json', utf8(JSON.stringify({ name, version, engines: { dsh: '*' }, dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web' } } })))
    return files
  }
  assert.deepEqual(host.removed, [name])
  host.removed.length = 0
  await evolve.submit({ kind: 'plugin', id: 'view-abc', files: withClient('1.0.2'), reason: 'Add the page.', actor: 'agent', source: 'ui' })
  await evolve.submit({ kind: 'plugin', id: 'view-abc', files: page('1.0.3'), reason: 'Drop the page.', actor: 'agent', source: 'ui' })
  assert.deepEqual(host.removed, [name, name])
  host.removed.length = 0
  await evolve.rollback({ kind: 'plugin', id: 'view-abc', version: 2, actor: 'user', source: 'ui' })
  assert.deepEqual(host.removed, [name])
  host.removed.length = 0
  const restored = await adopt(page('1.0.0'))
  assert.deepEqual([restored?.version, restored?.base], [5, 2])

  // Uninstalled by another path: the object leaves management; found installed again, it returns.
  assert.equal(await evolve.uninstalled('@dsh-local/view-unknown'), false)
  assert.equal(await evolve.uninstalled(name), true)
  assert.deepEqual(evolve.list(), [])
  assert.deepEqual(host.removed, [])
  const back = await adopt(page('1.0.0'), false)
  assert.deepEqual([back?.version, evolve.list()[0]?.package], [6, name])
  // Released by the user: the package stays installed, a scan leaves it alone, a new installation takes it back.
  await evolve.remove('plugin', 'view-abc', 'release')
  assert.equal(await adopt(page('1.0.0'), false), undefined)
  assert.equal((await adopt(page('1.0.0')))?.version, 7)
  // Deleting it here uninstalls the package under its own name.
  await evolve.remove('plugin', 'view-abc', 'delete')
  assert.deepEqual(host.removed, [name])
})

test('install scripts and scheduled-review policy force approval even when the gate switch is off', async (t) => {
  const { evolve, submit } = await fixture(t)
  evolve.setConfig({ gate: { plugin: { approval: false } } })
  const scripted = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.0', { scripts: { postinstall: 'node setup.js' } }))
  assert.equal(scripted.status, 'pending')
  evolve.setConfig({ scheduledChanges: 'approval' })
  const reviewed = await evolve.submit({ kind: 'skill', id: 'invoice-check', files: skill('invoice-check', 'Step.'), reason: 'Weekly review.', actor: 'review', source: 'schedule' })
  assert.equal(reviewed.status, 'pending')
  const byUser = await evolve.submit({ kind: 'skill', id: 'meeting-notes', files: skill('meeting-notes', 'Step.'), reason: 'Manual edit.', actor: 'user', source: 'ui' })
  assert.equal(byUser.status, 'effective')
})

test('the package check script decides the gate and can be switched off', async (t) => {
  const { evolve, submit } = await fixture(t)
  evolve.setConfig({ gate: { plugin: { approval: false } } })
  const failing = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.0', { scripts: { check: 'echo broken && exit 3' } }))
  assert.equal(failing.status, 'rejected')
  assert.deepEqual(failing.gate.map(c => [c.check, c.outcome]), [['format', 'passed'], ['packageCheck', 'failed']])
  assert.match(failing.gate[1]!.detail!, /broken/)
  const passing = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.0', { scripts: { check: 'exit 0' } }))
  assert.deepEqual(passing.gate.map(c => [c.check, c.outcome]), [['format', 'passed'], ['packageCheck', 'passed']])
  evolve.setConfig({ gate: { plugin: { packageCheck: false } } })
  const skipped = await submit('plugin', 'weekly-report', plugin('weekly-report', '1.0.1', { scripts: { check: 'exit 3' } }))
  assert.deepEqual(skipped.gate.map(c => c.check), ['format'])
  assert.equal(skipped.status, 'effective')
})

test('with the cases check on, a skill change runs it against the content in effect and a failure rejects the change', async (t) => {
  const seen: (string | undefined)[] = []
  const { evolve, submit, live } = await fixture(t, {
    cases: (files, previous) => {
      seen.push(previous && new TextDecoder().decode(previous.get('SKILL.md')?.content))
      const body = new TextDecoder().decode(files.get('SKILL.md')?.content)
      return Promise.resolve(body.includes('worse') ? { check: 'cases', outcome: 'failed', detail: 'new 0/1, previous 1/1' } : { check: 'cases', outcome: 'passed', detail: 'new 1/1' })
    },
  })
  evolve.setConfig({ gate: { skill: { cases: true }, plugin: { cases: true, approval: false } } })
  const first = await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'))
  assert.deepEqual([first.status, first.gate.map(check => `${check.check}:${check.outcome}`)], ['effective', ['format:passed', 'cases:passed']])
  const worse = await submit('skill', 'invoice-check', skill('invoice-check', 'A worse step.'))
  assert.deepEqual([worse.status, worse.gate.at(-1)?.detail], ['rejected', 'new 0/1, previous 1/1'])
  assert.match(live('invoice-check'), /Step one/)
  assert.equal(seen[0], undefined)
  assert.match(seen[1] ?? '', /Step one/)
  // Plugins have no cases.
  const plug = await submit('plugin', 'counter', plugin('counter', '1.0.0'))
  assert.deepEqual(plug.gate.find(check => check.check === 'cases'), { check: 'cases', outcome: 'skipped', detail: 'cases apply to skills' })
})

test('configuration merges partial input, ignores wrong types and persists', async (t) => {
  const { evolve, open } = await fixture(t)
  assert.deepEqual(evolve.config.gate, { skill: { cases: false, approval: false }, plugin: { packageCheck: true, cases: false, approval: true } })
  evolve.setConfig({ gate: { skill: { approval: true, cases: 'yes' }, plugin: null }, scheduledChanges: 'sometimes', review: { weekday: 9, time: '25:00' }, signals: 'no' })
  assert.deepEqual(evolve.config.gate.skill, { cases: false, approval: true })
  assert.equal(evolve.config.gate.plugin.approval, true)
  assert.equal(evolve.config.scheduledChanges, 'gate')
  assert.deepEqual([evolve.config.review, evolve.config.signals, evolve.config.pages], [{ enabled: true, weekday: 1, time: '09:00' }, true, true])
  evolve.setConfig({ review: { enabled: false, weekday: 5, time: '18:30' }, signals: false, pages: false })
  assert.deepEqual([evolve.config.review, evolve.config.signals, evolve.config.pages], [{ enabled: false, weekday: 5, time: '18:30' }, false, false])
  assert.deepEqual((await open()).config, evolve.config)
})

test('the repository is readable by standard git', async (t) => {
  let hasGit = true
  try { execFileSync('git', ['--version'], { stdio: 'ignore' }) } catch { hasGit = false }
  if (!hasGit) return t.skip('git is not installed')
  const { home, submit } = await fixture(t)
  await submit('skill', 'invoice-check', skill('invoice-check', 'Step one.'), 'First version.')
  await submit('skill', 'invoice-check', skill('invoice-check', 'Step two.'), 'Second version.')
  const git = (...args: string[]) => execFileSync('git', ['--git-dir', join(home, 'repo'), ...args], { encoding: 'utf8' })
  assert.deepEqual(git('log', '--format=%s|%an', 'refs/heads/skill/invoice-check').trim().split('\n'), ['Second version.|agent', 'First version.|agent'])
  assert.match(git('show', 'refs/evolve/skill/invoice-check/v1:SKILL.md'), /Step one\./)
  assert.match(git('diff', '--stat', 'refs/evolve/skill/invoice-check/v1', 'refs/evolve/skill/invoice-check/v2'), /SKILL\.md/)
  assert.equal(git('fsck', '--no-dangling').trim(), '')
})

test('a plugin version the host accepted and does not serve yet waits for a restart', async (t) => {
  const { evolve, host } = await fixture(t)
  evolve.setConfig({ gate: { plugin: { approval: false } } })
  const submit = (version: string) => evolve.submit({ kind: 'plugin', id: 'counter', files: plugin('counter', version), reason: 'Change the counter.', actor: 'agent', source: 'ui' })
  const waiting = () => evolve.list()[0]?.restart

  // The first version arrives on its own; later ones replace the installed package in two steps.
  await submit('1.0.0')
  assert.deepEqual([host.removed.length, waiting()], [0, undefined])
  await submit('1.0.1')
  assert.deepEqual([host.removed, waiting()], [['@dsh-evolve/counter'], undefined])

  // The host still serves the earlier client half.
  host.served.push('restart')
  assert.equal((await submit('1.0.2')).status, 'effective')
  assert.equal(waiting(), true)
  await submit('1.0.3')
  assert.equal(waiting(), undefined)
  // The host reported the restart itself.
  host.next.push({ ok: true, restartRequired: true })
  await submit('1.0.4')
  assert.equal(waiting(), true)
  // A version the host serves ends the wait.
  await evolve.rollback({ kind: 'plugin', id: 'counter', version: 1, actor: 'user', source: 'ui' })
  assert.equal(waiting(), undefined)
})
