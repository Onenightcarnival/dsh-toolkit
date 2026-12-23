/**
 * Text the live model receives about the session's work: function replies,
 * workspace notes and the state description. Written in English for the
 * model, which speaks to the user in the user's language.
 */
import { NOTE_ANNOUNCE, NOTE_PREFIX, STATE_HEADING } from '../instructions.ts'
import type { MemoryTurn, RecordEntry, WorkAction, WorkCommand, WorkEvent, WorkOutcome, WorkSnapshot } from '../protocol.ts'
import { plainText } from '../text.ts'

/** One workspace note for the live model. */
export interface WorkspaceNote {
  readonly text: string
  /** The model tells the user now; otherwise the note is background. */
  readonly spoken?: string
  readonly announce: boolean
}

/** Longest result text a note carries, in characters; a status asked for in detail carries all the host keeps. */
const MAX_NOTE_RESULT = 1500
const MAX_NOTE_INSTRUCTION = 300

function clip(text: string, limit: number): string {
  // Markdown marks are not spoken.
  const flat = plainText(text).replace(/\s+/g, ' ').trim()
  return flat.length <= limit ? flat : `${flat.slice(0, limit)}…`
}

/**
 * The work's current state in a few sentences.
 * @param work - snapshot of the session's work.
 * @param detail - with the full text of the latest result, also while other work runs.
 * @returns the description.
 */
export function describeWork(work: WorkSnapshot, detail = false): string {
  const next = work.next === undefined ? '' : ` Next: ${work.next.map(text => clip(text, MAX_NOTE_INSTRUCTION)).join('; ')}`
  const limit = detail ? Number.POSITIVE_INFINITY : MAX_NOTE_RESULT
  const subject = work.instruction === '' ? '' : ` on: ${clip(work.instruction, MAX_NOTE_INSTRUCTION)}`
  const progress = work.progress === '' ? '' : ` Latest progress: ${clip(work.progress, MAX_NOTE_INSTRUCTION)}`
  switch (work.phase) {
    case 'running': return `The agent is working${subject}.${progress}${next}${detail ? outcome(work, limit) : ''}`
    case 'waiting': return `The agent is working${subject}. It waits for the user to respond on screen.${next}${detail ? outcome(work, limit) : ''}`
    case 'stopping': return `A stop was requested and is not confirmed yet; the work may still be running.${next}`
    case 'stuck': return 'The work could not be stopped and is still running. The stop button on screen tries again.'
    default: break
  }
  // A background job outlives the turn that started it; stop_task ends it.
  const idle = work.jobs > 0 ? `The agent is idle; ${String(work.jobs)} background job(s) it started still run.` : 'Nothing is running.'
  return idle + outcome(work, limit)
}

/** How the latest finished work ended, led by a space; empty when none has. */
function outcome({ result }: WorkSnapshot, limit: number): string {
  if (result === undefined) return ''
  if (result.kind === 'done') return ` The latest work is finished. Result: ${clip(result.text, limit) || 'no text'}`
  if (result.kind === 'failed') return ` The latest work failed: ${clip(result.text, limit)}`
  return ' The latest work was stopped.'
}

/** Reminder that ends a background note the model might otherwise bring up. */
const BACKGROUND = ' (Background: do not mention it unless the user asks.)'

/**
 * The note of one work event.
 * @param event - the event; its `speak` decides whether the model tells the user.
 * @param remembered - the note recounts an earlier call; it carries no reminder to keep it in the background.
 * @returns the note, or undefined when the event carries nothing for the model.
 */
export function noteOf(event: WorkEvent, remembered = false): WorkspaceNote | undefined {
  const text = event.text ?? ''
  const announce = event.speak === true
  const reminder = announce || remembered ? '' : BACKGROUND
  switch (event.kind) {
    case 'started': return { text: text === '' ? 'The agent started working.' : `The agent started working on: ${clip(text, MAX_NOTE_INSTRUCTION)}`, announce }
    case 'merged': return { text: `Added to the work: ${clip(text, MAX_NOTE_INSTRUCTION)}`, announce }
    case 'queued': return { text: `Waits for the current work to end: ${clip(text, MAX_NOTE_INSTRUCTION)}`, announce }
    case 'typed': return { text: `The user typed to the agent on screen: ${clip(text, MAX_NOTE_INSTRUCTION)}${reminder}`, announce }
    case 'progress': return { text: `Progress: ${clip(text, MAX_NOTE_INSTRUCTION)}`, announce }
    case 'waiting': return {
      text: announce
        ? 'The agent waits for the user to respond on screen. Ask the user to look at the screen.'
        : 'The agent waits for the user to respond on screen.',
      announce,
    }
    case 'resumed': return { text: 'The user responded on screen; the agent continues.', announce }
    case 'stopping': return { text: 'The user pressed the stop button on screen; the work is stopping. The user wants it stopped: do not start it again.', announce }
    case 'done': return { text: `The work is finished. Result: ${clip(text, MAX_NOTE_RESULT) || 'no text'}${reminder}`, announce }
    case 'failed': return { text: `The work failed: ${clip(text, MAX_NOTE_RESULT)}${reminder}`, announce }
    case 'stopped': return { text: 'The work has stopped; nothing is running.', announce }
    case 'stuck': return {
      text: `The work could not be stopped and is still running. The stop button on screen tries again.${text === '' ? '' : ` This did not begin and no longer waits: ${clip(text, MAX_NOTE_INSTRUCTION)}`}`,
      announce,
    }
    default: return undefined
  }
}

