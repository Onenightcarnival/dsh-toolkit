/**
 * The change ledger and its state machine: submit, gate, take effect, approve, reject, roll back.
 *
 * Storage under the evolve data directory:
 * - `repo/`: bare git repository holding every content.
 * - `ledger.jsonl`: append-only record and object lines; the latest line per id wins.
 * - `config.json`: gate configuration.
 */
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Applier, type ApplyResult, type PluginHost } from './apply.ts'
import { formatCheck, needsApproval, packageCheck, readManifest } from './gate.ts'
import {
  DEFAULT_CONFIG, ID_PATTERN, KINDS, fail, packageName,
  type Actor, type ChangeRecord, type CheckResult, type Config, type Files, type Kind, type ManagedObject, type ObjectVersion,
} from './model.ts'
import { readDirectory, writeDirectory } from './pack.ts'
import { Repo, changedPaths, headRef, recordRef, versionRef } from './repo.ts'

export interface Deps {
  /** The evolve data directory. */
  home: string
  host?: PluginHost
  skillsChanged?: () => void
  /**
   * Defer `run` until the turn that produced `source` has ended.
   * Absent: plugin changes take effect at once.
   */
  afterTurn?: (source: string, run: () => Promise<void>) => void
  /** The user's own skill directory; a released skill is written to `<directory>/<id>`. */
  userSkills?: string
  /** The cases check for a submitted skill and the content in effect; absent, the check is skipped. */
  cases?: (files: Files, previous: Files | undefined) => Promise<CheckResult>
  now?: () => Date
}

export interface SubmitInput {
  kind: Kind
  id: string
  files: Files
  reason: string
  /** Display name, used when the object is created. */
  title?: string
  actor: Actor
  source: string
  turn?: number
}

export interface ObjectSummary {
  kind: Kind
  id: string
  title: string
  effective: number | null
  packageVersion?: string
  /** Package name of a plugin: the one it keeps, or the one that follows from its id. */
  package?: string
  /** Version the effective one was written against. */
  previous: number | null
  versions: number
  pending: number
  paused: boolean
  /** The host runs or serves the version in effect only after it restarts. */
  restart?: true
}

export interface FileDiff {
  path: string
  change: 'added' | 'removed' | 'modified'
  /** Text before and after, for UTF-8 files up to 64 KiB. */
  before?: string
  after?: string
}

type Line = { record: ChangeRecord } | { object: Pick<ManagedObject, 'kind' | 'id' | 'title' | 'effective' | 'paused' | 'removed' | 'package'> }

const key = (kind: Kind, id: string) => `${kind}/${id}`
const TEXT_LIMIT = 64 * 1024

function text(file: { content: Uint8Array } | undefined): string | undefined {
  if (!file || file.content.length > TEXT_LIMIT) return undefined
  const decoded = Buffer.from(file.content).toString('utf8')
  return decoded.includes('�') ? undefined : decoded
}

function deepMerge(base: Config, patch: unknown): Config {
  const input = (typeof patch === 'object' && patch !== null ? patch : {}) as Record<string, unknown>
  const gate = (typeof input.gate === 'object' && input.gate !== null ? input.gate : {}) as Record<string, Record<string, unknown> | undefined>
  const review = (typeof input.review === 'object' && input.review !== null ? input.review : {}) as Record<string, unknown>
  const flag = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback
  return {
    gate: {
      skill: { cases: flag(gate.skill?.cases, base.gate.skill.cases), approval: flag(gate.skill?.approval, base.gate.skill.approval) },
      plugin: {
        packageCheck: flag(gate.plugin?.packageCheck, base.gate.plugin.packageCheck),
        cases: flag(gate.plugin?.cases, base.gate.plugin.cases),
        approval: flag(gate.plugin?.approval, base.gate.plugin.approval),
      },
    },
    scheduledChanges: input.scheduledChanges === 'approval' || input.scheduledChanges === 'gate' ? input.scheduledChanges : base.scheduledChanges,
    review: {
      enabled: flag(review.enabled, base.review.enabled),
      weekday: Number.isInteger(review.weekday) && Number(review.weekday) >= 1 && Number(review.weekday) <= 7 ? Number(review.weekday) : base.review.weekday,
      time: typeof review.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(review.time) ? review.time : base.review.time,
    },
    signals: flag(input.signals, base.signals),
    pages: flag(input.pages, base.pages),
    language: input.language === 'zh' || input.language === 'en' ? input.language : base.language,
  }
}

