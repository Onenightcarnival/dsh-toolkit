/**
 * Signals: what happened when managed objects were used.
 * A use is counted; a turn the user stopped is a weak signal; a failed tool call, a problem the user noted and
 * an answer the user marked as bad are strong signals. Each entry names the object and the version in effect.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Kind } from './model.ts'

/** One use of a managed object. */
export interface Use {
  kind: Kind
  id: string
  /** Version in effect at the time. */
  version: number
  session: string
  turn: number
  /** ISO time of the use. */
  time: string
  /** The user stopped the turn. */
  stopped: boolean
}

export type SignalType = 'tool-failure' | 'problem' | 'feedback'

/** One strong signal. */
export interface Signal {
  kind: Kind
  id: string
  version: number
  type: SignalType
  time: string
  session?: string
  turn?: number
  /** Error summary or the user's sentence, clipped. */
  detail?: string
}

/** Signals of one object under its effective version. */
export interface SignalSummary {
  version: number
  uses: number
  /** Uses whose turn the user stopped. */
  stopped: number
  strong: number
  /** Strong signals since the tenth latest use; at least THRESHOLD of them mark the object. */
  recentStrong: number
  needsImprovement: boolean
  /** Comparison of the version's first uses with the last uses of the version before it, once enough uses exist. */
  observation?: { previous: number; uses: number; signals: number; previousSignals: number; worse: boolean }
}

/** Uses that define "recent" for the improvement mark. */
export const RECENT_USES = 10
/** Strong signals within the recent uses that mark an object. */
export const THRESHOLD = 3
/** Uses of a new version that are compared with the version before it. */
export const OBSERVATION_USES = 5
const MAX_DETAIL = 300

type Line = { use: Omit<Use, 'stopped'> } | { stop: { session: string; turn: number } } | { signal: Signal }

const turnKey = (session: string, turn: number) => `${session}\n${String(turn)}`

/** Append-only log under the data directory. */
export class SignalLog {
  private readonly path: string
  /** Turns of this process that used a managed object and have not ended, with the objects they used. */
  private readonly open = new Map<string, { kind: Kind; id: string; version: number }[]>()

  constructor(home: string, private readonly now: () => Date = () => new Date()) {
    this.path = join(home, 'signals.jsonl')
  }

  private append(line: Line): void {
    appendFileSync(this.path, `${JSON.stringify(line)}\n`)
  }

  private lines(): Line[] {
    if (!existsSync(this.path)) return []
    const lines: Line[] = []
    for (const raw of readFileSync(this.path, 'utf8').split('\n')) {
      if (!raw.trim()) continue
      try { lines.push(JSON.parse(raw) as Line) } catch { /* A damaged line is skipped. */ }
    }
    return lines
  }

  /** Record that a turn used a managed object. */
  use(kind: Kind, id: string, version: number, session: string, turn: number): void {
    const key = turnKey(session, turn)
    this.open.set(key, [...this.open.get(key) ?? [], { kind, id, version }])
    this.append({ use: { kind, id, version, session, turn, time: this.now().toISOString() } })
  }

  /** Objects a running turn of this process has used. */
  usedIn(session: string, turn: number): readonly { kind: Kind; id: string; version: number }[] {
    return this.open.get(turnKey(session, turn)) ?? []
  }

  /** Close a turn; a stop by the user is recorded when the turn used a managed object. */
  turnEnded(session: string, turn: number, stoppedByUser: boolean): void {
    if (!this.open.delete(turnKey(session, turn)) || !stoppedByUser) return
    this.append({ stop: { session, turn } })
  }

  /** Record a strong signal. */
  signal(signal: Omit<Signal, 'time'>): void {
    const detail = signal.detail?.replace(/\s+/g, ' ').trim().slice(0, MAX_DETAIL)
    const { detail: _detail, ...rest } = signal
    this.append({ signal: { ...rest, time: this.now().toISOString(), ...(detail ? { detail } : {}) } })
  }

  /**
   * Uses in a time window, oldest first.
   * @param since - exclusive lower bound, ISO; undefined reads from the beginning.
   * @param until - inclusive upper bound, ISO.
   */
  read(since: string | undefined, until: string): Use[] {
    const lines = this.lines()
    const stopped = new Set<string>()
    for (const line of lines) if ('stop' in line) stopped.add(turnKey(line.stop.session, line.stop.turn))
    return lines.flatMap(line => 'use' in line ? [line.use] : [])
      .filter(use => (since === undefined || use.time > since) && use.time <= until)
      .map(use => ({ ...use, stopped: stopped.has(turnKey(use.session, use.turn)) }))
  }

  /** Strong signals of one object, newest first. */
  signals(kind: Kind, id: string, limit = 20): Signal[] {
    return this.lines().flatMap(line => 'signal' in line && line.signal.kind === kind && line.signal.id === id ? [line.signal] : []).reverse().slice(0, limit)
  }

  /**
   * Signals of one object under a version.
   * @param version - the effective version.
   * @param previous - the version in effect before it, when there was one.
   */
  summary(kind: Kind, id: string, version: number, previous?: number): SignalSummary {
    const own = (entry: { kind: Kind; id: string }) => entry.kind === kind && entry.id === id
    const uses = this.read(undefined, '9999').filter(own)
    const strong = this.lines().flatMap(line => 'signal' in line && own(line.signal) ? [line.signal] : [])
    const current = uses.filter(use => use.version === version)
    const currentStrong = strong.filter(signal => signal.version === version)
    const recentFrom = current.length > RECENT_USES ? current[current.length - RECENT_USES]?.time ?? '' : ''
    const recentStrong = currentStrong.filter(signal => signal.time >= recentFrom).length
    const summary: SignalSummary = {
      version, uses: current.length, stopped: current.filter(use => use.stopped).length, strong: currentStrong.length,
      recentStrong, needsImprovement: recentStrong >= THRESHOLD,
    }
    if (previous === undefined || current.length < OBSERVATION_USES) return summary
    const before = uses.filter(use => use.version === previous).slice(-OBSERVATION_USES)
    if (before.length === 0) return summary
    const first = current.slice(0, OBSERVATION_USES)
    // Signals are compared over the same number of uses on both sides: stopped turns plus strong signals in the span of those uses.
    const count = (span: Use[], pool: Signal[], open: boolean) => {
      const from = span[0]?.time ?? '', to = open ? '9999' : span.at(-1)?.time ?? ''
      return span.filter(use => use.stopped).length + pool.filter(signal => signal.time >= from && signal.time <= to).length
    }
    const until = current[OBSERVATION_USES]?.time
    const signals = first.filter(use => use.stopped).length + currentStrong.filter(signal => until === undefined || signal.time < until).length
    const previousSignals = count(before, strong.filter(signal => signal.version === previous), false)
    return { ...summary, observation: { previous, uses: first.length, signals, previousSignals, worse: signals > previousSignals } }
  }
}
