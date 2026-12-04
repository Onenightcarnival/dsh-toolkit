import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assetName, parseAssetRequest, storeAsset } from '../src/asset.ts'
import { applyEdit, EditJournal, HtmlEditError, parseEditRequest, planEdit } from '../src/edit.ts'
import { parseSkill } from '../src/skill-format.ts'

const dir = mkdtempSync(join(tmpdir(), 'dsh-html-'))
after(() => { rmSync(dir, { recursive: true, force: true }) })

function code(error: unknown): string | undefined {
  return error instanceof HtmlEditError ? error.code : undefined
}

test('parseEditRequest: accepts each edit kind for an HTML file', () => {
  const path = join(dir, 'a.html')
  const bodies: Array<Record<string, unknown>> = [
    { kind: 'text', changes: [{ start: 3, end: 5, expected: 'ab', replacement: 'xyz' }, { start: 5, end: 5, expected: '', replacement: 'q' }] },
    { kind: 'attribute', start: 2, end: 2, expected: '', name: 'style', value: 'color: red' },
    { kind: 'attribute', start: 2, end: 14, expected: ' STYLE = "a"', name: 'style', value: null },
    { kind: 'attribute', start: 2, end: 13, expected: 'src="a.png"', name: 'src', value: 'img/b%20c.png' },
    { kind: 'remove', start: 0, end: 8, expected: '<p>a</p>' },
    { kind: 'duplicate', start: 0, end: 8, expected: '<p>a</p>', separator: '\n  ' },
    { kind: 'swap', start: 0, firstEnd: 3, secondStart: 4, end: 7, expected: '<a> <b>' },
    { kind: 'undo', id: '0123456789abcdef' },
    { kind: 'redo', id: '0123456789abcdef' },
  ]
  for (const body of bodies) assert.deepEqual(parseEditRequest({ path, ...body }), { path, ...body })
})

test('parseEditRequest: refuses other files, ranges, markup in text and unlisted attributes', () => {
  const path = join(dir, 'a.html')
  const text = (change: Record<string, unknown>): Record<string, unknown> => ({ path, kind: 'text', changes: [change] })
  const cases: Array<Record<string, unknown> | null> = [
    null,
    { path },
    { path, kind: 'write', start: 0, end: 0, expected: '' },
    { ...text({ start: 0, end: 0, expected: '', replacement: '' }), path: 'relative.html' },
    { ...text({ start: 0, end: 0, expected: '', replacement: '' }), path: join(dir, 'a.js') },
    { path, kind: 'text', changes: [] },
    text({ start: 2, end: 1, expected: '', replacement: '' }),
    text({ start: 0, end: 2, expected: 'a', replacement: '' }),
    text({ start: 0.5, end: 1, expected: 'a', replacement: '' }),
    text({ start: 0, end: 1, expected: 'a', replacement: '<script>' }),
    text({ start: 0, end: 1, expected: '<', replacement: 'a' }),
    text({ start: 0, end: 0, expected: '', replacement: 'x'.repeat(64 * 1024 + 1) }),
    { path, kind: 'text', changes: [{ start: 4, end: 5, expected: 'a', replacement: 'b' }, { start: 2, end: 3, expected: 'a', replacement: 'b' }] },
    { path, kind: 'attribute', start: 0, end: 0, expected: '', name: 'onclick', value: 'x()' },
    { path, kind: 'attribute', start: 0, end: 0, expected: '', name: 'href', value: 'x' },
    { path, kind: 'attribute', start: 0, end: 0, expected: '', name: 'style', value: null },
    { path, kind: 'attribute', start: 0, end: 9, expected: 'class="a"', name: 'style', value: 'x' },
    { path, kind: 'attribute', start: 0, end: 19, expected: 'style="a"><script x', name: 'style', value: 'x' },
    { path, kind: 'attribute', start: 0, end: 0, expected: '', name: 'src', value: 'https://example.com/a.png' },
    { path, kind: 'attribute', start: 0, end: 0, expected: '', name: 'src', value: '/etc/a.png' },
    { path, kind: 'remove', start: 3, end: 3, expected: '' },
    { path, kind: 'duplicate', start: 0, end: 1, expected: 'a', separator: '<br>' },
    { path, kind: 'swap', start: 0, firstEnd: 5, secondStart: 4, end: 7, expected: '1234567' },
    { path, kind: 'swap', start: 0, firstEnd: 3, secondStart: 7, end: 7, expected: '1234567' },
    { path, kind: 'undo', id: '../x' },
  ]
  for (const body of cases) {
    assert.throws(() => parseEditRequest(body), (error: unknown) => code(error) === 'invalid', JSON.stringify(body)?.slice(0, 120))
  }
})