/** Stores being closed, by home: the next store over the same home opens after their transitions finish. */
const CLOSING = Symbol.for('dsh-evolve.closing')

function closing(): Map<string, Promise<void>> {
  const registry = globalThis as { [CLOSING]?: Map<string, Promise<void>> }
  return (registry[CLOSING] ??= new Map<string, Promise<void>>())
}

export class Evolve {
  private readonly objects = new Map<string, ManagedObject>()
  private readonly records = new Map<string, ChangeRecord>()
  /** Plugins whose version in effect the host loads at its next start; the set lasts as long as the process. */
  private readonly awaitingRestart = new Set<string>()
  private queue: Promise<unknown> = Promise.resolve()
  private settings: Config
  readonly applier: Applier

  private constructor(private readonly deps: Deps, private readonly repo: Repo) {
    this.applier = new Applier(deps.home, deps.host, deps.skillsChanged ?? (() => undefined))
    this.settings = deepMerge(DEFAULT_CONFIG, this.readJson('config.json'))
    this.replay()
  }

  /** Open the store under `deps.home`, creating it when absent. */
  static async open(deps: Deps): Promise<Evolve> {
    await closing().get(deps.home)
    mkdirSync(deps.home, { recursive: true })
    return new Evolve(deps, await Repo.open(join(deps.home, 'repo')))
  }

  /** Hand the store over: a store opened over the same home afterwards waits for the transitions still running here. */
  close(): void {
    const registry = closing()
    const drained = this.queue.then(() => undefined)
    registry.set(this.deps.home, drained)
    void drained.then(() => { if (registry.get(this.deps.home) === drained) registry.delete(this.deps.home) })
  }

  /**
   * Apply the changes still waiting for a turn to end.
   * Called after opening: the turns such changes waited for ended with the store that scheduled them.
   */
  resumeScheduled(): Promise<ChangeRecord[]> {
    const waiting = [...this.records.values()].filter(record => record.status === 'scheduled')
    return Promise.all(waiting.map(record => this.exclusive(() => this.takeEffect(record.id))))
  }

  private readJson(name: string): unknown {
    try {
      return JSON.parse(readFileSync(join(this.deps.home, name), 'utf8'))
    } catch {
      return undefined
    }
  }

  private replay(): void {
    const path = join(this.deps.home, 'ledger.jsonl')
    if (!existsSync(path)) return
    for (const raw of readFileSync(path, 'utf8').split('\n')) {
      if (!raw.trim()) continue
      let line: Line
      try { line = JSON.parse(raw) as Line } catch { continue }
      if ('record' in line) this.records.set(line.record.id, line.record)
      else this.objects.set(key(line.object.kind, line.object.id), { ...line.object, versions: [] })
    }
    for (const record of this.records.values()) {
      if (record.type !== 'change' || record.version === null) continue
      this.objects.get(key(record.kind, record.object))?.versions.push(this.versionOf({ ...record, version: record.version }))
    }
    for (const object of this.objects.values()) object.versions.sort((a, b) => a.version - b.version)
  }

  private versionOf(record: ChangeRecord & { version: number }): ObjectVersion {
    return { version: record.version, commit: record.commit, record: record.id, time: record.time, packageVersion: record.packageVersion }
  }

  private append(line: Line): void {
    appendFileSync(join(this.deps.home, 'ledger.jsonl'), `${JSON.stringify(line)}\n`)
  }

  private saveRecord(record: ChangeRecord): ChangeRecord {
    this.records.set(record.id, record)
    this.append({ record })
    return record
  }

