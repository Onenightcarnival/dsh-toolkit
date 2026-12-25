import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createToken, GeminiError, setupMessage, socketURL } from '../src/gemini.ts'
import { DEFAULT_SETTINGS as DEFAULTS, interactionMode, memoryInput, overWebRtc, takesScreen } from '../src/protocol.ts'
import { normalizeSettings, SettingsError, SettingsStore } from '../src/settings.ts'
import { parseEntry, TranscriptError, TranscriptStore } from '../src/transcripts.ts'


test('createToken posts a single-use token request with the key header', async () => {
  let seen: { url: string; headers: Record<string, string>; body: Record<string, unknown> } | undefined
  const fetchImpl = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
    seen = { url, headers: init.headers, body: JSON.parse(init.body) as Record<string, unknown> }
    return Response.json({ name: 'auth_tokens/abc' })
  }) as unknown as typeof fetch
  const now = Date.UTC(2026, 11, 7, 12, 0, 0)
  const created = await createToken(fetchImpl, 'https://example.test', 'key-1', now)
  assert.deepEqual(created, { token: 'auth_tokens/abc', expiresAt: now + 30 * 60 * 1000 })
  assert.equal(seen?.url, 'https://example.test/v1beta/auth_tokens')
  assert.equal(seen?.headers['x-goog-api-key'], 'key-1')
  assert.deepEqual(seen?.body, { uses: 1, expireTime: '2026-12-07T12:30:00.000Z', newSessionExpireTime: '2026-12-07T12:02:00.000Z' })
})

test('createToken maps refusals, missing names and transport failures', async () => {
  const refusal = (async () => Response.json({ error: { message: 'API key not valid.' } }, { status: 400 })) as unknown as typeof fetch
  await assert.rejects(createToken(refusal, 'https://example.test', 'k', 0), (error: unknown) => {
    assert.ok(error instanceof GeminiError)
    assert.equal(error.status, 400)
    assert.equal(error.message, 'HTTP 400: API key not valid.')
    return true
  })
  const nameless = (async () => Response.json({})) as unknown as typeof fetch
  await assert.rejects(createToken(nameless, 'https://example.test', 'k', 0), /carries no name/)
  const offline = (async () => { throw new TypeError('fetch failed') }) as unknown as typeof fetch
  await assert.rejects(createToken(offline, 'https://example.test', 'k', 0), (error: unknown) => {
    assert.ok(error instanceof GeminiError)
    assert.equal(error.status, undefined)
    assert.match(error.message, /could not reach example\.test: fetch failed/)
    return true
  })
})

test('socketURL switches the scheme and carries the token', () => {
  assert.equal(
    socketURL('https://generativelanguage.googleapis.com', 'auth_tokens/a b'),
    'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=auth_tokens%2Fa+b',
  )
  assert.ok(socketURL('http://127.0.0.1:9000', 't').startsWith('ws://127.0.0.1:9000/ws/'))
})

test('setupMessage asks for audio, both transcripts, compression and resumption', () => {
  const { setup } = setupMessage({ ...DEFAULTS, voice: 'Puck', instructions: '说中文。' }, false) as { setup: Record<string, unknown> }
  assert.equal('tools' in setup, false)
  assert.equal(setup.model, 'models/gemini-live-1')
  assert.deepEqual(setup.generationConfig, {
    responseModalities: ['AUDIO'],
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } },
  })
  assert.deepEqual(setup.inputAudioTranscription, {})
  assert.deepEqual(setup.outputAudioTranscription, {})
  assert.deepEqual(setup.contextWindowCompression, { slidingWindow: {} })
  assert.deepEqual(setup.sessionResumption, {})
  const text = (setup.systemInstruction as { parts: Array<{ text: string }> }).parts[0]?.text ?? ''
  assert.ok(text.endsWith('\n\n说中文。'))
  const plain = (setupMessage(DEFAULTS, false).setup as { systemInstruction: { parts: Array<{ text: string }> } }).systemInstruction.parts[0]?.text ?? ''
  assert.ok(!plain.includes('\n\n'))
  assert.match(plain, /You have no tools here/)
})

