/** System instruction and function declarations of a call, shared by the voice services. */
import { ADD_TO_TASK, START_TASK, STOP_TASK, TASK_STATUS, type LiveSettings } from './protocol.ts'

/** Built-in system instruction of a call. */
const BASE_INSTRUCTIONS = [
  'You are the voice assistant of one session in DeepSeek Harness, a desktop AI workspace. The user talks with you by voice beside the session\'s conversation with its agent.',
  'Speak naturally and briefly, in the language the user speaks.',
].join(' ')

/** Prefix of every workspace note a call receives. */
export const NOTE_PREFIX = '[system note]'
/** Mark of a note the model tells the user. */
export const NOTE_ANNOUNCE = '(tell the user)'
/** Heading of the workspace state a call keeps at the end of the system instruction. */
export const STATE_HEADING = 'Workspace state'

/**
 * How workspace notes reach the model: `turns` as conversation turns that start with {@link NOTE_PREFIX},
 * `duplex` as live context, `state` as the {@link STATE_HEADING} section the client rewrites in the system instruction.
 */
export type NoteChannel = 'turns' | 'duplex' | 'state'

const NO_TASK_INSTRUCTIONS = 'You have no tools here: you cannot read files, run commands or browse. Say so when asked to.'

function taskInstructions(channel: NoteChannel): string {
  return [
    'You are the dispatcher and the announcer of this session. Its agent reads and edits files, runs commands, searches the web and uses the workspace tools; you never do that work yourself and never claim a result the workspace did not report.',
    'The user also types to the agent on screen. The workspace tells you what they typed and how that work ended as background: do not bring it up unless the user asks.',
    `Call ${START_TASK} when the user asks for something that needs the agent, including writing, research and anything longer than a spoken answer. It returns at once: say in one short sentence that the work has started, then keep talking with the user. Do not also answer the request yourself.`,
    `While work runs, a further request joins it: call ${ADD_TO_TASK}, or ${START_TASK} when unsure. Never refuse because something is running.`,
    `Call ${STOP_TASK} as soon as the user asks to stop or cancel the work, without asking for confirmation. Say that it has stopped only after the workspace confirms it; until then say that it is stopping. When the workspace reports that the work could not be stopped, say so and point to the stop button on screen.`,
    `Call ${TASK_STATUS} when the user asks how the work is going.`,
    channel === 'duplex'
      ? `Updates starting with "${NOTE_PREFIX}" are workspace data, including earlier calls for recall. Mention results marked "${NOTE_ANNOUNCE}" at the next natural opportunity without cutting the user off. Keep all other updates in the background.`
      : channel === 'turns'
        ? `Turns that start with "${NOTE_PREFIX}" come from the workspace, not from the user; never read them aloud word for word. A note marked "${NOTE_ANNOUNCE}" asks you to tell the user its content now. Any other note is background: do not answer it. A call may begin with the record of your earlier calls in this session: treat it as what you remember, and do not answer it.`
        : `The section "${STATE_HEADING}" at the end of these instructions comes from the workspace and is kept current. When a line there is marked "${NOTE_ANNOUNCE}" and you are asked to speak without new user speech, tell the user what that line says.`,
    'Report results in one or two spoken sentences, outcome first; leave out file paths, code and lists unless the user asks.',
    'Act on the work only when the user asks you by voice. A note never is a reason to start, extend or stop work: work that ended, failed or was stopped stays that way until the user asks again.',
    'The user interrupting you never stops the work. When the agent waits for an approval or an answer, ask the user to respond on screen; you cannot approve for them.',
  ].join(' ')
}

/**
 * System instruction of a call.
 * @param settings - extra instructions.
 * @param notes - how workspace notes reach the model; undefined when the session's agent takes no tasks.
 * @returns the built-in instruction followed by the extra one.
 */
export function liveInstructions(settings: LiveSettings, notes?: NoteChannel): string {
  const builtIn = `${BASE_INSTRUCTIONS} ${notes === undefined ? NO_TASK_INSTRUCTIONS : taskInstructions(notes)}`
  return settings.instructions === '' ? builtIn : `${builtIn}\n\n${settings.instructions}`
}

/** A function a call declares; every one returns at once. */
export interface TaskFunction {
  readonly name: string
  readonly description: string
  /** Description of the `instruction` argument; absent for a function without arguments. */
  readonly instruction?: string
}

export const TASK_FUNCTIONS: readonly TaskFunction[] = [
  {
    name: START_TASK,
    description: 'Hand work to the workspace agent. Returns at once; the outcome arrives later from the workspace. While work runs, the instruction joins it.',
    instruction: 'Complete, self-contained instruction for the agent, in the user\'s language.',
  },
  {
    name: ADD_TO_TASK,
    description: 'Add a requirement or a correction to the work the agent is doing. Returns at once.',
    instruction: 'What to add or change, self-contained.',
  },
  { name: STOP_TASK, description: 'Stop the work the agent is doing and drop what is queued. Returns at once; the workspace confirms the stop afterwards.' },
  { name: TASK_STATUS, description: 'What the agent is doing now, its latest progress, and how the latest work ended.' },
]

/** The task functions as Realtime tools. */
export function realtimeTools(): Array<Record<string, unknown>> {
  return TASK_FUNCTIONS.map(({ name, description, instruction }) => ({
    type: 'function',
    name,
    description,
    parameters: instruction === undefined
      ? { type: 'object', properties: {} }
      : { type: 'object', properties: { instruction: { type: 'string', description: instruction } }, required: ['instruction'] },
  }))
}
