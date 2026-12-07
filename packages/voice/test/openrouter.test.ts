import test from 'node:test'
import assert from 'node:assert/strict'
import { sampleRateOf, SpeechError, synthesize, transcribe, type SpeechSettings } from '../src/openrouter.ts'

const SETTINGS: SpeechSettings = { baseURL: 'https://example.test/api/v1', transcriptionModel: 'stt-model', speechModel: 'tts-model', voice: 'voice-a', language: 'zh' }

interface Call {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

function fakeFetch(respond: (call: Call) => Response): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    const call = { url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> }
    calls.push(call)
    return respond(call)
  }) as unknown as typeof fetch
  return { fetch: fetchImpl, calls }
}

test('transcribe posts base64 WAV and returns trimmed text', async () => {
  const { fetch: fetchImpl, calls } = fakeFetch(() => Response.json({ text: ' 你好 \n' }))
  const text = await transcribe(fetchImpl, 'key-1', SETTINGS, Uint8Array.of(1, 2, 3), new AbortController().signal)
  assert.equal(text, '你好')
  assert.equal(calls[0]?.url, 'https://example.test/api/v1/audio/transcriptions')
  assert.equal(calls[0]?.headers.authorization, 'Bearer key-1')
  assert.deepEqual(calls[0]?.body, { model: 'stt-model', input_audio: { data: 'AQID', format: 'wav' }, language: 'zh' })
})

test('transcribe omits the language hint when unset', async () => {
  const { fetch: fetchImpl, calls } = fakeFetch(() => Response.json({}))
  const { language: _language, ...settings } = SETTINGS
  assert.equal(await transcribe(fetchImpl, 'k', settings, Uint8Array.of(1), new AbortController().signal), '')
  assert.equal('language' in (calls[0]?.body ?? {}), false)
})

test('synthesize requests PCM and reports the declared sample rate', async () => {
  const { fetch: fetchImpl, calls } = fakeFetch(() => new Response(Uint8Array.of(1, 2), { headers: { 'content-type': 'audio/pcm;rate=16000;channels=1' } }))
  const stream = await synthesize(fetchImpl, 'k', SETTINGS, '你好', new AbortController().signal)
  assert.equal(stream.sampleRate, 16000)
  assert.deepEqual(calls[0]?.body, { model: 'tts-model', input: '你好', voice: 'voice-a', response_format: 'pcm' })
  assert.deepEqual(new Uint8Array(await new Response(stream.body).arrayBuffer()), Uint8Array.of(1, 2))
})

test('a provider refusal carries its status and message', async () => {
  const { fetch: fetchImpl } = fakeFetch(() => Response.json({ error: { message: 'Unknown voice "x".' } }, { status: 400 }))
  await assert.rejects(synthesize(fetchImpl, 'k', SETTINGS, 'hi', new AbortController().signal), (error: unknown) => {
    assert.ok(error instanceof SpeechError)
    assert.equal(error.status, 400)
    assert.equal(error.message, 'HTTP 400: Unknown voice "x".')
    return true
  })
})

test('a transport failure has no status and names the host', async () => {
  const fetchImpl = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
  await assert.rejects(transcribe(fetchImpl, 'k', SETTINGS, Uint8Array.of(1), new AbortController().signal), (error: unknown) => {
    assert.ok(error instanceof SpeechError)
    assert.equal(error.status, undefined)
    assert.match(error.message, /could not reach example\.test: fetch failed/)
    return true
  })
})

test('sampleRateOf falls back to 24000', () => {
  assert.equal(sampleRateOf('audio/pcm;rate=24000;channels=1'), 24000)
  assert.equal(sampleRateOf('audio/pcm'), 24000)
  assert.equal(sampleRateOf(null), 24000)
  assert.equal(sampleRateOf('audio/pcm;rate=1'), 24000)
})