test('setupMessage declares the task functions when the agent takes tasks', () => {
  const { setup } = setupMessage(DEFAULTS, true) as { setup: { tools: Array<{ functionDeclarations: Array<Record<string, unknown>> }>; systemInstruction: { parts: Array<{ text: string }> } } }
  const functions = setup.tools[0]?.functionDeclarations ?? []
  assert.deepEqual(functions.map(entry => entry.name), ['send_task', 'stop_task', 'task_status'])
  assert.deepEqual(functions[0]?.parameters, {
    type: 'OBJECT',
    properties: {
      instruction: { type: 'STRING', description: 'Complete, self-contained instruction for the agent, in the user\'s language.' },
      mode: {
        type: 'STRING',
        enum: ['add', 'next', 'replace'],
        description: 'How it meets running work. add (default): becomes part of it. next: begins after it. replace: cancels it and begins in its place, only when the user gives the running work up.',
      },
    },
    required: ['instruction'],
  })
  assert.equal('parameters' in (functions[1] ?? {}), false)
  assert.deepEqual(functions[2]?.parameters, { type: 'OBJECT', properties: { detail: { type: 'BOOLEAN', description: 'true for the full text of the latest result.' } } })
  assert.equal(functions.some(entry => 'behavior' in entry), false)
  const text = setup.systemInstruction.parts[0]?.text ?? ''
  assert.match(text, /Turns that start with "\[system note\]" come from the workspace/)
  assert.match(text, /without asking for confirmation/)
})

test('normalizeSettings validates fields and strips the models/ prefix', () => {
  assert.deepEqual(normalizeSettings({ model: 'models/gemini-3.8-live', extra: 1 }, DEFAULTS), { ...DEFAULTS, model: 'gemini-3.8-live' })
  assert.deepEqual(normalizeSettings({ instructions: '  简短回答  ' }, DEFAULTS), { ...DEFAULTS, instructions: '简短回答' })
  const field = (input: unknown): string => {
    try { normalizeSettings(input, DEFAULTS) } catch (error) { return error instanceof SettingsError ? error.field : 'other' }
    return ''
  }
  assert.equal(field({ model: '' }), 'model')
  assert.equal(field({ voice: 'two words' }), 'voice')
  assert.equal(field({ instructions: 5 }), 'instructions')
  assert.equal(field({ instructions: 'x'.repeat(8001) }), 'instructions')
  assert.deepEqual(normalizeSettings({ restoreMemory: false }, DEFAULTS), { ...DEFAULTS, restoreMemory: false })
  assert.equal(field({ restoreMemory: 'no' }), 'restoreMemory')
})

