import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModelCatalog, parseModels } from '../src/models.ts'
import { SpeechError } from '../src/openrouter.ts'
import type { VoiceSettings } from '../src/protocol.ts'
import { normalizeSettings, SettingsError, SettingsStore } from '../src/settings.ts'

const DEFAULTS: VoiceSettings = { transcriptionModel: 'a/stt', speechModel: 'a/tts', voice: 'v1', language: '', endSilenceMs: 700 }

function field(input: unknown): string {
  try {
    normalizeSettings(input, DEFAULTS)
  } catch (error) {
    assert.ok(error instanceof SettingsError)
    return error.field
  }
  return ''
}

test('normalizeSettings fills omitted fields and drops unknown ones', () => {
  assert.deepEqual(normalizeSettings({ voice: 'v2', extra: 1 }, DEFAULTS), { ...DEFAULTS, voice: 'v2' })
  assert.deepEqual(normalizeSettings(null, DEFAULTS), DEFAULTS)
  assert.deepEqual(normalizeSettings({ language: 'zh', endSilenceMs: 1500 }, DEFAULTS), { ...DEFAULTS, language: 'zh', endSilenceMs: 1500 })
})

test('normalizeSettings names the invalid field', () => {
  assert.equal(field({ transcriptionModel: '' }), 'transcriptionModel')
  assert.equal(field({ speechModel: 'has space' }), 'speechModel')
  assert.equal(field({ voice: 7 }), 'voice')
  assert.equal(field({ voice: 'x'.repeat(201) }), 'voice')
  assert.equal(field({ language: 'zho' }), 'language')
  assert.equal(field({ language: 'ZH' }), 'language')
  assert.equal(field({ endSilenceMs: 299 }), 'endSilenceMs')
  assert.equal(field({ endSilenceMs: 2001 }), 'endSilenceMs')
  assert.equal(field({ endSilenceMs: 700.5 }), 'endSilenceMs')
  assert.equal(field({ endSilenceMs: '700' }), 'endSilenceMs')
})

test('SettingsStore persists partial updates and survives a damaged file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-voice-settings-'))
  const file = join(dir, 'nested', 'settings.json')
  try {
    const store = new SettingsStore(file, DEFAULTS)
    assert.deepEqual(store.get(), DEFAULTS)
    assert.deepEqual(store.save({ voice: 'v2' }), { ...DEFAULTS, voice: 'v2' })
    assert.deepEqual(store.save({ endSilenceMs: 1000 }), { ...DEFAULTS, voice: 'v2', endSilenceMs: 1000 })
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...DEFAULTS, voice: 'v2', endSilenceMs: 1000 })
    assert.throws(() => store.save({ language: 'nope' }), SettingsError)
    assert.deepEqual(new SettingsStore(file, DEFAULTS).get(), { ...DEFAULTS, voice: 'v2', endSilenceMs: 1000 })
    writeFileSync(file, '{ not json')
    assert.deepEqual(new SettingsStore(file, DEFAULTS).get(), DEFAULTS)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseModels sorts by id, keeps voices and drops entries without an id', () => {
  const models = parseModels(
    [{ id: 'b/stt', name: 'B' }, { id: 'a/stt' }, { name: 'no id' }],
    [{ id: 'z/tts', name: 'Z', supported_voices: ['v1', 2, '', 'v2'] }, { id: 'c/tts', name: 'C' }, { id: '' }],
  )
  assert.deepEqual(models, {
    transcription: [{ id: 'a/stt', name: 'a/stt' }, { id: 'b/stt', name: 'B' }],
    speech: [{ id: 'c/tts', name: 'C', voices: [] }, { id: 'z/tts', name: 'Z', voices: ['v1', 'v2'] }],
  })
})

test('ModelCatalog queries both listings once per ten minutes', async () => {
  const urls: string[] = []
  let now = 0
  const fetchImpl = (async (url: string) => {
    urls.push(url)
    return Response.json({ data: [{ id: url.endsWith('speech') ? 'x/tts' : 'x/stt' }] })
  }) as unknown as typeof fetch
  const catalog = new ModelCatalog(fetchImpl, 'https://example.test/v1', () => now)
  const first = await catalog.get()
  assert.deepEqual(first, { transcription: [{ id: 'x/stt', name: 'x/stt' }], speech: [{ id: 'x/tts', name: 'x/tts', voices: [] }] })
  assert.deepEqual(urls.sort(), ['https://example.test/v1/models?output_modalities=speech', 'https://example.test/v1/models?output_modalities=transcription'])
  now = 9 * 60 * 1000
  assert.equal(await catalog.get(), first)
  assert.equal(urls.length, 2)
  now = 11 * 60 * 1000
  await catalog.get()
  assert.equal(urls.length, 4)
})

test('ModelCatalog reports a refusal and does not cache it', async () => {
  let fail = true
  const fetchImpl = (async () => fail ? new Response('nope', { status: 503 }) : Response.json({ data: [] })) as unknown as typeof fetch
  const catalog = new ModelCatalog(fetchImpl, 'https://example.test/v1')
  await assert.rejects(catalog.get(), (error: unknown) => error instanceof SpeechError && error.status === 503)
  fail = false
  assert.deepEqual(await catalog.get(), { transcription: [], speech: [] })
})
