import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createToken, GeminiError, setupMessage, socketURL } from '../src/gemini.ts'
import type { LiveSettings } from '../src/protocol.ts'
import { normalizeSettings, SettingsError, SettingsStore } from '../src/settings.ts'
import { parseEntry, TranscriptError, TranscriptStore } from '../src/transcripts.ts'

const DEFAULTS: LiveSettings = { model: 'gemini-4-live', voice: 'Kore', instructions: '', taskProvider: '', taskModel: '' }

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
  assert.equal(setup.model, 'models/gemini-4-live')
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
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('preset copy is validated, defaults by locale and round-trips through its file', async () => {
  const { defaultCopy, normalizeCopy, PresetCopyError, readCopy, writeCopy } = await import('../src/preset.ts')
  assert.equal(defaultCopy('zh-CN').name, '实时对话')
  assert.equal(defaultCopy('en-US').name, 'Live chat')
  assert.deepEqual(normalizeCopy({ name: ' 实时对话 ', description: ' 说明 ', extra: 1 }), { name: '实时对话', description: '说明' })
  for (const bad of [null, { name: '', description: '' }, { name: 'x'.repeat(41), description: '' }, { name: 'a\nb', description: '' }, { name: 'ok', description: 5 }]) {
    assert.throws(() => normalizeCopy(bad), PresetCopyError)
  }
  const dir = mkdtempSync(join(tmpdir(), 'dsh-livechat-'))
  try {
    const file = join(dir, 'nested', 'preset.json')
    assert.equal(readCopy(file), undefined)
    writeCopy(file, { name: '实时对话', description: '说明' })
    assert.deepEqual(readCopy(file), { name: '实时对话', description: '说明' })
    writeFileSync(file, '{"name":""}')
    assert.equal(readCopy(file), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('setupMessage declares the task functions only when tasks are available', async () => {
  const { TASK_FUNCTIONS } = await import('../src/gemini.ts')
  const withTasks = setupMessage(DEFAULTS, true).setup as { tools?: unknown; systemInstruction: { parts: Array<{ text: string }> } }
  assert.deepEqual(withTasks.tools, [{ functionDeclarations: TASK_FUNCTIONS }])
  assert.deepEqual(TASK_FUNCTIONS.map(fn => `${fn.name}:${fn.behavior}`), ['run_task:NON_BLOCKING', 'task_status:BLOCKING', 'cancel_task:BLOCKING'])
  assert.match(withTasks.systemInstruction.parts[0]?.text ?? '', /run_task/)
  const without = setupMessage(DEFAULTS, false).setup as { tools?: unknown; systemInstruction: { parts: Array<{ text: string }> } }
  assert.equal('tools' in without, false)
  assert.match(without.systemInstruction.parts[0]?.text ?? '', /cannot run tools/)
})

test('the task model is set and cleared as a pair', () => {
  assert.deepEqual(normalizeSettings({ taskProvider: 'cherry-studio', taskModel: 'openai-codex:gpt-6.2-sol' }, DEFAULTS), {
    ...DEFAULTS, taskProvider: 'cherry-studio', taskModel: 'openai-codex:gpt-6.2-sol',
  })
  assert.deepEqual(normalizeSettings({ taskProvider: '', taskModel: '' }, { ...DEFAULTS, taskProvider: 'p', taskModel: 'm' }), DEFAULTS)
  assert.throws(() => normalizeSettings({ taskProvider: 'p' }, DEFAULTS), SettingsError)
  assert.throws(() => normalizeSettings({ taskProvider: 'p', taskModel: 'a b' }, DEFAULTS), SettingsError)
})
