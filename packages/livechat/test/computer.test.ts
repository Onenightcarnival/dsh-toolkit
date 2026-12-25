import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import { WebSocketServer } from 'ws'
import { commandsOf, HelperDriver, separateEnter, type ComputerDriver, type Control, type HelperCommand } from '../src/computer-driver.ts'
import { ResponsesModel, responsesURL, type InputItem, type OutputItem } from '../src/computer-model.ts'
import { ComputerRun, graveControl, gravePress } from '../src/computer.ts'
import type { ComputerEvent } from '../src/protocol.ts'

const SEND: Control = { role: 'AXButton', name: '发送' }

test('actions of the model become helper commands', () => {
  assert.deepEqual(commandsOf({ type: 'click', x: 5, y: 6, button: 'right', keys: ['CMD'] }), [{ op: 'click', x: 5, y: 6, flags: 0x100000, count: 1, button: 'right' }])
  assert.deepEqual(commandsOf({ type: 'keypress', keys: ['CMD', 'SHIFT', 'T'] }), [{ op: 'key', code: 17, flags: 0x120000 }])
  assert.deepEqual(commandsOf({ type: 'keypress', keys: ['Page_Down'] }), [{ op: 'key', code: 121, flags: 0 }])
  assert.deepEqual(commandsOf({ type: 'keypress', keys: [' '] }), [{ op: 'key', code: 49, flags: 0 }])
  assert.deepEqual(commandsOf({ type: 'scroll', x: 1, y: 2, scroll_x: 0, scroll_y: 300 }), [{ op: 'scroll', x: 1, y: 2, flags: 0, dx: 0, dy: 300 }])
  assert.deepEqual(commandsOf({ type: 'wait' }), [])
  assert.throws(() => commandsOf({ type: 'keypress', keys: ['HYPERDRIVE'] }), /unknown key/)
  assert.throws(() => commandsOf({ type: 'levitate' }), /unknown action/)
  assert.deepEqual(separateEnter([{ type: 'type', text: '第一行\n第二行\n' }, { type: 'wait' }]), [{ type: 'type', text: '第一行\n第二行' }, { type: 'keypress', keys: ['ENTER'] }, { type: 'wait' }])
})

test('controls that send, delete or pay are told from content and fields', () => {
  assert.equal(graveControl([{ role: 'AXStaticText', name: 'Delete' }, { role: 'AXButton', name: '' }]), 'Delete')
  assert.equal(graveControl([SEND]), '发送')
  for (const harmless of [{ role: 'AXButton', name: '存草稿' }, { role: 'AXTextField', name: 'Send to' }, { role: 'AXLink', name: 'Why we delete old accounts and what it means for you' }, { role: 'AXButton', name: 'Postpone' }]) {
    assert.equal(graveControl([harmless]), undefined)
  }
  // Enter and Space press the control with the focus.
  assert.equal(gravePress(['enter'], [SEND]), '发送')
  assert.equal(gravePress(['space'], [SEND]), '发送')
  assert.equal(gravePress(['enter'], [{ role: 'AXTextArea', name: '' }]), 'ENTER')
  assert.equal(gravePress(['cmd', 'enter'], []), 'CMD+ENTER')
  assert.equal(gravePress(['cmd', 'backspace'], []), 'CMD+BACKSPACE')
  assert.equal(gravePress(['enter'], [{ role: 'AXTextField', name: '' }]), undefined)
  assert.equal(gravePress(['space'], [{ role: 'AXTextArea', name: '' }]), undefined)
  assert.equal(gravePress(['backspace'], [{ role: 'AXTextArea', name: '' }]), undefined)
})

const call = (id: string, ...actions: unknown[]): OutputItem => ({ type: 'computer_call', call_id: id, actions })
const message = (text: string): OutputItem => ({ type: 'message', content: [{ type: 'output_text', text }] })

function harness(turns: OutputItem[][], options: { focused?: Control[]; allowed?: boolean; idle?: number[] } = {}) {
  const inputs: Array<readonly InputItem[]> = []
  const done: HelperCommand[] = []
  const events: ComputerEvent[] = []
  const heard: { onAsk?: () => void } = {}
  let closed = 0
  let waited = 0
  const driver: ComputerDriver = {
    check: async () => ({ screen: options.allowed !== false, input: true }),
    screenshot: async () => 'AAAA', idle: async () => options.idle?.shift() ?? 60, inspect: async () => options.focused ?? [],
    run: async (commands) => { done.push(...commands) }, close: () => { closed += 1 },
  }
  const run = new ComputerRun({
    driver,
    model: { next: async (input) => { inputs.push(input); return turns.shift() ?? assert.fail('no further turn') }, close: () => { closed += 1 } },
    report: (event) => {
      events.push(event)
      if (event.type === 'ask') heard.onAsk?.()
    },
    now: () => 0,
    delay: async (ms) => { waited += ms },
  })
  return { run, inputs, done, events, heard, closed: () => closed, waited: () => waited }
}

test('a run carries out every action of a turn, answers with a picture and ends with the last message', async () => {
  const h = harness([[call('c1', { type: 'click', x: 1, y: 2 }, { type: 'type', text: '水杯' })], [message('好了。')]])
  await h.run.start('搜水杯')
  assert.deepEqual(h.done.map(command => command.op), ['click', 'type'])
  // The first picture answers a call the model did not have to make.
  assert.deepEqual(h.inputs[0]?.map(item => item.type ?? item.role), ['user', 'computer_call', 'computer_call_output'])
  assert.deepEqual(h.inputs[1], [{ type: 'computer_call_output', call_id: 'c1', output: { type: 'computer_screenshot', image_url: 'data:image/jpeg;base64,AAAA', detail: 'original' } }])
  assert.deepEqual(h.events.at(-1), { type: 'done', text: '好了。' })
  assert.equal(h.closed(), 2)
})

