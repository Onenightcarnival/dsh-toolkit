/** dsh-html surface copy: zh is the key source, en mirrors every key. */

export const zh = {
  'title': 'HTML 编辑',
  'frame': 'HTML 预览',
  'loading': '正在渲染…',
  'failed': '无法预览这份 HTML 文档',
  'large': '文件过大，无法预览',
  'pick': '选取元素',
  'pick.hint': '点击元素引用到输入框 · Esc 退出',
  'edit': '编辑文字',
  'edit.hint': '点击绿框内的文字直接修改 · Enter 保存 · Esc 取消',
  'edit.none': '没有可直接修改的文字',
  'scripts': '运行页面脚本',
  'scripts.on': '页面脚本：运行',
  'scripts.off': '页面脚本：停止',
  'quoted': '已引用 {label}',
  'quote.failed': '无法写入输入框',
  'saved': '已保存',
  'save.failed': '保存失败：{error}',
  'save.conflict': '文件已变化，已重新载入',
  'save.stale': '这段文字已被页面脚本改动，无法写回源码',
  'save.noPath': '无法确定文件位置',
} satisfies Record<string, string>

export type HtmlKey = keyof typeof zh

export const en = {
  'title': 'HTML editor',
  'frame': 'HTML preview',
  'loading': 'Rendering…',
  'failed': 'This HTML document could not be previewed',
  'large': 'This file is too large to preview',
  'pick': 'Pick element',
  'pick.hint': 'Click an element to quote it in the chat input · Esc to exit',
  'edit': 'Edit text',
  'edit.hint': 'Click text in a green frame to change it · Enter saves · Esc cancels',
  'edit.none': 'No text can be edited in place',
  'scripts': 'Run page scripts',
  'scripts.on': 'Page scripts: running',
  'scripts.off': 'Page scripts: stopped',
  'quoted': 'Quoted {label}',
  'quote.failed': 'Could not add to the chat input',
  'saved': 'Saved',
  'save.failed': 'Not saved: {error}',
  'save.conflict': 'The file changed and was reloaded',
  'save.stale': 'A page script changed this text; it cannot be written back to the source',
  'save.noPath': 'The file location is unknown',
} satisfies Record<HtmlKey, string>

/** Locale namespace. */
export const NS = 'dshHtml'

/** Bound translate function. */
export type Translate = (key: HtmlKey, values?: Record<string, string | number>) => string
