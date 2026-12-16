import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { Evolve } from '../src/engine.ts'
import { packTarball, readDirectory } from '../src/pack.ts'
import { compareSemver, parseFrontmatter } from '../src/text.ts'
import { evolveTools } from '../src/tools.ts'

async function fixture(t: { after(fn: () => void): void }) {
  const root = mkdtempSync(join(tmpdir(), 'evolve-tools-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'workspace')
  mkdirSync(cwd)
  const evolve = Evolve.open({ home: join(root, 'home') })
  const tools = evolveTools(evolve, { cwd: () => Promise.resolve(cwd) })
  const context = { callId: 'call-test', agent: { session: { id: 'session-test' } } } as unknown as ToolRunContext
  const run = async (name: string, args: unknown = {}) => JSON.parse(await tools.find(tool => tool.name === name)!.execute(args, context) as string)
  return { root, cwd, run, evolve: await evolve }
}

test('checkout of an unknown id writes a template; submit records it and the next checkout returns the effective version', async (t) => {
  const { cwd, run, evolve } = await fixture(t)
  const dir = join(cwd, '.dsh-evolve', 'invoice-check')
  const created = await run('evolve_checkout', { kind: 'skill', id: 'invoice-check', dir, title: 'Invoice check' })
  assert.deepEqual([created.ok, created.created, created.version, created.files], [true, true, null, ['SKILL.md']])
  const template = readFileSync(join(dir, 'SKILL.md'), 'utf8')
  assert.equal(parseFrontmatter(template).name, 'invoice-check')
  const untouched = await run('evolve_submit', { kind: 'skill', id: 'invoice-check', dir, reason: 'Submit the template as it is.' })
  assert.deepEqual([untouched.status, untouched.gate[0].detail], ['rejected', 'frontmatter description is still the template text'])
  writeFileSync(join(dir, 'SKILL.md'), template
    .replace(/^description: .*$/m, 'description: Check invoices against the expense sheet.')
    .replace('1. \n', '1. Strip thousands separators before comparing amounts.\n'))
  const submitted = await run('evolve_submit', { kind: 'skill', id: 'invoice-check', dir, reason: 'Amounts with separators were not handled.', title: 'Invoice check' })
  assert.deepEqual([submitted.ok, submitted.status, submitted.version, submitted.workingCopy], [true, 'effective', 1, 'removed'])
  // The rejected attempt kept the working copy; the recorded one removed it.
  assert.equal(existsSync(dir), false)
  assert.match(submitted.next, /in effect/)
  assert.equal(evolve.history('skill', 'invoice-check')[0]!.source, 'session:session-test')
  const listed = await run('evolve_list')
  assert.deepEqual(listed.objects.map((o: { id: string; title: string; effective: number }) => [o.id, o.title, o.effective]), [['invoice-check', 'Invoice check', 1]])
  const again = join(cwd, 'copy')
  const checkedOut = await run('evolve_checkout', { kind: 'skill', id: 'invoice-check', dir: again })
  assert.deepEqual([checkedOut.created, checkedOut.version], [false, 1])
  assert.match(readFileSync(join(again, 'SKILL.md'), 'utf8'), /thousands separators/)
  const history = await run('evolve_history', { kind: 'skill', id: 'invoice-check' })
  assert.deepEqual([history.total, history.records[0].status, history.records[0].reason], [2, 'effective', 'Amounts with separators were not handled.'])
  assert.equal(history.records[1].status, 'rejected')
})

test('the plugin template passes the gate and waits for approval; an agent rollback goes through the gate too', async (t) => {
  const { cwd, run, evolve } = await fixture(t)
  const dir = join(cwd, 'weekly-report')
  const created = await run('evolve_checkout', { kind: 'plugin', id: 'weekly-report', dir })
  assert.deepEqual(created.files, ['package.json', 'cordis.patch.yml', 'index.js'])
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).engines.dsh, '>=0.3.0-rc.1 <0.4.0-0')
  const submitted = await run('evolve_submit', { kind: 'plugin', id: 'weekly-report', dir, reason: 'The user asked for a weekly report plugin.' })
  assert.equal(submitted.status, 'pending')
  assert.match(submitted.next, /approval/)
  evolve.setConfig({ gate: { skill: { approval: true } } })
  const skillDir = join(cwd, 'skill')
  await run('evolve_checkout', { kind: 'skill', id: 'notes', dir: skillDir })
  writeFileSync(join(skillDir, 'SKILL.md'), readFileSync(join(skillDir, 'SKILL.md'), 'utf8').replace(/^description: .*$/m, 'description: Keep notes of a meeting.'))
  const first = await evolve.submit({ kind: 'skill', id: 'notes', files: readDirectory(skillDir), reason: 'Create.', actor: 'user', source: 'ui' })
  writeFileSync(join(skillDir, 'SKILL.md'), `${readFileSync(join(skillDir, 'SKILL.md'), 'utf8')}More.\n`)
  await evolve.submit({ kind: 'skill', id: 'notes', files: readDirectory(skillDir), reason: 'Extend.', actor: 'user', source: 'ui' })
  const rollback = await run('evolve_rollback', { kind: 'skill', id: 'notes', version: first.version, reason: 'The extension confused the steps.' })
  assert.deepEqual([rollback.type, rollback.status], ['rollback', 'pending'])
})