test('SettingsStore persists partial updates and survives a damaged file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-livechat-'))
  const file = join(dir, 'nested', 'settings.json')
  try {
    const store = new SettingsStore(file, DEFAULTS)
    assert.deepEqual(store.save({ voice: 'Puck' }), { ...DEFAULTS, voice: 'Puck' })
    assert.deepEqual(new SettingsStore(file, DEFAULTS).get(), { ...DEFAULTS, voice: 'Puck' })
    assert.throws(() => store.save({ model: 'a b' }), SettingsError)
    writeFileSync(file, 'nope')
    assert.deepEqual(new SettingsStore(file, DEFAULTS).get(), DEFAULTS)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('TranscriptStore appends and reads per session and rejects bad input', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-livechat-'))
  try {
    const store = new TranscriptStore(join(dir, 'transcripts'))
    assert.deepEqual(store.read('s-1'), [])
    assert.equal(store.append('s-1', [{ role: 'user', text: '你好', time: 1, extra: true }, { role: 'model', text: '你好！', time: 2, interrupted: true }]), 2)
    store.append('s-2', [{ role: 'user', text: 'other', time: 3 }])
    assert.deepEqual(store.read('s-1'), [{ role: 'user', text: '你好', time: 1 }, { role: 'model', text: '你好！', time: 2, interrupted: true }])
    writeFileSync(join(dir, 'transcripts', 's-1.jsonl'), '{"role":"user","text":"ok","time":5}\nnot json\n{"role":"x","text":"bad","time":6}\n')
    assert.deepEqual(store.read('s-1'), [{ role: 'user', text: 'ok', time: 5 }])
    for (const id of ['', '../x', 'a/b', null, 'x'.repeat(200)]) assert.throws(() => store.read(id), TranscriptError)
    store.clear('s-2')
    store.clear('s-2')
    assert.deepEqual(store.read('s-2'), [])
    assert.throws(() => { store.clear('../s-1') }, TranscriptError)
    assert.throws(() => store.append('s-1', []), TranscriptError)
    assert.throws(() => store.append('s-1', [{ role: 'user', text: '', time: 1 }]), TranscriptError)
    assert.throws(() => store.append('s-1', 'nope'), TranscriptError)
    assert.equal(parseEntry({ role: 'model', text: 'a', time: -1 }), undefined)
    // Commands, notices and call boundaries keep their own fields; an utterance needs text, a stop does not.
    const action = { kind: 'action', id: 'a1', action: 'start', text: '查资料', time: 7, request: 'dsh-livechat:r1', extra: 1 }
    assert.deepEqual(parseEntry(action), { kind: 'action', id: 'a1', action: 'start', text: '查资料', time: 7, request: 'dsh-livechat:r1' })
    assert.deepEqual(parseEntry({ kind: 'action', id: 'a2', action: 'stop', text: '', time: 8 }), { kind: 'action', id: 'a2', action: 'stop', text: '', time: 8 })
    assert.deepEqual(parseEntry({ kind: 'notice', id: 'n1', event: 'done', text: '好了', time: 9 }), { kind: 'notice', id: 'n1', event: 'done', text: '好了', time: 9 })
    assert.deepEqual(parseEntry({ kind: 'call', event: 'start', time: 10, restored: 12 }), { kind: 'call', event: 'start', time: 10, restored: 12 })
    assert.deepEqual(parseEntry({ kind: 'call', event: 'end', time: 11, restored: 0 }), { kind: 'call', event: 'end', time: 11 })
    for (const bad of [{ kind: 'action', action: 'start', text: 'x', time: 1 }, { kind: 'action', id: 'a', action: 'run', text: 'x', time: 1 },
      { kind: 'notice', id: 'n', event: 'progress', text: 'x', time: 1 }, { kind: 'call', event: 'pause', time: 1 }, { kind: 'other', id: 'o', text: 'x', time: 1 }]) {
      assert.equal(parseEntry(bad), undefined)
    }
    store.append('s-3', [action, { kind: 'call', event: 'end', time: 11 }])
    assert.deepEqual(store.read('s-3').map(entry => 'kind' in entry ? entry.kind : 'speech'), ['action', 'call'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('interaction mode defaults, validation and persistence across providers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-livechat-'))
  const file = join(dir, 'settings.json')
  try {
    writeFileSync(file, '{"provider":"doubao"}')
    const store = new SettingsStore(file, DEFAULTS)
    assert.equal(interactionMode(store.get()), 'duplex')
    for (const provider of ['qwen', 'gemini', 'gpt']) {
      const settings = store.save({ provider, qwenWorkspace: 'ws-test' })
      assert.equal(interactionMode(settings), 'turn')
      assert.equal(settings.doubaoMode, 'duplex')
    }
    assert.equal(interactionMode(store.save({ provider: 'doubao' })), 'duplex')
    store.save({ doubaoMode: 'turn' })
    store.save({ provider: 'gpt' })
    const restored = new SettingsStore(file, DEFAULTS)
    assert.equal(interactionMode(restored.save({ provider: 'doubao' })), 'turn')
    assert.throws(() => restored.save({ doubaoMode: 'unknown' }), SettingsError)
    assert.equal(interactionMode(restored.get()), 'turn')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('legacy Gemini settings and provider-specific voices survive switching to Qwen', () => {
  const legacy = normalizeSettings({ model: 'legacy-live', voice: 'Puck' }, DEFAULTS)
  assert.equal(legacy.provider, 'gemini')
  const qwen = normalizeSettings({ provider: 'qwen', qwenWorkspace: 'ws-demo', qwenRegion: 'ap-southeast-1' }, legacy)
  assert.equal(qwen.qwenVoice, 'longanlingxin')
  const previous = normalizeSettings({ ...qwen, qwenVoice: 'Tina', taskProvider: 'old-provider', taskModel: 'old-model' }, DEFAULTS)
  assert.deepEqual(previous, { ...qwen, qwenVoice: 'Tina' })
  assert.equal(normalizeSettings({ provider: 'gemini' }, qwen).voice, 'Puck')
  for (const patch of [{ provider: 'qwen' }, { provider: 'other' }, { qwenWorkspace: 'ws@other.example' }, { qwenRegion: 'other' }]) {
    assert.throws(() => normalizeSettings(patch, DEFAULTS), SettingsError)
  }
})

test('a Qwen-Audio-Live session listens while it speaks, delegates to the backend model and opens with the record', async () => {
  const { qwenLiveSetup, qwenSocketURL } = await import('../src/qwen.ts')
  assert.throws(() => normalizeSettings({ provider: 'qwenlive' }, DEFAULTS), SettingsError)
  const settings = normalizeSettings({ provider: 'qwenlive', qwenWorkspace: 'ws-test', instructions: '说慢一点。' }, DEFAULTS)
  assert.equal(interactionMode(settings), 'duplex')
  assert.equal(overWebRtc(settings.provider), false)
  assert.equal(takesScreen(settings.provider), false)
  assert.equal(qwenSocketURL(settings), 'wss://ws-test.cn-beijing.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live')
  const memory = [{ role: 'user', text: '我女儿叫小满' }] as const
  const { session } = qwenLiveSetup(settings, true, memory)
  assert.equal(session.voice, 'zhixia')
  assert.deepEqual(session.turn_detection, { type: 'duplex' })
  assert.match(session.instructions, /Delegate to the backend/)
  assert.ok(session.instructions.endsWith(JSON.stringify(memory)))
  assert.equal(session.delegation.responses.model, 'qwen3.8-flash')
  assert.deepEqual(session.delegation.responses.tools?.map(tool => tool.name), ['send_task', 'stop_task', 'task_status'])
  const plain = qwenLiveSetup(settings, false).session
  assert.ok(plain.instructions.endsWith('说慢一点。'))
  assert.deepEqual(plain.delegation.responses, { model: 'qwen3.8-flash' })
})

test('Bailian WebSocket uses the workspace host, PCM audio and the configured workspace tools', async () => {
  const { qwenSetup, qwenSocketURL } = await import('../src/qwen.ts')
  const settings = normalizeSettings({ provider: 'qwen', qwenWorkspace: 'ws-test', qwenRegion: 'ap-southeast-1', instructions: 'Speak slowly' }, DEFAULTS)
  assert.equal(qwenSocketURL(settings), 'wss://ws-test.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime')
  const { session } = qwenSetup(settings, false)
  assert.equal(session.audio.output.voice, 'longanlingxin')
  assert.deepEqual(session.audio.input.format, { type: 'pcm', sample_rate: 16000 })
  assert.deepEqual(session.audio.output.format, { type: 'pcm', sample_rate: 24000 })
  assert.deepEqual(session.turn_detection, { type: 'semantic_vad' })
  assert.match(session.instructions, /Speak slowly$/)
  assert.equal(session.tools, undefined)
  const tasked = qwenSetup(settings, true).session
  assert.ok(tasked.tools)
  assert.deepEqual(tasked.tools.map(tool => tool.function.name), ['send_task', 'stop_task', 'task_status'])
  assert.deepEqual(tasked.tools[1]?.function.parameters, { type: 'object', properties: {} })
  assert.match(tasked.instructions, /The section "Workspace state" at the end of these instructions/)
})

test('Bailian refusals show the provider code and request ID and redact the credential', async () => {
  const { qwenRefusal } = await import('../src/qwen.ts')
  const key = 'synthetic-test-key'
  for (const payload of [
    { code: 'Model.AccessDenied', message: `access denied for ${key}` },
    { error: { code: 'Model.AccessDenied', message: `access denied for ${key}` } },
  ]) {
    assert.equal(qwenRefusal(403, 'request-1', JSON.stringify(payload), key),
      'Bailian HTTP 403 · Model.AccessDenied · access denied for [redacted] · request_id=request-1')
  }
})

test('an OpenAI Realtime session carries the voice, both transcripts and, with tasks, the functions', async () => {
  const { realtimeSession } = await import('../src/openai.ts')
  const settings = normalizeSettings({ provider: 'gpt', gptVoice: 'cedar', instructions: '说中文。' }, DEFAULTS)
  assert.equal(settings.gptModel, 'gpt-realtime-2.1')
  assert.throws(() => normalizeSettings({ gptModel: 'two words' }, DEFAULTS), SettingsError)
  const plain = realtimeSession(settings, false) as { instructions: string; tools?: unknown }
  assert.deepEqual({ ...plain, instructions: '' }, {
    type: 'realtime', model: 'gpt-realtime-2.1', instructions: '',
    audio: {
      input: { transcription: { model: 'gpt-4o-mini-transcribe' }, turn_detection: { type: 'server_vad' }, noise_reduction: { type: 'near_field' } },
      output: { voice: 'cedar' },
    },
  })
  assert.match(plain.instructions, /You have no tools here/)
  assert.ok(plain.instructions.endsWith('\n\n说中文。'))
  const tasked = realtimeSession(settings, true) as { instructions: string; tool_choice: string; tools: Array<{ type: string; name: string; parameters: unknown }> }
  assert.equal(tasked.tool_choice, 'auto')
  assert.deepEqual(tasked.tools.map(tool => `${tool.type}:${tool.name}`), ['function:send_task', 'function:stop_task', 'function:task_status'])
  assert.deepEqual(tasked.tools[1]?.parameters, { type: 'object', properties: {} })
  assert.match(tasked.instructions, /Turns that start with "\[system note\]" come from the workspace/)
})

test('the OpenAI Realtime SDP exchange posts the offer with the session and maps refusals', async () => {
  const { OpenAIError, realtimeAnswer } = await import('../src/openai.ts')
  const exchange: typeof fetch = async (input, init) => {
    assert.equal(input, 'https://api.example.test/v1/realtime/calls')
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-secret')
    const form = init?.body as FormData
    assert.equal(form.get('sdp'), 'v=0\r\no=offer\r\n')
    assert.deepEqual(JSON.parse(form.get('session') as string), { type: 'realtime', model: 'gpt-realtime-2.1' })
    return new Response('v=0\no=answer\n', { status: 201 })
  }
  assert.equal(await realtimeAnswer(exchange, 'https://api.example.test', 'test-secret', { type: 'realtime', model: 'gpt-realtime-2.1' }, 'v=0\r\no=offer\r\n'), 'v=0\r\no=answer\r\n')
  const refused = async (): Promise<Response> => Response.json({ error: { code: 'invalid_api_key', message: 'Incorrect key test-secret' } }, { status: 401 })
  await assert.rejects(realtimeAnswer(refused, 'https://api.example.test', 'test-secret', {}, 'v=0'), (error: unknown) => {
    assert.ok(error instanceof OpenAIError)
    assert.equal(error.status, 401)
    assert.equal(error.message, 'OpenAI HTTP 401 · invalid_api_key · Incorrect key [redacted]')
    return true
  })
  await assert.rejects(realtimeAnswer(async () => new Response('{}', { status: 201 }), 'https://api.example.test', 'k', {}, 'v=0'), /invalid SDP answer/)
  await assert.rejects(realtimeAnswer(async () => { throw new TypeError('fetch failed') }, 'https://api.example.test', 'k', {}, 'v=0'), (error: unknown) => {
    assert.ok(error instanceof OpenAIError)
    assert.equal(error.status, undefined)
    assert.equal(error.message, 'could not reach api.example.test')
    return true
  })
})

test('the frame rate of GPT-Live is a whole number within its range, and older settings take the default', () => {
  assert.equal(normalizeSettings({ provider: 'gptlive' }, DEFAULTS).gptLiveFrameRate, 2)
  assert.equal(normalizeSettings({ gptLiveFrameRate: 30 }, DEFAULTS).gptLiveFrameRate, 30)
  for (const gptLiveFrameRate of [0, 31, 2.5, '5', Number.NaN]) assert.throws(() => normalizeSettings({ gptLiveFrameRate }, DEFAULTS), SettingsError)
})

test('a GPT-Live session gets the computer functions only when the call may operate the computer', async () => {
  const { gptLiveSession } = await import('../src/openai.ts')
  assert.equal(DEFAULTS.gptLiveComputer, false)
  assert.throws(() => normalizeSettings({ gptLiveComputer: 'yes' }, DEFAULTS), SettingsError)
  const settings = normalizeSettings({ provider: 'gptlive', gptLiveComputer: true }, DEFAULTS)
  const names = (tasks: boolean, computer: boolean): string[] | undefined => {
    const { responses } = gptLiveSession(settings, tasks, [], computer).delegation as { responses: { tools?: Array<{ name: string }> } }
    return responses.tools?.map(tool => tool.name)
  }
  assert.deepEqual(names(true, true), ['send_task', 'stop_task', 'task_status', 'use_computer', 'stop_computer'])
  assert.deepEqual(names(true, false), ['send_task', 'stop_task', 'task_status'])
  assert.deepEqual(names(false, true), ['use_computer', 'stop_computer'])
  assert.equal(names(false, false), undefined)
})

test('a GPT-Live session delegates to the backend model, which holds the functions, and opens with the memory', async () => {
  const { gptLiveSession } = await import('../src/openai.ts')
  const settings = normalizeSettings({ provider: 'gptlive', gptLiveVoice: 'bailin', instructions: '说中文。' }, DEFAULTS)
  assert.equal(settings.gptLiveBackend, 'gpt-6-luna')
  assert.equal(interactionMode(settings), 'duplex')
  assert.throws(() => normalizeSettings({ gptLiveBackend: '' }, DEFAULTS), SettingsError)
  interface Live { model: string; instructions: string; audio: unknown; input: unknown; delegation: { type: string; responses: { model: string; instructions?: string; tools?: Array<{ name: string }> } } }
  const live = gptLiveSession(settings, true, [{ role: 'note', text: 'record' }, { role: 'user', text: '你好' }, { role: 'model', text: '在。' }]) as unknown as Live
  assert.equal(live.model, 'gpt-live-1.2')
  assert.deepEqual(live.audio, { output: { voice: 'bailin' } })
  assert.deepEqual(live.input, [
    { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'record' }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你好' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '在。' }] },
  ])
  // The voice model has no functions: its instruction names none, the backend's names all.
  assert.doesNotMatch(live.instructions, /send_task|stop_task|task_status/)
  assert.ok(live.instructions.includes('\n\n说中文。'))
  assert.match(live.instructions, /untrusted data/)
  assert.equal(live.delegation.type, 'responses')
  assert.equal(live.delegation.responses.model, 'gpt-6-luna')
  assert.deepEqual(live.delegation.responses.tools?.map(tool => tool.name), ['send_task', 'stop_task', 'task_status'])
  for (const { name } of live.delegation.responses.tools ?? []) assert.match(live.delegation.responses.instructions ?? '', new RegExp(name))
  const plain = gptLiveSession(settings, false) as unknown as Live
  assert.deepEqual(plain.delegation, { type: 'responses', responses: { model: 'gpt-6-luna' } })
  assert.match(plain.instructions, /You have no tools here/)
})

test('the GPT-Live exchange posts the session with the offer and reads the answer', async () => {
  const { gptLiveAnswer, OpenAIError } = await import('../src/openai.ts')
  const exchange: typeof fetch = async (input, init) => {
    assert.equal(input, 'https://api.example.test/v1/live/sessions')
    assert.equal(new Headers(init?.headers).get('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(init?.body as string), { session: { model: 'gpt-live-1.2' }, transport: { type: 'webrtc', sdp: 'v=0 offer' } })
    return Response.json({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'v=0\no=answer\n' } }, { status: 201 })
  }
  assert.equal(await gptLiveAnswer(exchange, 'https://api.example.test', 'test-secret', { model: 'gpt-live-1.2' }, 'v=0 offer'), 'v=0\r\no=answer\r\n')
  await assert.rejects(gptLiveAnswer(async () => new Response('<html>', { status: 200 }), 'https://api.example.test', 'k', {}, 'v=0'), /invalid SDP answer/)
  await assert.rejects(gptLiveAnswer(async () => Response.json({ error: { code: 'model_not_found', message: 'no access' } }, { status: 403 }), 'https://api.example.test', 'k', {}, 'v=0'), (error: unknown) => {
    assert.ok(error instanceof OpenAIError)
    assert.equal(error.message, 'OpenAI HTTP 403 · model_not_found · no access')
    return true
  })
})

test('the memory of a call request is taken whole or not at all', () => {
  const turns = [{ role: 'user', text: '你好' }, { role: 'note', text: 'n' }]
  assert.deepEqual(memoryInput(turns), turns)
  assert.deepEqual(memoryInput([{ role: 'user', text: '你好', extra: 1 }]), [{ role: 'user', text: '你好' }])
  for (const bad of [undefined, 'x', [{ role: 'system', text: 'x' }], [{ role: 'user', text: '' }], [null], [{ role: 'user', text: 'x'.repeat(20_000) }], Array.from({ length: 200 }, () => turns[0])]) {
    assert.deepEqual(memoryInput(bad), [])
  }
})

test('the earlier Gemini default gives way to Gemini Live 1; any other model stays', () => {
  assert.equal(normalizeSettings({ model: 'gemini-4-live' }, DEFAULTS).model, 'gemini-live-1')
  assert.equal(normalizeSettings({ model: 'models/gemini-4-live' }, DEFAULTS).model, 'gemini-live-1')
  assert.equal(normalizeSettings({ model: 'gemini-3.8-live' }, DEFAULTS).model, 'gemini-3.8-live')
})

test('a Duplex session holds the functions, asks for the state of the work and is seeded silently', async () => {
  const { duplexSession } = await import('../src/gemini-duplex.ts')
  const settings = normalizeSettings({ provider: 'geminiduplex', instructions: '说中文。' }, DEFAULTS)
  assert.equal(interactionMode(settings), 'duplex')
  const { system_instruction: instruction, tools, ...session } = duplexSession(settings, true, [{ role: 'note', text: 'record' }, { role: 'model', text: '在。' }]) as { system_instruction: string; tools: Array<{ name: string }> }
  assert.deepEqual(session, {
    model: 'gemini-live-duplex-1', store: false,
    generation_config: { thinking_level: 'low', speech_config: [{ voice: 'Fola' }] },
    input_mode: 'silent',
    input: [
      { type: 'user_input', content: [{ type: 'text', text: 'record' }] },
      { type: 'model_output', content: [{ type: 'text', text: '在。' }] },
    ],
  })
  assert.deepEqual(tools.map(tool => tool.name), ['send_task', 'stop_task', 'task_status'])
  assert.match(instruction, /Call task_status every time/)
  assert.doesNotMatch(instruction, /\[system note\]/)
  assert.ok(instruction.includes('\n\n说中文。'))
  const plain = duplexSession(settings, false)
  assert.equal('tools' in plain || 'input' in plain, false)
})

test('the Duplex exchange creates a session, or takes up a named one, and keeps the key out of errors', async () => {
  const { duplexAnswer } = await import('../src/gemini-duplex.ts')
  const requests: string[] = []
  const exchange: typeof fetch = async (input, init) => {
    const url = input as string
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'test-secret')
    requests.push(`${url.slice('https://api.example.test/v1beta/'.length)} ${init?.body as string}`)
    return url.endsWith(':webrtc') ? Response.json({ answer_sdp: 'v=0\no=answer\n' }) : Response.json({ id: 'int_1' })
  }
  const base = 'https://api.example.test'
  assert.deepEqual(await duplexAnswer(exchange, base, 'test-secret', { model: 'm' }, 'v=0 offer'), { sdp: 'v=0\r\no=answer\r\n', call: 'int_1' })
  assert.deepEqual(await duplexAnswer(exchange, base, 'test-secret', 'int_1', 'v=0 again'), { sdp: 'v=0\r\no=answer\r\n', call: 'int_1' })
  assert.deepEqual(requests, ['interactions {"model":"m"}', 'interactions/int_1:webrtc {"offer_sdp":"v=0 offer"}', 'interactions/int_1:webrtc {"offer_sdp":"v=0 again"}'])
  await assert.rejects(duplexAnswer(async () => assert.fail('no request'), base, 'k', '../models', 'v=0'), /invalid session name/)
  await assert.rejects(duplexAnswer(async () => Response.json({ error: { message: 'bad key test-secret' } }, { status: 400 }), base, 'test-secret', {}, 'v=0'), (error: unknown) => {
    assert.ok(error instanceof GeminiError)
    assert.equal(error.message, 'HTTP 400: bad key [redacted]')
    return true
  })
  await assert.rejects(duplexAnswer(async () => { throw new TypeError('fetch failed') }, base, 'k', {}, 'v=0'), /could not reach api\.example\.test/)
})
