import type { LiveSettings } from './protocol.ts'

/** Built-in system instruction of a live chat. */
const BASE_INSTRUCTIONS = [
  'You are in a live voice conversation inside DeepSeek Harness, a desktop AI workspace.',
  'Speak naturally and briefly, in the language the user speaks.',
].join(' ')

export function liveInstructions(settings: LiveSettings): string {
  return settings.instructions === '' ? BASE_INSTRUCTIONS : `${BASE_INSTRUCTIONS}\n\n${settings.instructions}`
}
