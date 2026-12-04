import test from 'node:test'
import assert from 'node:assert/strict'
import { annotate, nodeSource, NODE_ATTRIBUTE } from '../src/client/source-map.ts'
import { escapeText, textReplacement } from '../src/client/text-edit.ts'
import { formatQuote, nextQuoteIndex, quoteSummary } from '../src/client/quote.ts'
import { absoluteOf, quotePathOf } from '../src/client/viewer-path.ts'

const PAGE = `<!doctype html>
<html lang="en">
<head><title>Demo</title><style>p { color: red }</style></head>
<body>
  <main class="hero">
    <h1 id="headline">Fish &amp; chips</h1>
    <p>Hello <b>world</b></p>
    <button class="primary">Start&nbsp;now</button>
    <ul><li>One<li>Two</ul>
  </main>
</body>
</html>
`

function nodeOf(source: string, tag: string, nth = 0) {
  const { nodes } = annotate(source)
  const matches = nodes.filter(node => node.tag === tag)
  const node = matches[nth]
  assert.ok(node, `${tag}[${nth}]`)
  return node
}

function soleText(source: string, tag: string, nth = 0) {
  const block = nodeOf(source, tag, nth).block
  return block !== undefined && block.shape.length === 0 ? block.runs[0] : undefined
}

test('annotate: every source element gets an index and its exact source range', () => {
  const { html, nodes } = annotate(PAGE)
  const h1 = nodes.find(node => node.tag === 'h1')
  assert.ok(h1)
  assert.equal(PAGE.slice(h1.start, h1.end), '<h1 id="headline">Fish &amp; chips</h1>')
  assert.equal(PAGE.slice(h1.start, h1.startTagEnd), '<h1 id="headline">')
  assert.equal(h1.startLine, 6)
  assert.equal(h1.endLine, 6)
  const index = nodes.indexOf(h1)
  assert.match(html, new RegExp(`<h1 id="headline" ${NODE_ATTRIBUTE}="${index}">`))
  assert.match(html, /^<!DOCTYPE html>/u)
})

test('annotate: text blocks are the outermost elements with direct text and closed phrasing descendants', () => {
  assert.deepEqual(soleText(PAGE, 'h1'), { start: PAGE.indexOf('Fish'), end: PAGE.indexOf('</h1>'), value: 'Fish & chips' })
  const { nodes } = annotate(PAGE)
  const p = nodes.findIndex(node => node.tag === 'p')
  const b = nodes.findIndex(node => node.tag === 'b')
  const block = nodes[p]?.block
  assert.ok(block, 'mixed content is one block')
  assert.deepEqual(block.shape, [`+${b}`, `-${b}`])
  assert.deepEqual(block.runs.map(run => run.value), ['Hello ', 'world', ''])
  assert.deepEqual(block.runs.map(run => PAGE.slice(run.start, run.end)), ['Hello ', 'world', ''])
  assert.equal(block.runs[2]?.start, PAGE.indexOf('</p>'), 'an empty run sits where its text would start')
  assert.equal(nodes[b]?.block, undefined, 'inside a block')
  assert.equal(nodeOf(PAGE, 'title').block, undefined, 'raw text element')
  assert.equal(nodeOf(PAGE, 'style').block, undefined, 'raw text element')
  assert.equal(nodeOf(PAGE, 'li').block, undefined, 'implied end tag')
  assert.equal(nodeOf(PAGE, 'main').block, undefined, 'no direct text')
  assert.equal(nodeOf('<div>a<p>b</p></div>', 'div').block, undefined, 'block-level child')
  assert.ok(nodeOf('<div>a<p>b</p></div>', 'p').block)
  assert.equal(nodeOf('<p>a<!-- c -->b</p>', 'p').block, undefined, 'comment between text')
  assert.equal(nodeOf('<p>a < b</p>', 'p').block, undefined, 'raw "<" in text')
  assert.ok(nodeOf('<p><span>a</span></p>', 'span').block, 'no direct text on the parent')
})