test('a control that sends is pressed only after a yes, by click and by key', async () => {
  for (const action of [{ type: 'click', x: 1, y: 2 }, { type: 'keypress', keys: ['ENTER'] }]) {
    for (const approval of ['yes', 'no'] as const) {
      const h = harness([[call('c1', action, { type: 'type', text: 'after' })], [message('好。')]], { focused: [SEND] })
      h.heard.onAsk = () => { queueMicrotask(() => { h.run.say({ text: '随你', approval }) }) }
      await h.run.start('发邮件')
      assert.equal(h.events.filter(event => event.type === 'ask').length, 1)
      assert.equal(h.done.length, approval === 'yes' ? 2 : 0)
      assert.equal(JSON.stringify(h.inputs[1]).includes('did not approve'), approval === 'no')
    }
  }
  // An answer that names no approval is none.
  const vague = harness([[call('c1', { type: 'click', x: 1, y: 2 })], [message('好。')]], { focused: [SEND] })
  vague.heard.onAsk = () => { queueMicrotask(() => { vague.run.say({ text: '嗯？' }) }) }
  await vague.run.start('发邮件')
  assert.deepEqual(vague.done, [])
})

test('a question of the model and additions of the user reach the model', async () => {
  const h = harness([[{ type: 'function_call', name: 'ask_user', call_id: 'q1', arguments: '{"question":"哪个账号？"}' }], [message('好。')]])
  h.heard.onAsk = () => { queueMicrotask(() => { h.run.say({ text: '工作账号' }); h.run.say({ text: '快点' }) }) }
  await h.run.start('登录')
  assert.deepEqual(h.events.find(event => event.type === 'ask'), { type: 'ask', text: '哪个账号？' })
  assert.match(JSON.stringify(h.inputs[1]), /工作账号/)
})

test('a run waits for the user to leave the mouse alone, and stops before the next action', async () => {
  const waits = harness([[call('c1', { type: 'move', x: 1, y: 1 })], [message('好。')]], { idle: [0.1, 0.4, 5] })
  await waits.run.start('动一下')
  assert.ok(waits.waited() >= 500)
  const stops = harness([[call('c1', { type: 'click', x: 1, y: 2 })]], { focused: [SEND] })
  stops.heard.onAsk = () => { queueMicrotask(() => { stops.run.stop() }) }
  await stops.run.start('发邮件')
  assert.deepEqual([stops.done, stops.events.at(-1)], [[], { type: 'stopped', text: '' }])
})

test('a missing permission ends the run before the model is asked', async () => {
  const h = harness([], { allowed: false })
  await h.run.start('打开备忘录')
  assert.equal(h.events.at(-1)?.type, 'failed')
  assert.match(h.events.at(-1)?.text ?? '', /Screen Recording/)
})

test('the helper answers in order, reports Esc and refuses with a reason', { timeout: 5000 }, async () => {
  const script = `require('readline').createInterface({input:process.stdin}).on('line',l=>{const c=JSON.parse(l);
    if(c.op==='idle')console.log('{"event":"escape"}');
    console.log(JSON.stringify(c.op==='idle'?{ok:true,seconds:3}:c.op==='check'?{ok:true,screen:1,input:0}:{ok:false,error:'no '+c.op}))})`
  let escapes = 0
  const driver = new HelperDriver(() => { escapes += 1 }, () => spawn(process.execPath, ['-e', script]))
  const [allowed, idle] = await Promise.all([driver.check(), driver.idle()])
  assert.deepEqual([allowed, idle, escapes], [{ screen: true, input: false }, 3, 1])
  await assert.rejects(driver.screenshot(), /no screenshot/)
  const pending = driver.idle()
  driver.close()
  await assert.rejects(pending, /ended/)
})

test('turns follow each other on one connection, are not stored, and errors carry no key', { timeout: 5000 }, async (t) => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  t.after(() => { server.close() })
  await once(server, 'listening')
  const sent: Array<Record<string, unknown>> = []
  server.on('connection', (socket, request) => {
    assert.equal(request.headers.authorization, 'Bearer sk-test')
    socket.on('message', (data: Buffer) => {
      sent.push(JSON.parse(data.toString()) as Record<string, unknown>)
      socket.send(JSON.stringify(sent.length < 3
        ? { type: 'response.completed', response: { id: `r${String(sent.length)}`, output: [message('ok')] } }
        : { type: 'error', error: { code: 'invalid', message: 'bad key sk-test' } }))
    })
  })
  assert.equal(responsesURL('https://api.openai.com'), 'wss://api.openai.com/v1/responses')
  const model = new ResponsesModel(`ws://127.0.0.1:${String((server.address() as { port: number }).port)}`, 'sk-test', { model: 'm' })
  await model.next([{ role: 'user', content: 'a' }])
  await model.next([{ role: 'user', content: 'b' }])
  assert.deepEqual(sent.map(({ store, previous_response_id: previous }) => [store, previous]), [[false, undefined], [false, 'r1']])
  await assert.rejects(model.next([]), { message: 'OpenAI · invalid · bad key [redacted]' })
  model.close()
})