test('planEdit: composes each kind from the file text and refuses a changed span', () => {
  const source = '<p id="a">Hello</p> <b>x</b>'
  const apply = (operation: Parameters<typeof planEdit>[1]): string => {
    const plan = planEdit(source, operation)
    return source.slice(0, plan.start) + plan.replacement + source.slice(plan.end)
  }
  assert.equal(apply({ kind: 'text', changes: [{ start: 10, end: 15, expected: 'Hello', replacement: 'Bye' }, { start: 23, end: 24, expected: 'x', replacement: 'y' }] }), '<p id="a">Bye</p> <b>y</b>')
  assert.equal(apply({ kind: 'attribute', start: 9, end: 9, expected: '', name: 'style', value: 'a: "b"' }), '<p id="a" style="a: &quot;b&quot;">Hello</p> <b>x</b>')
  assert.equal(apply({ kind: 'remove', start: 20, end: 28, expected: '<b>x</b>' }), '<p id="a">Hello</p> ')
  assert.equal(apply({ kind: 'duplicate', start: 20, end: 28, expected: '<b>x</b>', separator: '\n' }), '<p id="a">Hello</p> <b>x</b>\n<b>x</b>')
  assert.equal(apply({ kind: 'swap', start: 0, firstEnd: 19, secondStart: 20, end: 28, expected: source }), '<b>x</b> <p id="a">Hello</p>')
  for (const operation of [
    { kind: 'text', changes: [{ start: 10, end: 15, expected: 'Hullo', replacement: 'Bye' }] },
    { kind: 'remove', start: 20, end: 40, expected: '<b>x</b>            ' },
    { kind: 'attribute', start: 9, end: 9, expected: 'x', name: 'style', value: 'a' },
  ] as const) {
    assert.throws(() => planEdit(source, operation), (error: unknown) => code(error) === 'conflict')
  }
})

test('applyEdit: preserves BOM, line endings, mode and other bytes; leaves no temporary file', async () => {
  const path = join(dir, 'page.html')
  const original = '﻿<h1>Title</h1>\r\n<p>Body</p>\r\n'
  writeFileSync(path, original)
  chmodSync(path, 0o640)
  const start = original.slice(1).indexOf('Title')
  const applied = await applyEdit({ path, kind: 'text', changes: [{ start, end: start + 5, expected: 'Title', replacement: 'Heading' }] }, new EditJournal())
  assert.deepEqual({ ...applied, id: '' }, { ok: true, id: '', start, end: start + 5, replacement: 'Heading' })
  const bytes = readFileSync(path)
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
  assert.equal(bytes.toString('utf8'), '﻿<h1>Heading</h1>\r\n<p>Body</p>\r\n')
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o640)
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), [])
})

test('applyEdit: undo and redo restore the exact text, in order, once each', async () => {
  const path = join(dir, 'history.html')
  const original = '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>\n'
  writeFileSync(path, original)
  const journal = new EditJournal()
  const read = (): string => readFileSync(path, 'utf8')
  const first = await applyEdit({ path, kind: 'remove', start: 5, end: 18, expected: '  <li>a</li>\n' }, journal)
  assert.equal(read(), '<ul>\n  <li>b</li>\n</ul>\n')
  const second = await applyEdit({ path, kind: 'text', changes: [{ start: 11, end: 12, expected: 'b', replacement: 'c' }] }, journal)
  assert.equal(read(), '<ul>\n  <li>c</li>\n</ul>\n')
  await assert.rejects(applyEdit({ path, kind: 'redo', id: second.id }, journal), (error: unknown) => code(error) === 'invalid')
  const undone = await applyEdit({ path, kind: 'undo', id: second.id }, journal)
  assert.deepEqual([undone.id, undone.replacement], [second.id, 'b'])
  await assert.rejects(applyEdit({ path, kind: 'undo', id: second.id }, journal), (error: unknown) => code(error) === 'invalid')
  await applyEdit({ path, kind: 'undo', id: first.id }, journal)
  assert.equal(read(), original)
  await applyEdit({ path, kind: 'redo', id: first.id }, journal)
  await applyEdit({ path, kind: 'redo', id: second.id }, journal)
  assert.equal(read(), '<ul>\n  <li>c</li>\n</ul>\n')
  writeFileSync(path, '<ul>\n  <li>edited elsewhere</li>\n</ul>\n')
  await assert.rejects(applyEdit({ path, kind: 'undo', id: second.id }, journal), (error: unknown) => code(error) === 'conflict')
  await assert.rejects(applyEdit({ path: join(dir, 'page.html'), kind: 'undo', id: first.id }, journal), (error: unknown) => code(error) === 'invalid')
  await assert.rejects(applyEdit({ path, kind: 'undo', id: 'ffffffffffffffff' }, journal), (error: unknown) => code(error) === 'invalid')
})

