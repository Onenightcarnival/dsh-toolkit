import test from 'node:test'
import assert from 'node:assert/strict'
import { plainText, withoutWordSpaces } from '../src/text.ts'

test('Markdown marks are dropped and the words stay', () => {
  assert.equal(plainText('### 《水浒传》读后感\n\n读完**《水浒传》**，最难忘的是*结局*。'), '《水浒传》读后感\n\n读完《水浒传》，最难忘的是结局。')
  assert.equal(plainText('已创建 [hello.txt](<hello.txt>)，见 [文档](https://example.test/a) 和 ![图](a.png)。'), '已创建 hello.txt，见 文档 和 图。')
  assert.equal(plainText('`sleep 25` 已运行完毕，~~旧结论~~作废。'), 'sleep 25 已运行完毕，旧结论作废。')
  assert.equal(plainText('> 引用的话\n\n---\n\n正文'), '引用的话\n\n正文')
})

test('lists keep a bullet, tables lose their borders, fences lose their marks', () => {
  assert.equal(plainText('- note.txt\n* hello.txt\n1. 第一步\n- [x] 已完成'), '· note.txt\n· hello.txt\n1. 第一步\n· 已完成')
  assert.equal(plainText('| 数据源 | 类型 |\n|---|:---:|\n| main | MySQL |'), '数据源  类型\nmain  MySQL')
  assert.equal(plainText('运行：\n```sh\npnpm test\n```\n通过'), '运行：\npnpm test\n通过')
})

test('text that only looks like Markdown is left alone', () => {
  assert.equal(plainText('变量 snake_case_name 与 a * b * c 不变，2 * 3 = 6'), '变量 snake_case_name 与 a * b * c 不变，2 * 3 = 6')
  assert.equal(plainText('第一行\n\n\n\n第二行  '), '第一行\n\n第二行')
  assert.equal(plainText(''), '')
})

test('spaces between Chinese words go, those next to other scripts stay', () => {
  assert.equal(withoutWordSpaces('帮我 把 登录页的'), '帮我把登录页的')
  assert.equal(withoutWordSpaces(' 报错', '登录页的'), '报错')
  assert.equal(withoutWordSpaces(' 报错', 'login'), ' 报错')
  assert.equal(withoutWordSpaces('报 的 是 TypeError, 提示 不能 读取'), '报的是 TypeError, 提示不能读取')
  assert.equal(withoutWordSpaces(' my point', 'First'), ' my point')
})