  private saveObject(object: ManagedObject): void {
    this.objects.set(key(object.kind, object.id), object)
    this.append({ object: {
      kind: object.kind, id: object.id, title: object.title, effective: object.effective, paused: object.paused,
      ...(object.removed ? { removed: object.removed } : {}),
      ...(object.package ? { package: object.package } : {}),
    } })
  }

  /** Run state transitions one at a time. */
  private exclusive<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => undefined)
    return next
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date()
  }

  /** A managed object; one the user removed counts as missing. */
  private object(kind: Kind, id: string): ManagedObject {
    const object = this.objects.get(key(kind, id))
    return object && !object.removed ? object : fail('missing', key(kind, id))
  }

  /** Package name a plugin installs as. */
  private packageOf(object: Pick<ManagedObject, 'id' | 'package'>): string {
    return object.package ?? packageName(object.id)
  }

  private effectiveVersion(object: ManagedObject): ObjectVersion | undefined {
    return object.versions.find(version => version.version === object.effective)
  }

  get config(): Config {
    return structuredClone(this.settings)
  }

  /** Merge a partial configuration; unknown fields and wrong types keep their current value. */
  setConfig(patch: unknown): Config {
    this.settings = deepMerge(this.settings, patch)
    writeFileSync(join(this.deps.home, 'config.json'), `${JSON.stringify(this.settings, null, 2)}\n`)
    return this.config
  }

  list(): ObjectSummary[] {
    return [...this.objects.values()].filter(object => !object.removed).map(object => ({
      kind: object.kind,
      id: object.id,
      title: object.title,
      effective: object.effective,
      packageVersion: this.effectiveVersion(object)?.packageVersion,
      ...(object.kind === 'plugin' ? { package: this.packageOf(object) } : {}),
      previous: this.records.get(this.effectiveVersion(object)?.record ?? '')?.base ?? null,
      versions: object.versions.length,
      pending: [...this.records.values()].filter(r => r.kind === object.kind && r.object === object.id && r.status === 'pending').length,
      paused: object.paused,
      ...(this.awaitingRestart.has(key(object.kind, object.id)) ? { restart: true as const } : {}),
    })).sort((a, b) => key(a.kind, a.id) < key(b.kind, b.id) ? -1 : 1)
  }

  /** Records of one object, newest first. */
  history(kind: Kind, id: string): ChangeRecord[] {
    this.object(kind, id)
    return [...this.records.values()].filter(r => r.kind === kind && r.object === id).reverse()
  }

  pending(): ChangeRecord[] {
    return [...this.records.values()].filter(r => r.status === 'pending')
  }

  /** Records submitted from one origin, oldest first. */
  bySource(source: string): ChangeRecord[] {
    return [...this.records.values()].filter(r => r.source === source)
  }

  record(id: string): ChangeRecord {
    return this.records.get(id) ?? fail('missing', id)
  }

  /** Content and version number of the effective version, or undefined when the object has none. */
  async checkout(kind: Kind, id: string): Promise<{ files: Files; version: number } | undefined> {
    if (kind === 'skill') await this.reconcile()
    const current = this.effectiveVersion(this.object(kind, id))
    return current && { files: await this.repo.read(current.commit), version: current.version }
  }

  /** File-level difference between a record's content and the version it was written against. */
  async diff(recordId: string): Promise<FileDiff[]> {
    const record = this.record(recordId)
    const object = this.object(record.kind, record.object)
    const baseCommit = object.versions.find(version => version.version === record.base)?.commit
    const before = baseCommit ? await this.repo.read(baseCommit) : undefined
    const after = await this.repo.read(record.commit)
    return changedPaths(before, after).map(({ path, change }) => ({ path, change, before: text(before?.get(path)), after: text(after.get(path)) }))
  }

  /**
   * Record a change and run it through the gate.
   * @returns the record: `effective`, `scheduled`, `pending`, `rejected` (a check failed) or `failed` (applying failed).
   * @throws EvolveError `invalid` for a bad kind, id or empty reason; `paused`; `unchanged` when the content equals the effective version.
   */
  submit(input: SubmitInput): Promise<ChangeRecord> {
    return this.exclusive(async () => {
      if (!KINDS.includes(input.kind) || !ID_PATTERN.test(input.id)) fail('invalid', 'kind or id')
      if (!input.reason.trim()) fail('invalid', 'reason')
      if (input.kind === 'skill') await this.recordManualEdits(input.id)
      let existing = this.objects.get(key(input.kind, input.id))
      // An object the user removed comes back under management with its history; its numbering continues.
      if (existing?.removed) {
        existing = { ...existing, effective: null, paused: false, removed: undefined }
        this.saveObject(existing)
      }
      if (existing?.paused) fail('paused', key(input.kind, input.id))
      const base = existing ? this.effectiveVersion(existing) : undefined
      if (base && !changedPaths(await this.repo.read(base.commit), input.files).length) fail('unchanged')
      const time = this.now()
      const packageVersion = input.kind === 'plugin' ? readManifest(input.files)?.version : undefined
      const commit = await this.repo.commit(input.files, { parent: base?.commit, message: input.reason.trim(), actor: input.actor, time })
      const record: ChangeRecord = {
        id: randomUUID(), type: 'change', kind: input.kind, object: input.id, base: base?.version ?? null, version: null, commit,
        actor: input.actor, source: input.source, reason: input.reason.trim(), time: time.toISOString(), status: 'pending', gate: [],
        ...(input.turn === undefined ? {} : { turn: input.turn }),
        ...(typeof packageVersion === 'string' ? { packageVersion } : {}),
      }
      await this.repo.setRef(recordRef(input.kind, input.id, record.id), commit)
      const title = input.title?.trim()
      if (!existing) this.saveObject({ kind: input.kind, id: input.id, title: title || input.id, versions: [], effective: null, paused: false })
      // Until a version takes effect, a later submission may still name the object.
      else if (existing.effective === null && title && title !== existing.title) this.saveObject({ ...existing, title })
      record.gate = await this.runChecks(record, input.files, base)
      if (record.gate.some(check => check.outcome === 'failed')) return this.saveRecord({ ...record, status: 'rejected' })
      if (record.gate.some(check => check.outcome === 'waiting')) return this.saveRecord(record)
      return this.proceed(record)
    })
  }

  private async runChecks(record: ChangeRecord, files: Files, base: ObjectVersion | undefined): Promise<CheckResult[]> {
    const format = formatCheck(record.kind, record.object, files, base?.packageVersion, this.packageOf(this.object(record.kind, record.object)))
    const results: CheckResult[] = [format]
    if (format.outcome === 'failed') return results
    if (record.kind === 'plugin' && this.settings.gate.plugin.packageCheck) {
      const checked = await packageCheck(files)
      results.push(checked)
      if (checked.outcome === 'failed') return results
    }
    if (this.settings.gate[record.kind].cases) {
      const cases: CheckResult = record.kind === 'plugin'
        ? { check: 'cases', outcome: 'skipped', detail: 'cases apply to skills' }
        : this.deps.cases
          ? await this.deps.cases(files, base && await this.repo.read(base.commit))
          : { check: 'cases', outcome: 'skipped', detail: 'case runs are unavailable in this host' }
      results.push(cases)
      if (cases.outcome === 'failed') return results
    }
    if (needsApproval(this.settings, record.kind, record.actor, files)) results.push({ check: 'approval', outcome: 'waiting' })
    return results
  }

  /** A change that passed the gate: plugins wait for the submitting turn to end, everything else applies now. */
  private async proceed(record: ChangeRecord): Promise<ChangeRecord> {
    if (record.kind === 'plugin' && this.deps.afterTurn && record.source.startsWith('session:')) {
      const scheduled = this.saveRecord({ ...record, status: 'scheduled' })
      this.deps.afterTurn(record.source, async () => { await this.exclusive(() => this.takeEffect(scheduled.id)) })
      return scheduled
    }
    this.saveRecord(record)
    return this.takeEffect(record.id)
  }

  /** @param installed - commit of the plugin version installed now, when one is. */
  private async apply(kind: Kind, id: string, commit: string, installed?: string): Promise<ApplyResult> {
    const files = await this.repo.read(commit)
    if (kind === 'skill') return this.applier.applySkill(id, files)
    const result = await this.applier.applyPlugin(id, files, commit, this.packageOf(this.object(kind, id)), installed ? await this.repo.read(installed) : undefined)
    if (result.ok && result.restartRequired) this.awaitingRestart.add(key(kind, id))
    else if (result.ok) this.awaitingRestart.delete(key(kind, id))
    return result
  }

  /** Apply a record's content; on failure put the previous effective version back. */
  private async takeEffect(recordId: string): Promise<ChangeRecord> {
    const record = this.record(recordId)
    const object = this.object(record.kind, record.object)
    const previous = this.effectiveVersion(object)
    const result = await this.apply(record.kind, record.object, record.commit, previous?.commit)
    if (!result.ok) {
      let error = result.detail ?? 'apply failed'
      if (record.kind === 'plugin' && !result.unchanged) {
        if (previous) {
          const restored = await this.apply('plugin', object.id, previous.commit, record.commit)
          if (!restored.ok) error += ` (restore failed: ${restored.detail ?? 'unknown error'})`
        } else await this.applier.removePlugin(object.id, this.packageOf(object))
      }
      return this.saveRecord({ ...record, status: 'failed', error })
    }
    if (record.type === 'rollback') {
      const left = previous && this.records.get(previous.record)
      if (left && left.id !== record.id) this.saveRecord({ ...left, status: 'rolled-back' })
      const restored = this.records.get(object.versions.find(version => version.version === record.version)?.record ?? '')
      if (restored) this.saveRecord({ ...restored, status: 'effective' })
      object.effective = record.version
    } else {
      const version = (object.versions.at(-1)?.version ?? 0) + 1
      record.version = version
      object.versions.push(this.versionOf({ ...record, version }))
      object.effective = version
      await this.repo.setRef(versionRef(record.kind, record.object, version), record.commit)
    }
    await this.repo.setRef(headRef(record.kind, record.object), record.commit)
    this.saveObject(object)
    return this.saveRecord({ ...record, status: 'effective' })
  }

  /**
   * Approve a pending record and apply it.
   * @throws EvolveError `missing`; `state` when the record is not pending.
   */
  approve(recordId: string): Promise<ChangeRecord> {
    return this.exclusive(async () => {
      const record = this.record(recordId)
      if (record.status !== 'pending') fail('state', record.status)
      const gate = record.gate.map((check): CheckResult => check.check === 'approval' ? { check: 'approval', outcome: 'passed' } : check)
      if (record.type === 'change' && record.kind === 'plugin') {
        const current = this.effectiveVersion(this.object(record.kind, record.object))
        const format = formatCheck('plugin', record.object, await this.repo.read(record.commit), current?.packageVersion, this.packageOf(this.object(record.kind, record.object)))
        if (format.outcome === 'failed') return this.saveRecord({ ...record, gate: [format], status: 'rejected' })
      }
      this.saveRecord({ ...record, gate })
      return this.takeEffect(record.id)
    })
  }

  /**
   * Decline a pending record.
   * @param note - the user's reason, kept on the record.
   */
  reject(recordId: string, note = ''): Promise<ChangeRecord> {
    return this.exclusive(async () => {
      const record = this.record(recordId)
      if (record.status !== 'pending') fail('state', record.status)
      const gate = record.gate.map((check): CheckResult => check.check === 'approval' ? { check: 'approval', outcome: 'failed', detail: note } : check)
      return this.saveRecord({ ...record, gate, status: 'rejected', ...(note ? { error: note } : {}) })
    })
  }

  /**
   * Make a historical version effective again.
   * The user's rollback applies at once; an agent's or a review's goes through the approval rule of the gate.
   * @throws EvolveError `missing` for an unknown object or version; `unchanged` when that version is already effective.
   */
  rollback(input: { kind: Kind; id: string; version: number; actor: Actor; source: string; reason?: string; turn?: number }): Promise<ChangeRecord> {
    return this.exclusive(async () => {
      const object = this.object(input.kind, input.id)
      const target = object.versions.find(version => version.version === input.version) ?? fail('missing', `version ${String(input.version)}`)
      if (object.effective === target.version) fail('unchanged')
      const record: ChangeRecord = {
        id: randomUUID(), type: 'rollback', kind: input.kind, object: input.id, base: object.effective, version: target.version, commit: target.commit,
        actor: input.actor, source: input.source, reason: input.reason?.trim() ?? '',
        time: this.now().toISOString(), status: 'pending', gate: [],
        ...(input.turn === undefined ? {} : { turn: input.turn }),
        ...(target.packageVersion ? { packageVersion: target.packageVersion } : {}),
      }
      if (needsApproval(this.settings, input.kind, input.actor, await this.repo.read(target.commit))) {
        return this.saveRecord({ ...record, gate: [{ check: 'approval', outcome: 'waiting' }] })
      }
      this.saveRecord(record)
      return this.takeEffect(record.id)
    })
  }

  /** Pause or resume changes to one object. */
  setPaused(kind: Kind, id: string, paused: boolean): void {
    const object = this.object(kind, id)
    this.saveObject({ ...object, paused })
  }

  /**
   * Take an object out of management, on the user's instruction.
   * `release` leaves the content in use: a skill moves to the user's skill directory, a plugin stays installed.
   * `delete` removes it: the skill leaves the live directory, the plugin is uninstalled.
   * Pending changes of the object are rejected. The versions stay in the store.
   * @throws EvolveError `missing`; `occupied` when a released skill's directory already exists; `state` when no skill directory is configured.
   */
  remove(kind: Kind, id: string, mode: 'release' | 'delete'): Promise<void> {
    return this.exclusive(async () => {
      if (kind === 'skill') await this.recordManualEdits(id)
      const object = this.object(kind, id)
      const current = this.effectiveVersion(object)
      if (kind === 'skill') {
        if (mode === 'release' && current) {
          if (!this.deps.userSkills) fail('state', 'no user skill directory')
          const target = join(this.deps.userSkills, id)
          if (existsSync(target)) fail('occupied', target)
          writeDirectory(target, await this.repo.read(current.commit))
        }
        this.applier.removeSkill(id)
      } else if (mode === 'delete') {
        await this.applier.removePlugin(id, this.packageOf(object))
      }
      for (const record of this.records.values()) {
        if (record.kind === kind && record.object === id && (record.status === 'pending' || record.status === 'scheduled')) this.saveRecord({ ...record, status: 'rejected' })
      }
      await this.repo.deleteRef(headRef(kind, id))
      this.saveObject({ ...object, effective: null, removed: mode === 'release' ? 'released' : 'deleted' })
    })
  }

  /**
   * Take a package the host installed by another path under management, keeping its package name.
   * The content becomes a version in effect without being installed again. A plugin that is already managed gets a
   * new version when its installed content differs; one the user removed comes back.
   * @param input.revive - false leaves a plugin the user released as it is; a deleted one that is installed again always returns.
   * @returns the record written; undefined when nothing changed or the content is not a valid package of that name.
   */
  adoptInstalled(input: { id: string; package: string; title: string; files: Files; reason: string; revive: boolean }): Promise<ChangeRecord | undefined> {
    return this.exclusive(async () => {
      if (!ID_PATTERN.test(input.id)) return undefined
      let object = this.objects.get(key('plugin', input.id))
      if (object?.removed === 'released' && !input.revive) return undefined
      const current = object && !object.removed ? this.effectiveVersion(object) : undefined
      if (current && !changedPaths(await this.repo.read(current.commit), input.files).length) return undefined
      // The installed version is what it is: the format check runs without the rule that versions increase.
      const format = formatCheck('plugin', input.id, input.files, undefined, input.package)
      if (format.outcome !== 'passed') return undefined
      object = object
        ? { ...object, package: input.package, removed: undefined }
        : { kind: 'plugin', id: input.id, title: input.title || input.id, versions: [], effective: null, paused: false, package: input.package }
      const time = this.now()
      const commit = await this.repo.commit(input.files, { parent: current?.commit, message: input.reason, actor: 'user', time })
      const version = (object.versions.at(-1)?.version ?? 0) + 1
      const packageVersion = readManifest(input.files)?.version
      const record: ChangeRecord = {
        id: randomUUID(), type: 'change', kind: 'plugin', object: input.id, base: current?.version ?? null, version, commit,
        actor: 'user', source: 'host', reason: input.reason, time: time.toISOString(), status: 'effective', gate: [format],
        ...(typeof packageVersion === 'string' ? { packageVersion } : {}),
      }
      await this.repo.setRef(recordRef('plugin', input.id, record.id), commit)
      await this.repo.setRef(versionRef('plugin', input.id, version), commit)
      await this.repo.setRef(headRef('plugin', input.id), commit)
      object.versions.push(this.versionOf({ ...record, version }))
      object.effective = version
      this.saveObject(object)
      return this.saveRecord(record)
    })
  }

  /**
   * Note that a managed plugin was uninstalled by another path: it leaves management as deleted.
   * @param name - package name that was removed.
   * @returns whether a managed plugin carried that name.
   */
  uninstalled(name: string): Promise<boolean> {
    return this.exclusive(async () => {
      const object = [...this.objects.values()].find(candidate => candidate.kind === 'plugin' && !candidate.removed && this.packageOf(candidate) === name)
      if (!object) return false
      for (const record of this.records.values()) {
        if (record.kind === 'plugin' && record.object === object.id && (record.status === 'pending' || record.status === 'scheduled')) this.saveRecord({ ...record, status: 'rejected' })
      }
      await this.repo.deleteRef(headRef('plugin', object.id))
      this.saveObject({ ...object, effective: null, removed: 'deleted' })
      return true
    })
  }

  /**
   * Record edits the user made by hand to live skills: each becomes a version in effect, attributed to the user.
   * A live skill that no longer passes the format check is left as it is and recorded once it passes again.
   * @returns the records written.
   */
  reconcile(): Promise<ChangeRecord[]> {
    return this.exclusive(async () => {
      const written: ChangeRecord[] = []
      for (const object of [...this.objects.values()]) {
        if (object.kind !== 'skill' || object.removed) continue
        const record = await this.recordManualEdits(object.id)
        if (record) written.push(record)
      }
      return written
    })
  }

  /** The body of {@link reconcile} for one skill; runs inside a transition. */
  private async recordManualEdits(id: string): Promise<ChangeRecord | undefined> {
    const object = this.objects.get(key('skill', id))
    const current = object && !object.removed ? this.effectiveVersion(object) : undefined
    if (!object || !current) return undefined
    const directory = join(this.applier.skillRoot, id)
    let live: Files
    try { live = readDirectory(directory) } catch { return undefined }
    if (!changedPaths(await this.repo.read(current.commit), live).length) return undefined
    const format = formatCheck('skill', id, live)
    if (format.outcome !== 'passed') return undefined
    const time = this.now()
    const commit = await this.repo.commit(live, { parent: current.commit, message: 'manual edit', actor: 'user', time })
    const version = (object.versions.at(-1)?.version ?? 0) + 1
    const record: ChangeRecord = {
      id: randomUUID(), type: 'change', kind: 'skill', object: id, base: current.version, version, commit,
      actor: 'user', source: 'manual', reason: '', time: time.toISOString(), status: 'effective', gate: [format],
    }
    await this.repo.setRef(recordRef('skill', id, record.id), commit)
    await this.repo.setRef(versionRef('skill', id, version), commit)
    await this.repo.setRef(headRef('skill', id), commit)
    object.versions.push(this.versionOf({ ...record, version }))
    object.effective = version
    this.saveObject(object)
    return this.saveRecord(record)
  }
}