/**
 * The reply of a task function.
 * @param command - command the function ran.
 * @param outcome - what the workspace did with it.
 * @param work - the work after the command.
 * @returns the reply text.
 */
export function commandReply(command: WorkCommand, outcome: WorkOutcome, work: WorkSnapshot): string {
  if (outcome === 'stuck') return 'The work could not be stopped earlier and is still running, so nothing was taken. Ask the user to press the stop button on screen.'
  if (command === 'stop') {
    if (outcome === 'none') return 'Nothing is running; there is nothing to stop.'
    return work.phase === 'idle'
      ? 'Stopped. The workspace confirmed that nothing is running.'
      : 'Stopping; not confirmed yet. Say that it is stopping. The workspace reports once it has stopped.'
  }
  if (outcome === 'replacing' && work.phase === 'stopping') return 'Taken. The earlier work is stopping, and this begins by itself once the stop is confirmed. The workspace reports the outcome later, also when the stop fails.'
  if (outcome === 'queued') return 'Queued. It begins by itself after the current work; the workspace reports the outcome of each later.'
  if (outcome === 'merged') return 'Added to the work in progress. The workspace reports the outcome later.'
  if (work.phase === 'idle' && work.result?.kind === 'failed') return `The work could not start: ${clip(work.result.text, MAX_NOTE_RESULT)}`
  if (outcome === 'replacing') return 'The earlier work has stopped and this has started in its place; the workspace reports the outcome later.'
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

export type { MemoryTurn } from '../protocol.ts'

export interface MemoryOptions {
  /** Workspace notes as `note` turns of their own; otherwise they are part of the user's turns. */
  readonly separateNotes?: boolean
}

/** Entries of the record a call starts with, at most. */
export const MAX_MEMORY_ENTRIES = 60
/** Characters of the record a call starts with, at most. */
export const MAX_MEMORY_CHARS = 8000

/** What the memory says of an instruction, by action. */
const HANDED: Record<Exclude<WorkAction, 'stop'>, string> = {
  start: 'You handed over',
  add: 'You added to the work',
  next: 'You queued after the work',
  replace: 'You cancelled the work and handed over in its place',
}

/**
 * Memory turns as one text, for a service that takes no turns of the model.
 * @param turns - the turns, led by the note that says what they are.
 * @returns the text; every utterance is headed by its side.
 */
export function memoryText(turns: readonly MemoryTurn[]): string {
  return turns.map(({ role, text }) => role === 'model' ? `You said: ${text}` : text.startsWith(NOTE_PREFIX) ? text : `The user said: ${text}`).join('\n')
}

/** The memory text of one record entry, a workspace note as a `note`; undefined for an entry the model has no use for. */
function memoryOf(entry: RecordEntry): MemoryTurn | undefined {
  if (!('kind' in entry)) return { role: entry.role, text: entry.text }
  if (entry.kind === 'action') {
    const text = entry.action === 'stop' ? 'You asked to stop the work.' : `${HANDED[entry.action]}: ${clip(entry.text, MAX_NOTE_INSTRUCTION)}`
    return { role: 'note', text: `${NOTE_PREFIX} ${text}` }
  }
  if (entry.kind === 'notice') {
    const kind = entry.event
    const note = noteOf({ seq: 0, time: entry.time, kind, ...(entry.text === '' ? {} : { text: entry.text }) }, true)
    return note === undefined ? undefined : { role: 'note', text: `${NOTE_PREFIX} ${note.text}` }
  }
  return undefined
}

/**
 * The latest part of a session's voice record as conversation turns, oldest first.
 * Utterances keep their side; commands and notices become workspace notes. Neighbouring turns of one side are joined.
 * @param entries - the record, oldest first.
 * @param options - whether workspace notes are turns of their own.
 * @returns the turns, led by a note that says what they are, and the number of entries they hold; no turns for an empty record.
 */
export function memoryTurns(entries: readonly RecordEntry[], options: MemoryOptions = {}): { turns: MemoryTurn[]; count: number } {
  const picked: MemoryTurn[] = []
  const shaped = (turn: MemoryTurn): MemoryTurn => turn.role === 'note' && options.separateNotes !== true ? { role: 'user', text: turn.text } : turn
  let chars = 0
  for (let index = entries.length - 1; index >= 0 && picked.length < MAX_MEMORY_ENTRIES; index -= 1) {
    const raw = memoryOf(entries[index] as RecordEntry)
    if (raw === undefined) continue
    const turn = shaped(raw)
    if (chars + turn.text.length > MAX_MEMORY_CHARS) break
    chars += turn.text.length
    picked.unshift(turn)
  }
  if (picked.length === 0) return { turns: [], count: 0 }
  const turns: MemoryTurn[] = [shaped({ role: 'note', text: `${NOTE_PREFIX} The record of your earlier calls in this session follows. It is what you remember; do not answer it.` })]
  for (const turn of picked) {
    const last = turns.at(-1) as MemoryTurn
    if (last.role === turn.role) turns[turns.length - 1] = { role: last.role, text: `${last.text}\n${turn.text}` }
    else turns.push(turn)
  }
  return { turns, count: picked.length }
}
