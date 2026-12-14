/** Shared vocabulary of the evolve plugin: managed objects, change records, gate checks and configuration. */

/** A managed object is a skill (read by the agent) or a plugin package (loaded into the host process). */
export type Kind = 'skill' | 'plugin'
export const KINDS: readonly Kind[] = ['skill', 'plugin']

/** Who made a change: the session agent, a scheduled review run, or the user. */
export type Actor = 'agent' | 'review' | 'user'

export type RecordType = 'change' | 'rollback'

/**
 * - `pending`: recorded, waiting for human approval.
 * - `scheduled`: passed the gate, takes effect when the submitting turn ends.
 * - `effective`: applied; for a change, its version exists.
 * - `rejected`: declined by the user or by an automatic check.
 * - `failed`: applying it failed; the previous effective version stays.
 * - `rolled-back`: was effective until the user rolled back to another version.
 */
export type Status = 'pending' | 'scheduled' | 'effective' | 'rejected' | 'failed' | 'rolled-back'

export type CheckId = 'format' | 'packageCheck' | 'cases' | 'approval'
export type CheckOutcome = 'passed' | 'failed' | 'skipped' | 'waiting'

export interface CheckResult {
  check: CheckId
  outcome: CheckOutcome
  detail?: string
}

/** One ledger record: a submitted change or a rollback. */
export interface ChangeRecord {
  id: string
  type: RecordType
  kind: Kind
  object: string
  /** Effective version when the record was created; null for a new object. */
  base: number | null
  /** Version the record produced (change) or restored (rollback); null until a change takes effect. */
  version: number | null
  /** Git commit holding the complete content. */
  commit: string
  actor: Actor
  /** Origin: `session:<id>`, `schedule`, or `ui`. */
  source: string
  /** Turn of the session that submitted the record, when known. */
  turn?: number
  reason: string
  time: string
  status: Status
  gate: CheckResult[]
  error?: string
  /** `version` of package.json, plugins only. */
  packageVersion?: string
}

export interface ObjectVersion {
  version: number
  commit: string
  record: string
  time: string
  packageVersion?: string
}

export interface ManagedObject {
  kind: Kind
  id: string
  title: string
  versions: ObjectVersion[]
  /** Version in use; null before the first change takes effect. */
  effective: number | null
  paused: boolean
  /** Package name of a plugin that keeps the name it was installed under; absent, the name follows from the id. */
  package?: string
  /** Set once the user took the object out of management: `released` left its content in use, `deleted` removed it. */
  removed?: 'released' | 'deleted'
}

export interface GateConfig {
  skill: { cases: boolean; approval: boolean }
  plugin: { packageCheck: boolean; cases: boolean; approval: boolean }
}

export interface Config {
  gate: GateConfig
  /** Changes submitted by a scheduled review: follow the gate, or always wait for approval. */
  scheduledChanges: 'gate' | 'approval'
  review: ReviewConfig
  /** Record which sessions used managed objects; the scheduled review reads the record. */
  signals: boolean
  /** Take pages the kernel creates from its personalized page cards under management once they are installed. */
  pages: boolean
  /** Language of the names this plugin writes into the host, such as the title of the review task; the client reports the interface language. */
  language: 'zh' | 'en'
}

/** The scheduled review: one run a week, in the host's time zone. */
export interface ReviewConfig {
  enabled: boolean
  /** ISO weekday, 1 = Monday to 7 = Sunday. */
  weekday: number
  /** Local time, `HH:mm`. */
  time: string
}

export const DEFAULT_CONFIG: Config = {
  gate: {
    skill: { cases: false, approval: false },
    plugin: { packageCheck: true, cases: false, approval: true },
  },
  scheduledChanges: 'gate',
  review: { enabled: true, weekday: 1, time: '09:00' },
  signals: true,
  pages: true,
  language: 'en',
}

/** Complete content of one version: POSIX relative path to bytes. */
export type Files = Map<string, { content: Uint8Array; executable: boolean }>

/** npm scope of plugins created through the evolve plugin. */
export const PLUGIN_SCOPE = '@dsh-evolve'
export const packageName = (id: string) => `${PLUGIN_SCOPE}/${id}`
/** Scope of the pages the kernel creates from its personalized page cards. */
export const PAGE_PREFIX = '@dsh-local/view-'

/** Description line of the skill template; a skill still carrying it is not accepted. */
export const SKILL_TEMPLATE_DESCRIPTION = 'One sentence: what this skill does and when to use it.'

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
export const MAX_FILES = 400
export const MAX_FILE_BYTES = 1024 * 1024
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024

export const API = '/api/dsh-evolve'

/** A refusal with a stable code; `detail` is for the caller, not for display. */
export class EvolveError extends Error {
  constructor(readonly code: string, readonly detail = '') {
    super(detail ? `${code}: ${detail}` : code)
    this.name = 'EvolveError'
  }
}

export function fail(code: string, detail = ''): never {
  throw new EvolveError(code, detail)
}
