/**
 * Text the live model receives about the session's work: function replies,
 * workspace notes and the state description. Written in English for the
 * model, which speaks to the user in the user's language.
 */
import { NOTE_ANNOUNCE, NOTE_PREFIX, STATE_HEADING } from '../instructions.ts'
import type { WorkAction, WorkEvent, WorkOutcome, WorkSnapshot } from '../protocol.ts'

/** One workspace note for the live model. */
export interface WorkspaceNote {
  readonly text: string
  /** The model tells the user now; otherwise the note is background. */
  readonly announce: boolean
}

/** Longest result text a note carries, in characters. */
const MAX_NOTE_RESULT = 1500
const MAX_NOTE_INSTRUCTION = 300

function clip(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`
}

/**
 * The work's current state in one or two sentences.
 * @param work - snapshot of the session's work.
 * @returns the description.
 */
export function describeWork(work: WorkSnapshot): string {
  const subject = work.instruction === '' ? '' : ` on: ${clip(work.instruction, MAX_NOTE_INSTRUCTION)}`
  const progress = work.progress === '' ? '' : ` Latest progress: ${clip(work.progress, MAX_NOTE_INSTRUCTION)}`
  switch (work.phase) {
    case 'running': return `The agent is working${subject}.${progress}`
    case 'waiting': return `The agent is working${subject}. It waits for the user to respond on screen.`
    case 'stopping': return 'A stop was requested and is not confirmed yet; the work may still be running.'
    case 'stuck': return 'The work could not be stopped and is still running. The stop button on screen tries again.'
    default: break
  }
  const { result } = work
  // A background job outlives the turn that started it; stop_task ends it.
  const idle = work.jobs > 0 ? `The agent is idle; ${String(work.jobs)} background job(s) it started still run.` : 'Nothing is running.'
  if (result === undefined) return idle
  if (result.kind === 'done') return `${idle} The latest work is finished. Result: ${clip(result.text, MAX_NOTE_RESULT) || 'no text'}`
  if (result.kind === 'failed') return `${idle} The latest work failed: ${clip(result.text, MAX_NOTE_RESULT)}`
  return `${idle} The latest work was stopped.`
}

/**
 * The note of one work event.
 * @param event - the event.
 * @param onScreen - the user stopped the work with the on-screen button, so its outcome is not spoken.
 * @returns the note, or undefined when the event carries nothing for the model.
 */
export function noteOf(event: WorkEvent, onScreen: boolean): WorkspaceNote | undefined {
  const text = event.text ?? ''
  switch (event.kind) {
    case 'started': return { text: text === '' ? 'The agent started working.' : `The agent started working on: ${clip(text, MAX_NOTE_INSTRUCTION)}`, announce: false }
    case 'merged': return { text: `Added to the work: ${clip(text, MAX_NOTE_INSTRUCTION)}`, announce: false }
    case 'progress': return { text: `Progress: ${clip(text, MAX_NOTE_INSTRUCTION)}`, announce: false }
    case 'waiting': return { text: 'The agent waits for the user to respond on screen. Ask the user to look at the screen.', announce: true }
    case 'resumed': return { text: 'The user responded on screen; the agent continues.', announce: false }
    case 'stopping': return onScreen ? { text: 'The user pressed the stop button on screen; the work is stopping.', announce: false } : undefined
    case 'done': return { text: `The work is finished. Result: ${clip(text, MAX_NOTE_RESULT) || 'no text'}`, announce: !onScreen }
    case 'failed': return { text: `The work failed: ${clip(text, MAX_NOTE_RESULT)}`, announce: !onScreen }
    case 'stopped': return { text: 'The work has stopped; nothing is running.', announce: !onScreen }
    case 'stuck': return { text: 'The work could not be stopped and is still running. The stop button on screen tries again.', announce: !onScreen }
    default: return undefined
  }
}

/**
 * The reply of a task function.
 * @param action - command the function ran.
 * @param outcome - what the workspace did with it.
 * @param work - the work after the command.
 * @returns the reply text.
 */
export function commandReply(action: WorkAction, outcome: WorkOutcome, work: WorkSnapshot): string {
  if (outcome === 'stuck') return 'The work could not be stopped earlier and is still running, so nothing was taken. Ask the user to press the stop button on screen.'
  if (action === 'stop') {
    if (outcome === 'none') return 'Nothing is running; there is nothing to stop.'
    return work.phase === 'idle'
      ? 'Stopped. The workspace confirmed that nothing is running.'
      : 'Stopping; not confirmed yet. Say that it is stopping. The workspace reports once it has stopped.'
  }
  if (outcome === 'stopping') return 'The earlier work is still stopping, so nothing was taken. Ask the user to repeat the request in a moment.'
  if (outcome === 'none') return 'Nothing is running. Use start_task to begin new work.'
  if (outcome === 'merged') return 'Added to the work in progress. The workspace reports the outcome later.'
  if (work.phase === 'idle' && work.result?.kind === 'failed') return `The work could not start: ${clip(work.result.text, MAX_NOTE_RESULT)}`
  return 'Started. The agent is working; the workspace reports the outcome later.'
}

/**
 * A note as a conversation turn.
 * @param note - the note.
 * @returns the turn text.
 */
export function noteTurn(note: WorkspaceNote): string {
  return `${NOTE_PREFIX}${note.announce ? ` ${NOTE_ANNOUNCE}` : ''} ${note.text}`
}

/**
 * A system instruction with the workspace state at its end.
 * @param base - the call's system instruction.
 * @param state - description of the work.
 * @param announce - text the model tells the user now; undefined for none.
 * @returns the instruction.
 */
export function withState(base: string, state: string, announce?: string): string {
  return `${base}\n\n${STATE_HEADING}:\n${state}${announce === undefined ? '' : `\n${NOTE_ANNOUNCE} ${announce}`}`
}
