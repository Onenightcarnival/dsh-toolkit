/** Usage record: which turn of which session loaded a managed skill, and whether the user stopped that turn. */
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Kind } from './model.ts'

/** One use of a managed object. */
export interface Use {
  kind: Kind
  id: string
  session: string
  turn: number
  /** ISO time of the use. */
  time: string
  /** The user stopped the turn. */
  stopped: boolean
}

type Line = { use: Omit<Use, 'stopped'> } | { stop: { session: string; turn: number } }

const turnKey = (session: string, turn: number) => `${session}\n${String(turn)}`

/** Append-only log under the data directory. */
export class UsageLog {
  private readonly path: string
  /** Turns of this process that used a managed object and have not ended. */
  private readonly open = new Set<string>()

  constructor(home: string, private readonly now: () => Date = () => new Date()) {
    this.path = join(home, 'usage.jsonl')
  }

  private append(line: Line): void {
    appendFileSync(this.path, `${JSON.stringify(line)}\n`)
  }

  /** Record that a turn used a managed object. */
  use(kind: Kind, id: string, session: string, turn: number): void {
    this.open.add(turnKey(session, turn))
    this.append({ use: { kind, id, session, turn, time: this.now().toISOString() } })
  }

  /** Close a turn; a stop by the user is recorded when the turn used a managed object. */
  turnEnded(session: string, turn: number, stoppedByUser: boolean): void {
    if (!this.open.delete(turnKey(session, turn)) || !stoppedByUser) return
    this.append({ stop: { session, turn } })
  }

  /**
   * Uses in a time window, oldest first.
   * @param since - exclusive lower bound, ISO; undefined reads from the beginning.
   * @param until - inclusive upper bound, ISO.
   */
  read(since: string | undefined, until: string): Use[] {
    if (!existsSync(this.path)) return []
    const uses: Use[] = []
    const stopped = new Set<string>()
    for (const raw of readFileSync(this.path, 'utf8').split('\n')) {
      if (!raw.trim()) continue
      let line: Line
      try { line = JSON.parse(raw) as Line } catch { continue }
      if ('stop' in line) stopped.add(turnKey(line.stop.session, line.stop.turn))
      else uses.push({ ...line.use, stopped: false })
    }
    return uses
      .filter(use => (since === undefined || use.time > since) && use.time <= until)
      .map(use => ({ ...use, stopped: stopped.has(turnKey(use.session, use.turn)) }))
  }
}
