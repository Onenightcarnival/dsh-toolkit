import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { hookInstalls } from '../src/install-hook.ts'
import { pageId, readPage } from '../src/pages.ts'

const settle = () => new Promise<void>((resolve) => { setImmediate(resolve) })

class Manager {
  calls: string[] = []
  installBundle(spec: string, options?: { fail?: boolean }): Promise<{ application: string; bundle?: string }> {
    this.calls.push(`install ${spec}`)
    return options?.fail ? Promise.reject(new Error('offline')) : Promise.resolve({ application: 'applied', bundle: `pkg:${spec}` })
  }

  removeBundle(name: string): Promise<{ application: string }> {
    this.calls.push(`remove ${name}`)
    return Promise.resolve({ application: name === 'stuck' ? 'failed' : 'applied' })
  }
}

test('the hook reports installations and removals without changing what callers get', async () => {
  const manager = new Manager()
  const seen: string[] = []
  const warnings: string[] = []
  const hook = hookInstalls(manager, {
    installed: (spec, outcome, own) => {
      seen.push(`installed ${spec} ${String(outcome.bundle)} ${String(own)}`)
      if (spec === 'boom') throw new Error('observer failed')
    },
    removed: (name, own) => { seen.push(`removed ${name} ${String(own)}`) },
  }, (message) => { warnings.push(message) })
  assert.equal(hook.attached, true)

  // The caller gets the original result; a proxy of the manager goes through the same wrapper.
  assert.deepEqual(await manager.installBundle('a'), { application: 'applied', bundle: 'pkg:a' })
  assert.deepEqual(await (Object.create(manager) as Manager).installBundle('b'), { application: 'applied', bundle: 'pkg:b' })
  assert.deepEqual(await hook.own('c', () => manager.installBundle('c')), { application: 'applied', bundle: 'pkg:c' })
  await manager.removeBundle('x')
  await hook.own('y', () => manager.removeBundle('y'))
  await manager.removeBundle('stuck')
  await settle()
  assert.deepEqual(seen, ['installed a pkg:a false', 'installed b pkg:b false', 'installed c pkg:c true', 'removed x false', 'removed y true'])

  // A failing call still fails for the caller and is not reported; a failing observer fails nobody.
  await assert.rejects(manager.installBundle('d', { fail: true }), /offline/)
  assert.deepEqual(await manager.installBundle('boom'), { application: 'applied', bundle: 'pkg:boom' })
  await settle()
  assert.equal(seen.includes('installed d undefined false'), false)
  assert.deepEqual(warnings, ['evolve: an install observer failed'])

  hook.detach()
  await manager.installBundle('e')
  await settle()
  assert.equal(seen.some(entry => entry.startsWith('installed e')), false)
  assert.equal(Object.hasOwn(Manager.prototype, 'installBundle') && manager.installBundle === Manager.prototype.installBundle, true)
})

test('a manager without the two methods leaves the hook detached with the reason', async () => {
  const hook = hookInstalls({ installBundle: () => Promise.resolve({}) }, { installed: () => undefined, removed: () => undefined }, () => undefined)
  assert.deepEqual([hook.attached, hook.reason], [false, 'the plugin manager has no installBundle method'])
  assert.equal(await hook.own('k', () => Promise.resolve(1)), 1)
  hook.detach()
})

test('a page package is recognised by its name and read from where it was installed', (t) => {
  assert.equal(pageId('@dsh-local/view-6f413ccc-f693-42de-b576-42b9c78f22d6'), 'view-6f413ccc-f693-42de-b576-42b9c78f22d6')
  assert.equal(pageId('@dsh-local/other'), undefined)
  assert.equal(pageId('@dsh-evolve/view-x'), undefined)
  assert.equal(pageId('@dsh-local/view-Bad_Name'), undefined)

  const root = mkdtempSync(join(tmpdir(), 'evolve-pages-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const name = '@dsh-local/view-abc'
  const source = join(root, 'created', 'abc')
  mkdirSync(join(source, 'locale'), { recursive: true })
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name, version: '1.0.0', description: 'A counter.' }))
  writeFileSync(join(source, 'client.js'), '// page\n')
  writeFileSync(join(source, 'locale', 'zh.json'), JSON.stringify({ meta: { title: '计数器' } }))
  writeFileSync(join(source, 'locale', 'en.json'), JSON.stringify({ meta: { title: 'Counter' } }))
  mkdirSync(join(root, 'modules', '@dsh-local'), { recursive: true })
  symlinkSync(source, join(root, 'modules', name))

  const direct = readPage(name, source, undefined, 'zh')
  assert.deepEqual([direct?.title, [...direct?.files.keys() ?? []].sort()], ['计数器', ['client.js', 'locale/en.json', 'locale/zh.json', 'package.json']])
  // Without a usable spec the package is read through the profile's modules, where it is a link.
  assert.equal(readPage(name, 'not-a-path', join(root, 'modules'), 'en')?.title, 'Counter')
  rmSync(join(source, 'locale'), { recursive: true })
  assert.equal(readPage(name, '', join(root, 'modules'), 'zh')?.title, 'A counter.')
  assert.equal(readPage('@dsh-local/view-none', '', join(root, 'modules'), 'zh'), undefined)
})