test('working copies stay inside the working directory, in an empty directory, without symbolic links', async (t) => {
  const { root, cwd, run } = await fixture(t)
  const outside = await run('evolve_checkout', { kind: 'skill', id: 'a', dir: join(root, 'elsewhere') })
  assert.deepEqual([outside.ok, outside.error.code], [false, 'directory'])
  assert.equal((await run('evolve_checkout', { kind: 'skill', id: 'a', dir: '../outside' })).error.code, 'directory')
  assert.equal((await run('evolve_checkout', { kind: 'skill', id: 'a', dir: 'relative/path' })).dir, join(cwd, 'relative', 'path'))
  assert.equal((await run('evolve_checkout', { kind: 'skill', id: 'a', dir: cwd })).error.code, 'directory')
  const dir = join(cwd, 'a')
  mkdirSync(dir)
  writeFileSync(join(dir, 'note.txt'), 'existing')
  assert.equal((await run('evolve_checkout', { kind: 'skill', id: 'a', dir })).error.code, 'occupied')
  await assert.rejects(run('evolve_checkout', { kind: 'widget', id: 'a', dir: join(cwd, 'b') }), /must be one of/)
  assert.equal((await run('evolve_checkout', { kind: 'skill', id: 'Bad_Id', dir: join(cwd, 'b') })).error.code, 'invalid')
  assert.equal((await run('evolve_submit', { kind: 'skill', id: 'a', dir: join(cwd, 'missing'), reason: 'x' })).error.code, 'missing')
  symlinkSync(join(dir, 'note.txt'), join(dir, 'link.txt'))
  assert.equal((await run('evolve_submit', { kind: 'skill', id: 'a', dir, reason: 'x' })).error.code, 'content')
  assert.equal((await run('evolve_history', { kind: 'skill', id: 'unknown' })).error.code, 'missing')
})

test('tarballs are deterministic and long paths use the ustar prefix', () => {
  const file = { content: new TextEncoder().encode('x'), executable: true }
  const long = `${'d'.repeat(60)}/${'e'.repeat(60)}/file.js`
  const a = packTarball(new Map([['b.js', file], [long, file]]))
  const b = packTarball(new Map([[long, file], ['b.js', file]]))
  assert.deepEqual(a, b)
  assert.throws(() => packTarball(new Map([['x'.repeat(300), file]])), /path too long/)
})

test('semantic versions compare by precedence', () => {
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.1.0', '2.0.0']
  for (let i = 1; i < ordered.length; i++) assert.ok(compareSemver(ordered[i - 1]!, ordered[i]!) < 0, `${ordered[i - 1]} < ${ordered[i]}`)
  assert.equal(compareSemver('1.2.3+build.1', '1.2.3'), 0)
  assert.throws(() => compareSemver('1.2', '1.2.3'))
})
