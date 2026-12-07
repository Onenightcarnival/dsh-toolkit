import test from 'node:test'
import assert from 'node:assert/strict'
import { SentenceChunker, speakable } from '../src/client/sentences.ts'

function stream(text: string, size: number): string[] {
  const chunker = new SentenceChunker()
  const sentences: string[] = []
  for (let offset = 0; offset < text.length; offset += size) sentences.push(...chunker.push(text.slice(offset, offset + size)))
  sentences.push(...chunker.flush())
  return sentences
}

test('speakable removes Markdown markers and links', () => {
  assert.equal(speakable('## 标题\n**加粗** 和 `代码` 以及 [链接](https://a.b/c)'), '标题 加粗 和 代码 以及 链接')
  assert.equal(speakable('- 第一项\n1. 第二项\n> 引用'), '第一项 第二项 引用')
  assert.equal(speakable('见 https://example.com/x?y=1 。'), '见 。')
})

test('sentences close at terminators regardless of chunk size', () => {
  const text = '好的。我先看一下目录！然后运行测试？完成'
  const expected = ['好的。', '我先看一下目录！', '然后运行测试？', '完成']
  for (const size of [1, 3, 7, 100]) assert.deepEqual(stream(text, size), expected)
})

test('a long clause closes at a comma', () => {
  const text = '这是一个非常非常长的句子它一直没有句号而且还在继续往下说很多很多内容，后面还有一段'
  assert.deepEqual(stream(text, 5), ['这是一个非常非常长的句子它一直没有句号而且还在继续往下说很多很多内容，', '后面还有一段'])
})

test('ASCII periods close a sentence only before whitespace', () => {
  assert.deepEqual(stream('Version 3.14 is out. Open main.ts now.', 4), ['Version 3.14 is out.', 'Open main.ts now.'])
})

test('fenced code is skipped, including fences split across chunks', () => {
  const text = '先看代码：\n```ts\nconst a = 1。\n```\n就是这样。'
  for (const size of [1, 2, 5, 100]) assert.deepEqual(stream(text, size), ['先看代码：', '就是这样。'])
})

test('an unterminated fence drops the rest', () => {
  assert.deepEqual(stream('说明。\n```\ncode', 3), ['说明。'])
})

test('fragments without letters or digits are dropped', () => {
  assert.deepEqual(stream('---\n\n**。**\n好。', 2), ['好。'])
})

test('a sentence without separators closes at the hard limit', () => {
  const sentences = stream('字'.repeat(400), 50)
  assert.deepEqual(sentences.map(sentence => sentence.length), [160, 160, 80])
})