test('annotate: closed and movable elements, sibling links and editable attributes', () => {
  const source = '<body><ul><li>a<li>b</li></ul><img src="a.png" alt=x style=\'color: red\' /><p id="k">t</p></body>'
  const { nodes } = annotate(source)
  const at = (tag: string, nth = 0): number => nodes.flatMap((node, index) => node.tag === tag ? [index] : [])[nth] as number
  assert.equal(nodes[at('li')]?.closed, false)
  assert.equal(nodes[at('li', 1)]?.closed, true)
  assert.equal(nodes[at('img')]?.closed, true)
  assert.equal(nodes[at('body')]?.movable, false)
  assert.equal(nodes[at('img')]?.movable, true)
  assert.equal(nodes[at('ul')]?.next, at('img'))
  assert.equal(nodes[at('img')]?.previous, at('ul'))
  assert.equal(nodes[at('img')]?.next, at('p'))
  assert.equal(nodes[at('p')]?.next, undefined)
  const img = nodes[at('img')]
  assert.ok(img)
  assert.equal(source.slice(img.attributes.src?.start, img.attributes.src?.end), 'src="a.png"')
  assert.equal(source.slice(img.attributes.alt?.start, img.attributes.alt?.end), 'alt=x')
  assert.equal(source.slice(img.attributes.style?.start, img.attributes.style?.end), 'style=\'color: red\'')
  assert.equal(nodes[at('p')]?.attributes.style, undefined)
  const style = annotate('<style>a{}</style>').nodes[0]
  assert.ok(style)
  assert.equal(style.innerEnd, '<style>a{}'.length)
})

test('annotate: implied elements carry no index; oversized documents stay unannotated', () => {
  const { nodes } = annotate('<p>bare</p>')
  assert.deepEqual(nodes.map(node => node.tag), ['p'])
  const big = 'x'.repeat(8 * 1024 * 1024 + 1)
  assert.deepEqual(annotate(big), { html: big, nodes: [] })
})

test('nodeSource: long elements keep their head and tail', () => {
  const source = `<div>${'a'.repeat(5000)}</div>`
  const node = nodeOf(source, 'div')
  const text = nodeSource(source, node, 100)
  assert.ok(text.startsWith('<div>aaa'))
  assert.ok(text.endsWith('aaa</div>'))
  assert.ok(text.includes('\n…\n'))
  assert.ok(text.length <= 103)
})

test('textReplacement: plain text changes replace the smallest span', () => {
  const source = '<p>Hello world</p>'
  const text = soleText(source, 'p')
  assert.ok(text)
  const change = textReplacement(source, text, 'Hello world', 'Hello brave world')
  assert.deepEqual(change, { start: 9, end: 9, expected: '', replacement: 'brave ' })
  if (typeof change === 'string') return
  assert.equal(source.slice(0, change.start) + change.replacement + source.slice(change.end), '<p>Hello brave world</p>')
})

test('textReplacement: untouched character references keep their spelling', () => {
  const h1 = soleText(PAGE, 'h1')
  assert.ok(h1)
  const change = textReplacement(PAGE, h1, 'Fish & chips', 'Fish & peas')
  assert.ok(typeof change !== 'string')
  const next = PAGE.slice(0, change.start) + change.replacement + PAGE.slice(change.end)
  assert.match(next, /<h1 id="headline">Fish &amp; peas<\/h1>/u)

  const button = soleText(PAGE, 'button')
  assert.ok(button)
  assert.equal(button.value, 'Start now')
  const edited = textReplacement(PAGE, button, 'Start now', 'Start today')
  assert.ok(typeof edited !== 'string')
  assert.match(PAGE.slice(0, edited.start) + edited.replacement + PAGE.slice(edited.end), /Start&nbsp;today/u)
})

