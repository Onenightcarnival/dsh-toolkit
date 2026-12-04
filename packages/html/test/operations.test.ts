import test from 'node:test'
import assert from 'node:assert/strict'
import { annotate } from '../src/client/source-map.ts'
import {
  attributeOperation, attributeValue, blockOperation, duplicateOperation, mergeStyle, moveOperation, removeOperation, splice, styleValue,
} from '../src/client/operations.ts'
import { hexColor, isTweakValue, tweakVariables } from '../src/client/css-vars.ts'
import { crc32, zip } from '../src/client/zip.ts'
import { planEdit } from '../src/edit.ts'
import type { HtmlEditOperation } from '../src/protocol.ts'

/** Apply an operation the way the host does. */
function run(source: string, operation: HtmlEditOperation | undefined): string {
  assert.ok(operation !== undefined && operation.kind !== 'undo' && operation.kind !== 'redo')
  return splice(source, planEdit(source, operation))
}

function indexOf(source: string, tag: string, nth = 0): number {
  const index = annotate(source).nodes.flatMap((node, at) => node.tag === tag ? [at] : [])[nth]
  assert.ok(index !== undefined, `${tag}[${nth}]`)
  return index
}

test('blockOperation: each changed run is replaced on its own; references outside the change stay', () => {
  const source = '<p>Fish &amp; <b>chips</b>, hot</p>'
  const { nodes } = annotate(source)
  const p = nodes[indexOf(source, 'p')]
  assert.ok(p?.block)
  const shape = p.block.shape
  const before = { shape, runs: ['Fish & ', 'chips', ', hot'] }
  const operation = blockOperation(source, p.block, before, { shape, runs: ['Fish & ', 'peas', ', warm'] })
  assert.equal(run(source, operation as HtmlEditOperation), '<p>Fish &amp; <b>peas</b>, warm</p>')
  assert.equal(blockOperation(source, p.block, before, before), 'unchanged')
  assert.equal(blockOperation(source, p.block, { shape, runs: ['Other', 'chips', ', hot'] }, before), 'stale')
  assert.equal(blockOperation(source, p.block, before, { shape: [], runs: ['Fish & chips, hot'] }), 'restructured')
  assert.equal(blockOperation(source, p.block, before, { shape: [...shape, '?', '?'], runs: [...before.runs, '', ''] }), 'restructured')
})

test('blockOperation: text typed into an empty run is inserted at its position', () => {
  const source = '<p>a<b>b</b></p>'
  const p = annotate(source).nodes[indexOf(source, 'p')]
  assert.ok(p?.block)
  const operation = blockOperation(source, p.block, { shape: p.block.shape, runs: ['a', 'b', ''] }, { shape: p.block.shape, runs: ['a', 'b', ' <c>'] })
  assert.equal(run(source, operation as HtmlEditOperation), '<p>a<b>b</b> &lt;c&gt;</p>')
})

test('attributeOperation: replaces, inserts and removes one attribute', () => {
  const source = '<p class="a" style="color: red">t</p><img src="a.png"/><br >'
  const { nodes } = annotate(source)
  const p = nodes[indexOf(source, 'p')]
  const img = nodes[indexOf(source, 'img')]
  const br = nodes[indexOf(source, 'br')]
  assert.ok(p && img && br)
  assert.equal(run(source, attributeOperation(source, p, 'style', 'color: blue; margin: 0')), '<p class="a" style="color: blue; margin: 0">t</p><img src="a.png"/><br >')
  assert.equal(run(source, attributeOperation(source, p, 'style', null)), '<p class="a">t</p><img src="a.png"/><br >')
  assert.equal(run(source, attributeOperation(source, img, 'alt', 'A "quoted" <b> & c')), '<p class="a" style="color: red">t</p><img src="a.png" alt="A &quot;quoted&quot; &lt;b&gt; &amp; c"/><br >')
  assert.equal(run(source, attributeOperation(source, br, 'style', 'x: y')), '<p class="a" style="color: red">t</p><img src="a.png"/><br style="x: y" >')
  assert.equal(attributeOperation(source, img, 'style', null), undefined)
  assert.equal(attributeValue(source, p, 'style'), 'color: red')
  assert.equal(attributeValue(source, img, 'alt'), undefined)
  assert.equal(attributeValue('<img alt=a&amp;b>', annotate('<img alt=a&amp;b>').nodes[0] as never, 'alt'), 'a&b')
})

test('mergeStyle: keeps untouched declarations and their order', () => {
  assert.equal(mergeStyle('color: red; background: url("a;b.png")', { color: '#000', margin: '4px' }), 'color: #000; background: url("a;b.png"); margin: 4px')
  assert.equal(mergeStyle('color: red; margin: 0', { color: null }), 'margin: 0')
  assert.equal(mergeStyle('COLOR: red', { color: '' }), '')
  assert.equal(mergeStyle('', { 'font-size': '18px' }), 'font-size: 18px')
  assert.equal(styleValue('color: red; color: blue', 'color'), 'blue')
  assert.equal(styleValue('color: red', 'margin'), undefined)
})

test('removeOperation: an element alone on its line takes the line with it', () => {
  const source = '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul><p>x<b>y</b>z</p>'
  const { nodes } = annotate(source)
  assert.equal(run(source, removeOperation(source, nodes[indexOf(source, 'li', 1)] as never)), '<ul>\n  <li>a</li>\n</ul><p>x<b>y</b>z</p>')
  assert.equal(run(source, removeOperation(source, nodes[indexOf(source, 'b')] as never)), '<ul>\n  <li>a</li>\n  <li>b</li>\n</ul><p>xz</p>')
})

