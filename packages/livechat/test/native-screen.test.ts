import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import { WebSocketServer } from 'ws'
import { WindowsScreen } from '../src/client/windows-screen.ts'
import { FrameReader, nativeScreen } from '../src/native-screen.ts'
import { LIVE_SCREEN_SOCKET_API } from '../src/protocol.ts'

const jpeg = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9])
const packet = Buffer.concat([Buffer.from([jpeg.length, 0, 0, 0]), jpeg])

test('native capture decodes arbitrary pipe splits and adjacent JPEGs', () => {
  const data = Buffer.concat([packet, packet])
  for (let split = 0; split <= data.length; split++) {
    const frames: Buffer[] = []
    const reader = new FrameReader()
    reader.push(data.subarray(0, split), frame => frames.push(frame))
    reader.push(data.subarray(split), frame => frames.push(frame))
    assert.deepEqual(frames, [jpeg, jpeg])
  }
  for (const invalid of [Buffer.alloc(4), Buffer.alloc(4, 255), Buffer.from([4, 0, 0, 0, 1, 2, 3, 4])]) {
    assert.throws(() => new FrameReader().push(invalid, () => assert.fail()), /Invalid/)
  }
})

async function localPicker() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = 'ws://127.0.0.1:' + String(address.port) + LIVE_SCREEN_SOCKET_API
  const capture = new WindowsScreen(() => new WebSocket(url))
  const close = (): void => {
    capture.stop()
    for (const client of server.clients) client.terminate()
    server.close()
  }
  return { server, capture, close }
}

test('native frames reach the desktop socket and stop releases the helper', { timeout: 8000 }, async (t) => {
  const { server, capture, close } = await localPicker()
  t.after(close)
  const helper = spawn(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("data", b => process.stdout.write(b))'], { windowsHide: true })
  t.after(() => { if (helper.exitCode === null) helper.kill() })
  const exited = once(helper, 'close')
  server.once('connection', (socket, req) => {
    assert.equal(req.url, LIVE_SCREEN_SOCKET_API)
    nativeScreen(socket, () => helper)
    helper.stdin.write(packet)
  })
  const frames: string[] = []
  await capture.start(image => frames.push(image), () => assert.fail())
  assert.deepEqual(frames, [jpeg.toString('base64')])
  capture.stop()
  await exited
  assert.equal(server.clients.size, 0)
})

test('cancelling a pending picker drops late frames and closes its socket', { timeout: 5000 }, async (t) => {
  const { server, capture, close } = await localPicker()
  t.after(close)
  const connected = once(server, 'connection')
  const opening = capture.start(() => assert.fail(), () => assert.fail())
  await connected
  const [socket] = server.clients
  assert.ok(socket)
  const done = once(socket, 'close')
  socket.send(jpeg)
  capture.stop()
  await opening
  await done
})

test('native picker cancellation, denial and capture failure stay distinct', { timeout: 8000 }, async (t) => {
  for (const [code, reason] of [[1, undefined], [2, 'denied'], [3, 'unavailable'], [4, 'failed']] as const) {
    const { server, capture, close } = await localPicker()
    t.after(close)
    server.once('connection', (socket) => {
      nativeScreen(socket, () => spawn(process.execPath, ['-e', 'process.exit(' + String(code) + ')'], { windowsHide: true }))
    })
    const outcomes: Array<string | undefined> = []
    await capture.start(() => assert.fail(), (failure) => { outcomes.push(failure); capture.stop() })
    assert.deepEqual(outcomes, [reason])
  }
})