test('textReplacement: a change inside a reference replaces the whole reference; markup is escaped', () => {
  const source = '<p>a &amp; b</p>'
  const text = soleText(source, 'p')
  assert.ok(text)
  const change = textReplacement(source, text, 'a & b', 'a + b')
  assert.deepEqual(change, { start: 5, end: 10, expected: '&amp;', replacement: '+' })
  const markup = textReplacement(source, text, 'a & b', 'a <b> b')
  assert.ok(typeof markup !== 'string')
  assert.equal(markup.replacement, '&lt;b&gt;')
  assert.equal(escapeText('<&>'), '&lt;&amp;&gt;')
})

test('textReplacement: unchanged and stale edits produce no replacement', () => {
  const source = '<p>Hello</p>'
  const text = soleText(source, 'p')
  assert.ok(text)
  assert.equal(textReplacement(source, text, 'Hello', 'Hello'), 'unchanged')
  assert.equal(textReplacement(source, text, 'Changed by script', 'x'), 'stale')
})

test('textReplacement: astral characters are never split', () => {
  const source = '<p>a😀b</p>'
  const text = soleText(source, 'p')
  assert.ok(text)
  const change = textReplacement(source, text, 'a😀b', 'a😁b')
  assert.ok(typeof change !== 'string')
  assert.equal(change.expected, '😀')
  assert.equal(change.replacement, '😁')
})

test('formatQuote: file, lines, selector and fenced source', () => {
  const node = nodeOf(PAGE, 'button')
  const quote = { path: 'site/index.html', element: { selector: 'main.hero > button.primary', label: 'button.primary', text: 'Start now' }, node, source: PAGE }
  const text = formatQuote(quote, 2)
  assert.equal(text, [
    '## HTML Element 2',
    'File: site/index.html',
    'Lines: 8',
    'Selector: main.hero > button.primary',
    'Source:',
    '```html',
    '<button class="primary">Start&nbsp;now</button>',
    '```',
  ].join('\n'))
  assert.deepEqual(quoteSummary(quote), {
    label: 'index.html:8 button.primary',
    title: 'site/index.html',
    detail: 'L8 · main.hero > button.primary',
    body: 'Start now',
  })
})

test('formatQuote: runtime elements quote the rendered HTML and the nearest source start tag', () => {
  const node = nodeOf(PAGE, 'main')
  const text = formatQuote({
    path: 'index.html',
    element: { selector: 'main > div.card', label: 'div.card', text: 'Card', rendered: '<div class="card">```x```</div>' },
    node,
    source: PAGE,
  }, 1)
  assert.match(text, /Created at runtime by a script; rendered HTML:\n````html\n<div class="card">```x```<\/div>\n````/u)
  assert.match(text, /Nearest source element, Lines: 5-10\n```html\n<main class="hero">\n```/u)
})

test('nextQuoteIndex: numbers after the highest element quote in the draft', () => {
  assert.equal(nextQuoteIndex(''), 1)
  assert.equal(nextQuoteIndex('> ## HTML Element 1\n> File: a\n\nfix\n> ## HTML Element 3'), 4)
})

test('better-sidebar viewer paths resolve against the working directory', () => {
  assert.equal(absoluteOf('/w/site/index.html', '/w'), '/w/site/index.html')
  assert.equal(absoluteOf('site/index.html', '/w/'), '/w/site/index.html')
  assert.equal(absoluteOf('C:\\w\\a.html', undefined), 'C:\\w\\a.html')
  assert.equal(absoluteOf('a.html', undefined), undefined)
  assert.equal(quotePathOf('/w/site/index.html', '/w'), 'site/index.html')
  assert.equal(quotePathOf('/wx/index.html', '/w'), '/wx/index.html')
  assert.equal(quotePathOf('C:\\w\\site\\a.html', 'C:\\w'), 'site/a.html')
  assert.equal(quotePathOf('/other/a.html', undefined), '/other/a.html')
})