test('duplicateOperation: the copy follows on its own line with the same indentation', () => {
  const source = '<ul>\r\n  <li>a</li>\r\n</ul><i>x</i>'
  const { nodes } = annotate(source)
  const li = duplicateOperation(source, nodes[indexOf(source, 'li')] as never)
  const next = run(source, li.operation)
  assert.equal(next, '<ul>\r\n  <li>a</li>\r\n  <li>a</li>\r\n</ul><i>x</i>')
  assert.equal(annotate(next).nodes.find(node => node.start === li.target)?.tag, 'li')
  assert.equal(annotate(next).nodes.filter(node => node.tag === 'li')[1]?.start, li.target)
  assert.equal(run(source, duplicateOperation(source, nodes[indexOf(source, 'i')] as never).operation), '<ul>\r\n  <li>a</li>\r\n</ul><i>x</i><i>x</i>')
})

test('moveOperation: exchanges an element with its neighbor and keeps the text between them', () => {
  const source = '<ol>\n  <li>a</li>\n  <li>b</li>\n  <li>c\n</ol>'
  const { nodes } = annotate(source)
  const up = moveOperation(source, nodes, indexOf(source, 'li', 1), -1)
  assert.ok(up)
  const moved = run(source, up.operation)
  assert.equal(moved, '<ol>\n  <li>b</li>\n  <li>a</li>\n  <li>c\n</ol>')
  assert.equal(moved.slice(up.target, up.target + 10), '<li>b</li>')
  const down = moveOperation(source, nodes, indexOf(source, 'li'), 1)
  assert.ok(down)
  assert.equal(run(source, down.operation), moved)
  assert.equal(moved.slice(down.target, down.target + 10), '<li>a</li>')
  assert.equal(moveOperation(source, nodes, indexOf(source, 'li'), -1), undefined, 'no previous sibling')
  assert.equal(moveOperation(source, nodes, indexOf(source, 'li', 1), 1), undefined, 'the next sibling has no end tag')
})

test('tweakVariables: custom properties of top-level :root and html rules with exact value ranges', () => {
  const source = `<style>
/* :root { --ignored: 1 } */
:root { --brand: #2563eb; --radius: 8px; --gap:1.5rem ; --scale: 1.25; --font: "Inter; x", sans-serif }
@media (min-width: 600px) { :root { --radius: 12px } }
html, .x { --shadow: 0 1px 2px rgb(0 0 0 / 20%); --brand: rgb(10, 20, 30) }
.card { --radius: 99px }
</style><style>:root{--last:3}</style>`
  const variables = tweakVariables(source, annotate(source).nodes)
  assert.deepEqual(variables.map(variable => [variable.name, variable.value, variable.kind]), [
    ['--radius', '8px', 'length'],
    ['--gap', '1.5rem', 'length'],
    ['--scale', '1.25', 'number'],
    ['--font', '"Inter; x", sans-serif', 'text'],
    ['--shadow', '0 1px 2px rgb(0 0 0 / 20%)', 'text'],
    ['--brand', 'rgb(10, 20, 30)', 'color'],
    ['--last', '3', 'number'],
  ])
  for (const variable of variables) assert.equal(source.slice(variable.start, variable.end), variable.value)
  const gap = variables.find(variable => variable.name === '--gap')
  assert.deepEqual([gap?.amount, gap?.unit], [1.5, 'rem'])
  const next = run(source, { kind: 'text', changes: [{ start: gap?.start as number, end: gap?.end as number, expected: '1.5rem', replacement: '2rem' }] })
  assert.match(next, /--gap:2rem ;/u)
})

test('hexColor and isTweakValue', () => {
  assert.equal(hexColor('#ABC'), '#aabbcc')
  assert.equal(hexColor('#12345678'), '#123456')
  assert.equal(hexColor('rgb(37, 99, 235)'), '#2563eb')
  assert.equal(hexColor('rgba(0 0 0 / 50%)'), '#000000')
  assert.equal(hexColor('rgba(0, 0, 0, 0)'), undefined)
  assert.equal(hexColor('transparent'), undefined)
  assert.equal(hexColor('hsl(0 0% 0%)'), undefined)
  assert.equal(hexColor('rgb(300, 0, 0)'), undefined)
  assert.ok(isTweakValue('1px solid red'))
  for (const value of ['', '  ', 'a; b', 'a } b', '</style>', 'a\nb', 'a /* b']) assert.equal(isTweakValue(value), false, value)
})

test('zip: stored entries with checksums and a central directory', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926)
  const archive = zip([
    { path: 'index.html', data: new TextEncoder().encode('<p>hi</p>') },
    { path: '图/a.css', data: new TextEncoder().encode('p{}') },
    { path: 'index.html', data: new Uint8Array([1]) },
  ], new Date(2026, 0, 2, 3, 4, 6))
  const view = new DataView(archive.buffer)
  assert.equal(view.getUint32(0, true), 0x04034b50)
  const end = archive.length - 22
  assert.equal(view.getUint32(end, true), 0x06054b50)
  assert.equal(view.getUint16(end + 10, true), 2, 'duplicate path dropped')
  const directory = view.getUint32(end + 16, true)
  assert.equal(view.getUint32(directory, true), 0x02014b50)
  assert.equal(view.getUint32(directory + 16, true), crc32(new TextEncoder().encode('<p>hi</p>')))
  assert.equal(new TextDecoder().decode(archive.subarray(30, 40)), 'index.html')
  assert.equal(new TextDecoder().decode(archive.subarray(40, 49)), '<p>hi</p>')
})
