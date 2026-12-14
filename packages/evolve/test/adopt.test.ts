import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { adoptable, readAdoptable } from '../src/adopt.ts'
import { ToolOwners } from '../src/tool-owners.ts'

const temp = (t: { after(fn: () => void): void }) => {
  const dir = mkdtempSync(join(tmpdir(), 'evolve-adopt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const text = (name: string, description = 'Does things.') => `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`

test('skills of the user directory qualify when their name matches their place and they are not managed', (t) => {
  const root = temp(t)
  assert.deepEqual(adoptable(join(root, 'absent'), new Set()), [])
  mkdirSync(join(root, 'notes'))
  writeFileSync(join(root, 'notes', 'SKILL.md'), text('notes'))
  writeFileSync(join(root, 'notes', 'extra.txt'), 'x')
  writeFileSync(join(root, 'flat.md'), text('flat', 'Flat file.'))
  mkdirSync(join(root, 'renamed'))
  writeFileSync(join(root, 'renamed', 'SKILL.md'), text('other'))
  mkdirSync(join(root, 'Bad_Name'))
  writeFileSync(join(root, 'Bad_Name', 'SKILL.md'), text('Bad_Name'))
  mkdirSync(join(root, '.system'))
  writeFileSync(join(root, '.system', 'SKILL.md'), text('.system'))
  mkdirSync(join(root, 'managed'))
  writeFileSync(join(root, 'managed', 'SKILL.md'), text('managed'))
  assert.deepEqual(adoptable(root, new Set(['managed'])), [{ id: 'flat', description: 'Flat file.' }, { id: 'notes', description: 'Does things.' }])

  const directory = readAdoptable(root, 'notes')
  assert.deepEqual([...directory?.files.keys() ?? []].sort(), ['SKILL.md', 'extra.txt'])
  directory?.remove()
  assert.equal(existsSync(join(root, 'notes')), false)
  const flat = readAdoptable(root, 'flat')
  assert.deepEqual([...flat?.files.keys() ?? []], ['SKILL.md'])
  flat?.remove()
  assert.equal(existsSync(join(root, 'flat.md')), false)
  assert.equal(readAdoptable(root, 'renamed'), undefined)
})

test('tools that appear during the installation of a managed plugin belong to it', async (t) => {
  const home = temp(t)
  let registered = ['read', 'write']
  const owners = new ToolOwners(home, () => registered, 0)
  await owners.track('counter', () => { registered = [...registered, 'count_words']; return Promise.resolve('applied') }, result => result === 'applied')
  assert.equal(owners.owner('count_words'), 'counter')
  assert.equal(owners.owner('read'), undefined)
  // A new version renames its tool: the plugin's own earlier tool does not count as present before.
  await owners.track('counter', () => { registered = ['read', 'write', 'count_text']; return Promise.resolve('applied') }, result => result === 'applied')
  assert.deepEqual([owners.owner('count_words'), owners.owner('count_text')], [undefined, 'counter'])
  // A failed installation changes nothing; the record survives a restart; a removed plugin is forgotten.
  await owners.track('counter', () => { registered = ['read']; return Promise.resolve('failed') }, result => result === 'applied')
  assert.equal(new ToolOwners(home, () => undefined).owner('count_text'), 'counter')
  owners.forget('counter')
  assert.equal(new ToolOwners(home, () => undefined).owner('count_text'), undefined)
})
