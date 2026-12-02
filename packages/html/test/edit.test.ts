import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyEdit, HtmlEditError, parseEditRequest, spliceEdit } from '../src/edit.ts'
import { parseSkill } from '../src/skill-format.ts'

const dir = mkdtempSync(join(tmpdir(), 'dsh-html-'))
after(() => { rmSync(dir, { recursive: true, force: true }) })

function code(error: unknown): string | undefined {
  return error instanceof HtmlEditError ? error.code : undefined
}

test('parseEditRequest: accepts a character-data replacement in an HTML file', () => {
  const path = join(dir, 'a.html')
  assert.deepEqual(parseEditRequest({ path, start: 3, end: 5, expected: 'ab', replacement: 'xyz' }), { path, start: 3, end: 5, expected: 'ab', replacement: 'xyz' })
})

test('parseEditRequest: refuses other files, ranges and markup', () => {
  const html = join(dir, 'a.html')
  const cases: Array<Record<string, unknown> | null> = [
    null,
    { path: 'relative.html', start: 0, end: 0, expected: '', replacement: '' },
    { path: join(dir, 'a.js'), start: 0, end: 0, expected: '', replacement: '' },
    { path: html, start: 2, end: 1, expected: '', replacement: '' },
    { path: html, start: 0, end: 2, expected: 'a', replacement: '' },
    { path: html, start: 0.5, end: 1, expected: 'a', replacement: '' },
    { path: html, start: 0, end: 1, expected: 'a', replacement: '<script>' },
    { path: html, start: 0, end: 1, expected: '<', replacement: 'a' },
    { path: html, start: 0, end: 0, expected: '', replacement: 'x'.repeat(64 * 1024 + 1) },
  ]
  for (const body of cases) {
    assert.throws(() => parseEditRequest(body), (error: unknown) => code(error) === 'invalid', JSON.stringify(body)?.slice(0, 80))
  }
})

test('spliceEdit: replaces the range only when it holds the expected text', () => {
  assert.equal(spliceEdit('<p>Hello</p>', { start: 3, end: 8, expected: 'Hello', replacement: 'Bye' }), '<p>Bye</p>')
  assert.throws(() => spliceEdit('<p>Hullo</p>', { start: 3, end: 8, expected: 'Hello', replacement: 'Bye' }), (error: unknown) => code(error) === 'conflict')
  assert.throws(() => spliceEdit('<p>', { start: 3, end: 8, expected: 'Hello', replacement: 'Bye' }), (error: unknown) => code(error) === 'conflict')
})

test('applyEdit: preserves BOM, line endings, mode and other bytes; leaves no temporary file', () => {
  const path = join(dir, 'page.html')
  const original = '﻿<h1>Title</h1>\r\n<p>Body</p>\r\n'
  writeFileSync(path, original)
  chmodSync(path, 0o640)
  const text = original.slice(1)
  const start = text.indexOf('Title')
  return applyEdit({ path, start, end: start + 5, expected: 'Title', replacement: 'Heading' }).then(() => {
    const bytes = readFileSync(path)
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf])
    assert.equal(bytes.toString('utf8'), '﻿<h1>Heading</h1>\r\n<p>Body</p>\r\n')
    if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o640)
    assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.tmp')), [])
  })
})

test('applyEdit: a changed file is a conflict and stays untouched', async () => {
  const path = join(dir, 'conflict.html')
  writeFileSync(path, '<p>Now different</p>')
  await assert.rejects(applyEdit({ path, start: 3, end: 8, expected: 'Hello', replacement: 'Bye' }), (error: unknown) => code(error) === 'conflict')
  assert.equal(readFileSync(path, 'utf8'), '<p>Now different</p>')
})

test('applyEdit: missing and non-UTF-8 files are unreadable', async () => {
  await assert.rejects(applyEdit({ path: join(dir, 'missing.html'), start: 0, end: 0, expected: '', replacement: 'x' }), (error: unknown) => code(error) === 'unreadable')
  const path = join(dir, 'latin1.html')
  writeFileSync(path, Buffer.from([0x3c, 0x70, 0x3e, 0xe9, 0x3c]))
  await assert.rejects(applyEdit({ path, start: 0, end: 0, expected: '', replacement: 'x' }), (error: unknown) => code(error) === 'unreadable')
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
