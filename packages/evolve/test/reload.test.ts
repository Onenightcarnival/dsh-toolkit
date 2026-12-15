import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { PluginHost } from '../src/apply.ts'
import { Evolve } from '../src/engine.ts'
import type { Files } from '../src/model.ts'
import { writeDirectory } from '../src/pack.ts'
import { reload, stagePage, verifyClient, verifyRows, type ClientModules, type HotReload } from '../src/reload.ts'

const uuid = 'abc12345-0123-4567-abcd-123456789abc'
const id = `view-${uuid}`, name = `@dsh-local/${id}`
const file = (value: string) => ({ content: Buffer.from(value), executable: false })
function page(version: number): Files {
  const manifest = {
    name, version: `${version}.0.0`, engines: { dsh: '*' }, exports: { './client': './dist/client.js' },
    dsh: { client: { platform: 'web' }, bundle: { patch: './cordis.patch.yml' } },
  }
  return new Map([
    ['package.json', file(JSON.stringify(manifest))],
    ['cordis.patch.yml', file('[]')],
    ['dist/client.js', file(`client-${version}`)],
    ['dist/index.js', file(`server-${version}`)],
    [`v${version}`, file('version specific')],
  ])
}

function fixture(t: { after(fn: () => void): void }) {
  const profile = mkdtempSync(join(tmpdir(), 'evolve-page-'))
  t.after(() => rmSync(profile, { recursive: true, force: true }))
  const dir = join(profile, 'created-plugins', uuid)
  writeDirectory(dir, page(1))
  const read = () => readFileSync(join(dir, 'dist/index.js'), 'utf8')
  return { profile, dir, read }
}

test('an approved page, a failed activation and a rollback replace both runtime files before each install', async (t) => {
  const { profile, dir, read } = fixture(t)
  const operations: string[] = []
  const host: PluginHost = {
    profile,
    remove() { operations.push(`remove ${read()}`); return Promise.resolve() },
    install(spec, expected) {
      assert.equal(existsSync(spec.slice(5)), true)
      const version = expected.version[0]!
      assert.equal(read(), `server-${version}`)
      assert.equal(readFileSync(join(dir, 'dist/client.js'), 'utf8'), `client-${version}`)
      operations.push(`install ${read()}`)
      return Promise.resolve({ ok: true })
    },
    settle() {
      if (read() === 'server-3') return Promise.reject(new Error('inactive plugin entry'))
      return Promise.resolve('live')
    },
  }
  const store = await Evolve.open({ home: join(profile, 'evolve'), host })
  await store.adoptInstalled({ id, package: name, title: 'test', files: page(1), reason: 'test', revive: true })
  const submit = (version: number) => store.submit({ kind: 'plugin', id, files: page(version), reason: 'update', actor: 'agent', source: 'ui' })
  const pending = await submit(2)
  assert.equal(read(), 'server-1')
  assert.equal((await store.approve(pending.id)).status, 'effective')
  assert.equal(existsSync(join(dir, 'v1')), false)
  const failed = await store.approve((await submit(3)).id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error ?? '', /inactive plugin entry/)
  assert.equal(read(), 'server-2')
  assert.equal(store.list()[0]?.effective, 2)
  assert.equal(existsSync(join(dir, 'v3')), false)
  await store.rollback({ kind: 'plugin', id, version: 1, actor: 'user', source: 'ui' })
  assert.equal(read(), 'server-1')
  assert.equal(existsSync(join(dir, 'v2')), false)
  assert.deepEqual(readdirSync(join(profile, 'created-plugins')), [uuid])
  assert.deepEqual(operations.filter(op => op.startsWith('install')), ['install server-2', 'install server-3', 'install server-2', 'install server-1'])
})

test('only a matching managed page may be replaced, with no writes outside its root', (t) => {
  const { profile, dir, read } = fixture(t)
  assert.equal(stagePage(profile, '@dsh-evolve/monitor', page(2), page(1)), undefined)
  assert.equal(stagePage(profile, '@dsh-local/view-../other', page(2), page(1)), undefined)
  const invalid = new Map(page(2))
  invalid.set('../outside', file('bad'))
  assert.throws(() => stagePage(profile, name, invalid, page(1)), /invalid page file/)
  assert.equal(read(), 'server-1')
  writeFileSync(join(dir, 'package.json'), '{"name":"unrelated"}')
  assert.throws(() => stagePage(profile, name, page(2), page(1)), /mismatch/)
  assert.equal(existsSync(join(profile, 'created-plugins/outside')), false)
})

test('unchanged local data survives publication and the original directory is restored on failure', (t) => {
  const { profile, dir, read } = fixture(t)
  writeFileSync(join(dir, 'local.txt'), 'keep')
  const change = stagePage(profile, name, page(2), page(1))!
  change.publish()
  assert.equal(read(), 'server-2')
  assert.equal(readFileSync(join(dir, 'local.txt'), 'utf8'), 'keep')
  change.finish(false)
  assert.equal(read(), 'server-1')
  mkdirSync(join(dir, '.git'))
  assert.throws(() => stagePage(profile, name, page(2), page(1)), /unmanaged/)
})

test('only the serialized reconciliation runs, with fallback for pending modules or absent HMR', async () => {
  let locked = false
  const hmr: HotReload = {
    async runExclusive(task) {
      locked = true
      try { return await task() } finally { locked = false }
    },
    reconcileProfile(ids) {
      assert.equal(locked, true)
      assert.deepEqual(ids, ['a', 'b'])
      return Promise.resolve({ pending: [] })
    },
  }
  assert.equal(await reload(hmr, ['a', 'b']), 'live')
  assert.equal(await reload(undefined, []), 'restart')
  hmr.reconcileProfile = () => Promise.resolve({ pending: [{}] })
  assert.equal(await reload(hmr, []), 'restart')
  hmr.reconcileProfile = () => Promise.resolve({ pending: [], restartReason: 'package-moved' })
  assert.equal(await reload(hmr, []), 'restart')
})

test('a matching client bundle and a published revision are both required', (t) => {
  const { dir } = fixture(t)
  const modules: ClientModules = {
    rebuilt: () => 'r1',
    artifactBaseline: () => ({ path: join(dir, 'dist/client.js') }),
    graph: () => ({ entries: [{ id: name, rev: 'r1' }] }),
  }
  verifyClient(modules, name, page(1))
  assert.throws(() => verifyClient(modules, name, page(2)), /not published/)
  modules.rebuilt = () => 'r2'
  assert.throws(() => verifyClient(modules, name, page(1)), /not published/)
})

test('a registration the profile switched off is not expected to run', () => {
  const rows = [{ rowId: 'panel', entryId: 'e1' }, { rowId: 'optional', entryId: 'e2' }]
  const active = { entryId: 'e1', enabled: true, fiberPhase: 'active' }
  verifyRows(rows, [active, { entryId: 'e2', enabled: false, fiberPhase: null }])
  verifyRows(rows, undefined)
  assert.throws(() => verifyRows(rows, [active, { entryId: 'e2', enabled: true, fiberPhase: 'pending' }]), /inactive plugin entry: optional/)
  assert.throws(() => verifyRows(rows, [active, { entryId: 'e2', enabled: true, fiberPhase: 'failed', diagnostic: 'boom' }]), /boom/)
  assert.throws(() => verifyRows([{ rowId: 'unloaded' }], [active]), /inactive plugin entry: unloaded/)
})