test('applyEdit: edits of one file run one after another', async () => {
  const path = join(dir, 'queue.html')
  writeFileSync(path, '<p>a</p><p>b</p>')
  const journal = new EditJournal()
  const results = await Promise.allSettled([
    applyEdit({ path, kind: 'text', changes: [{ start: 3, end: 4, expected: 'a', replacement: 'A' }] }, journal),
    applyEdit({ path, kind: 'text', changes: [{ start: 11, end: 12, expected: 'b', replacement: 'B' }] }, journal),
  ])
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled'])
  assert.equal(readFileSync(path, 'utf8'), '<p>A</p><p>B</p>')
})

test('applyEdit: a changed file is a conflict and stays untouched', async () => {
  const path = join(dir, 'conflict.html')
  writeFileSync(path, '<p>Now different</p>')
  await assert.rejects(applyEdit({ path, kind: 'text', changes: [{ start: 3, end: 8, expected: 'Hello', replacement: 'Bye' }] }, new EditJournal()), (error: unknown) => code(error) === 'conflict')
  assert.equal(readFileSync(path, 'utf8'), '<p>Now different</p>')
})

test('applyEdit: missing and non-UTF-8 files are unreadable', async () => {
  const insert = { kind: 'text', changes: [{ start: 0, end: 0, expected: '', replacement: 'x' }] } as const
  await assert.rejects(applyEdit({ path: join(dir, 'missing.html'), ...insert }, new EditJournal()), (error: unknown) => code(error) === 'unreadable')
  const path = join(dir, 'latin1.html')
  writeFileSync(path, Buffer.from([0x3c, 0x70, 0x3e, 0xe9, 0x3c]))
  await assert.rejects(applyEdit({ path, ...insert }, new EditJournal()), (error: unknown) => code(error) === 'unreadable')
})

test('storeAsset: writes an image under the HTML file directory without replacing files', async () => {
  const path = join(dir, 'site', 'index.html')
  mkdirSync(join(dir, 'site'))
  writeFileSync(path, '<img src="img/a.png">')
  const data = Buffer.from([1, 2, 3]).toString('base64')
  const request = (body: Record<string, unknown>) => parseAssetRequest({ path, directory: 'img', name: 'My photo?.PNG', data, ...body })
  assert.equal(await storeAsset(request({})), 'img/My photo-.png')
  assert.equal(await storeAsset(request({})), 'img/My photo--1.png')
  assert.equal(await storeAsset(request({ directory: '', name: 'photo.PNG' })), 'photo.png')
  assert.deepEqual([...readFileSync(join(dir, 'site', 'img', 'My photo-.png'))], [1, 2, 3])
  assert.deepEqual(assetName('a/b\\c.jpeg'), { stem: 'a-b-c', extension: 'jpeg' })
  for (const body of [
    { directory: '../up' }, { directory: '/abs' }, { directory: 'a//b' }, { directory: 'a\\b' }, { name: 'x.html' }, { name: 'x' },
    { data: '' }, { data: 'not base64!' }, { path: 'relative.html' }, { path: join(dir, 'site', 'index.txt') },
  ]) {
    await assert.rejects(async () => await storeAsset(request(body)), (error: unknown) => code(error) === 'invalid', JSON.stringify(body))
  }
})

test('skills: each bundled file has a name matching its file, a description and a body', () => {
  const skills = ['html-prototype', 'html-slides', 'html-report'].map(name => ({ name, skill: parseSkill(readFileSync(new URL(`../src/skills/${name}.md`, import.meta.url), 'utf8')) }))
  for (const { name, skill } of skills) {
    assert.equal(skill.name, name)
    assert.match(skill.name, /^[a-z][a-z0-9-]*$/u)
    assert.ok(skill.description.length > 40)
    assert.ok(skill.content.startsWith('# '))
    assert.match(skill.content, /## HTML Element <n>/u)
  }
  assert.throws(() => parseSkill('# no frontmatter'))
  assert.throws(() => parseSkill('---\nname: x\n---\nbody'))
})
