/** Agent tools over the change ledger: list, check out, submit, history, roll back. */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Evolve } from './engine.ts'
import { EvolveError, ID_PATTERN, KINDS, SKILL_TEMPLATE_DESCRIPTION, fail, packageName, type Actor, type ChangeRecord, type Files, type Kind } from './model.ts'
import { readDirectory, writeDirectory } from './pack.ts'
import type { SignalLog, SignalSummary } from './signals.ts'

/** Kernel line the plugin template declares; follows the toolkit's own `engines.dsh`. */
const ENGINE = '>=0.3.0-rc.1 <0.4.0-0'

export interface ToolOptions {
  /** Working directory of the calling session; working copies must stay inside it when known. */
  cwd?: (exec: ToolRunContext) => Promise<string | undefined>
  /** Who a call acts as; a scheduled review session resolves to `review`. */
  actor?: (exec: ToolRunContext) => Actor
  /** Turn the call belongs to, when the host knows it. */
  turn?: (exec: ToolRunContext) => number | undefined
  /** Signals of managed objects; absent, listings carry none. */
  signals?: SignalLog
  /** How the host carries each effective managed plugin, by id. */
  health?: (evolve: Evolve) => Promise<Record<string, { state: string; detail?: string }>>
}

/** What a listing says about an object's signals. */
function signalBrief(summary: SignalSummary) {
  return {
    uses: summary.uses, stopped: summary.stopped, strong: summary.strong, needsImprovement: summary.needsImprovement,
    ...(summary.observation?.worse ? { worseThanVersion: summary.observation.previous } : {}),
  }
}

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const utf8 = (text: string) => ({ content: new TextEncoder().encode(text), executable: false })

const messages: Record<string, string> = {
  invalid: 'Invalid arguments. kind is "skill" or "plugin"; id is lowercase letters, digits and hyphens; reason is required.',
  missing: 'Not found. Call evolve_list for managed objects and their versions.',
  paused: 'Changes to this object are paused by the user.',
  unchanged: 'The content equals the effective version; nothing was recorded.',
  content: 'The directory cannot be recorded: it is empty, too large, or contains a symbolic link.',
  directory: 'dir must be a path inside the session working directory.',
  occupied: 'dir already holds files. Choose an empty or new directory.',
  state: 'The record is not in a state that allows this action.',
}

function skillTemplate(id: string, title: string): Files {
  return new Map([['SKILL.md', utf8(`---\nname: ${id}\ndescription: ${SKILL_TEMPLATE_DESCRIPTION}\n---\n\n# ${title}\n\n## Steps\n\n1. \n`)]])
}

function pluginTemplate(id: string): Files {
  const manifest = {
    name: packageName(id), version: '1.0.0', private: true, type: 'module',
    exports: { '.': './index.js', './package.json': './package.json' },
    files: ['index.js', 'cordis.patch.yml'],
    engines: { dsh: ENGINE },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }
  return new Map([
    ['package.json', utf8(`${JSON.stringify(manifest, null, 2)}\n`)],
    ['cordis.patch.yml', utf8(`- insert:\n    - id: dsh-evolve-${id}\n      name: '${packageName(id)}'\n`)],
    ['index.js', utf8(`export const name = '${id}'\n\nexport function apply(ctx) {}\n`)],
  ])
}

const brief = (record: ChangeRecord) => ({
  record: record.id, type: record.type, status: record.status, version: record.version, base: record.base,
  ...(record.packageVersion ? { packageVersion: record.packageVersion } : {}),
  actor: record.actor, time: record.time, reason: record.reason, gate: record.gate, ...(record.error ? { error: record.error } : {}),
})

const outcome: Record<ChangeRecord['status'], string> = {
  effective: 'The change is in effect.',
  scheduled: 'The change passed the gate and takes effect when this turn ends.',
  pending: 'The change waits for the user\'s approval on the Evolve page. Do not resubmit it.',
  rejected: 'A gate check failed and nothing changed. Fix the cause in the working copy and submit again; give up after two attempts.',
  failed: 'Applying the change failed; the previous effective version is still in use.',
  'rolled-back': 'The version is no longer in effect.',
}

/** Build the tool set. Every tool returns a JSON string with `ok`. */
export function evolveTools(source: Evolve | Promise<Evolve>, options: ToolOptions = {}) {
  async function run(action: (evolve: Evolve) => Promise<object> | object): Promise<string> {
    try {
      return JSON.stringify({ ok: true, ...await action(await source) })
    } catch (error) {
      const code = error instanceof EvolveError ? error.code : 'storage'
      const detail = error instanceof EvolveError ? error.detail : String(error)
      return JSON.stringify({ ok: false, error: { code, message: messages[code] ?? 'The change store is unavailable.', ...(detail ? { detail } : {}) } })
    }
  }
  const target = (args: { kind?: unknown; id?: unknown }): { kind: Kind; id: string } => {
    if (!KINDS.includes(args.kind as Kind) || typeof args.id !== 'string' || !ID_PATTERN.test(args.id)) fail('invalid', 'kind or id')
    return { kind: args.kind as Kind, id: args.id }
  }
  const directory = async (raw: unknown, exec: ToolRunContext): Promise<string> => {
    if (typeof raw !== 'string' || raw.trim() === '') fail('directory')
    const cwd = await options.cwd?.(exec)
    if (cwd === undefined && !isAbsolute(raw)) fail('directory')
    const dir = cwd === undefined ? resolve(raw) : resolve(cwd, raw)
    if (cwd !== undefined) {
      const inside = relative(resolve(cwd), dir)
      if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) fail('directory', cwd)
    }
    return dir
  }
  const kindParameter = { type: 'string' as const, required: true as const, enum: ['skill', 'plugin'], description: 'skill: instructions the agent reads. plugin: a package loaded into the host.' }
  const idParameter = { type: 'string' as const, required: true as const, description: 'Object id: lowercase letters, digits and hyphens. For a skill it equals the skill name.' }

  return [defineTool({
    name: 'evolve_list',
    description: 'List managed skills and plugins with their effective version, number of versions, pending changes, package name, pause state and signals: uses, turns the user stopped, strong signals, and whether the object needs improvement. A plugin the host does not load carries `host` with the reason; `incompatible` means its engines.dsh no longer admits the running kernel.',
    parameters: {},
    output,
    execute: () => run(async (evolve) => {
      const health = await options.health?.(evolve) ?? {}
      return {
        objects: evolve.list().map(object => ({
          ...object,
          ...(object.kind === 'plugin' && health[object.id] && health[object.id]?.state !== 'ok' ? { host: health[object.id] } : {}),
          ...(options.signals && object.effective !== null
            ? { signals: signalBrief(options.signals.summary(object.kind, object.id, object.effective, object.previous ?? undefined)) }
            : {}),
        })),
        gate: evolve.config.gate,
      }
    }),
  }), defineTool({
    name: 'evolve_checkout',
    description: 'Write a working copy of a managed object into dir. An existing object yields its effective version; an unknown id yields a starting template for a new object. Edit the files with the normal file tools, then call evolve_submit.',
    parameters: {
      kind: kindParameter, id: idParameter,
      dir: { type: 'string', required: true, description: 'An empty or new directory inside the working directory; a relative path resolves against it.' },
      title: { type: 'string', description: 'Display name for a new object.' },
    },
    output,
    execute: (args, exec) => run(async (evolve) => {
      const { kind, id } = target(args)
      const dir = await directory(args.dir, exec)
      if (existsSync(dir) && readdirSync(dir).length) fail('occupied', dir)
      const known = evolve.list().some(object => object.kind === kind && object.id === id)
      const current = known ? await evolve.checkout(kind, id) : undefined
      const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : id
      const files = current?.files ?? (kind === 'skill' ? skillTemplate(id, title) : pluginTemplate(id))
      writeDirectory(dir, files)
      return { dir, created: !current, version: current?.version ?? null, files: [...files.keys()] }
    }),
  }), defineTool({
    name: 'evolve_submit',
    description: 'Record the directory as one change to a managed object and run it through the gate. The whole directory becomes the new content, and the directory is deleted once the change is in effect or scheduled. A skill needs SKILL.md with frontmatter name equal to id and a description. A plugin needs package.json with name "@dsh-evolve/<id>", a version greater than the effective one, engines.dsh and dsh.bundle.patch.',
    parameters: {
      kind: kindParameter, id: idParameter,
      dir: { type: 'string', required: true, description: 'The working copy; a relative path resolves against the working directory.' },
      reason: { type: 'string', required: true, description: 'Why this change is made, in one or two sentences; quote the user when it follows a correction.' },
      title: { type: 'string', description: 'Display name, used when the object is created.' },
    },
    output,
    execute: (args, exec) => run(async (evolve) => {
      const { kind, id } = target(args)
      if (typeof args.reason !== 'string') fail('invalid', 'reason')
      const dir = await directory(args.dir, exec)
      const files = readDirectory(dir)
      const record = await evolve.submit({
        kind, id, files, reason: args.reason, title: typeof args.title === 'string' ? args.title : undefined,
        actor: options.actor?.(exec) ?? 'agent', source: `session:${exec.agent?.session.id ?? 'unknown'}`, turn: options.turn?.(exec),
      })
      // A recorded change no longer needs its working copy; one that waits or was rejected may still be edited.
      const removed = (record.status === 'effective' || record.status === 'scheduled') && await options.cwd?.(exec) !== undefined
      if (removed) rmSync(dir, { recursive: true, force: true })
      return { ...brief(record), ...(removed ? { workingCopy: 'removed' } : {}), next: outcome[record.status] }
    }),
  }), defineTool({
    name: 'evolve_history',
    description: 'Read the change records of one managed object, newest first: status, version, actor, reason and gate results.',
    parameters: { kind: kindParameter, id: idParameter, limit: { type: 'integer', description: 'Records to return, 1 to 50, default 10.' } },
    output,
    execute: args => run((evolve) => {
      const { kind, id } = target(args)
      const limit = args.limit ?? 10
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) fail('invalid', 'limit')
      const records = evolve.history(kind, id)
      return { total: records.length, records: records.slice(0, limit).map(brief) }
    }),
  }), defineTool({
    name: 'evolve_signals',
    description: 'Read the signals of one managed object under its effective version: uses, turns the user stopped, and the latest strong signals with their details (failed tool calls, problems the user noted, answers marked bad).',
    parameters: { kind: kindParameter, id: idParameter },
    output,
    execute: args => run((evolve) => {
      const { kind, id } = target(args)
      const object = evolve.list().find(candidate => candidate.kind === kind && candidate.id === id) ?? fail('missing', `${kind}/${id}`)
      if (!options.signals || object.effective === null) return { version: object.effective, uses: 0, signals: [] }
      return { ...options.signals.summary(kind, id, object.effective, object.previous ?? undefined), signals: options.signals.signals(kind, id) }
    }),
  }), defineTool({
    name: 'evolve_rollback',
    description: 'Propose making a historical version of a managed object effective again. It goes through the same gate as a change.',
    parameters: {
      kind: kindParameter, id: idParameter,
      version: { type: 'integer', required: true, description: 'Version number from evolve_history.' },
      reason: { type: 'string', required: true, description: 'Why the rollback is needed.' },
    },
    output,
    execute: (args, exec) => run(async (evolve) => {
      const { kind, id } = target(args)
      if (!Number.isSafeInteger(args.version) || typeof args.reason !== 'string' || !args.reason.trim()) fail('invalid', 'version or reason')
      const record = await evolve.rollback({
        kind, id, version: args.version, reason: args.reason,
        actor: options.actor?.(exec) ?? 'agent', source: `session:${exec.agent?.session.id ?? 'unknown'}`, turn: options.turn?.(exec),
      })
      return { ...brief(record), next: outcome[record.status] }
    }),
  })]
}

/** System prompt section registered with the tools. */
export const GUIDANCE = [
  'Managed skills and plugins are yours to improve. Each change is recorded as a version, passes a configurable gate, and can be rolled back by the user.',
  'When a managed skill or plugin was wrong or incomplete for the task at hand, or the user corrected how it works, change it yourself: evolve_checkout a working copy into a new directory inside the working directory, edit it with the normal file tools, then evolve_submit with the reason.',
  'A skill change takes effect at once. A plugin change takes effect when the turn ends, and by default waits for the user\'s approval first; tell the user it is waiting instead of resubmitting.',
  'Bump the plugin\'s package.json version on every source change. Never edit the live copies of managed objects directly, and never install a managed plugin through other tools.',
  'Change only what the evidence supports, one concern per change. A wish about the current answer alone, such as a shorter reply this time, is not a reason to change a managed object; change it when the object was wrong or the user says the correction holds from now on.',
  'An object evolve_list marks as needing improvement has gathered strong signals: read evolve_signals and its history before deciding what to change.',
  'A managed plugin whose id starts with view- is a page the user created from a personalized page card. When the user asks to change such a page, change it like any managed plugin: keep its package name, bump its version, and submit. Do not create a second page for the same purpose.',
  'Do not create a new managed object without the user asking for it or accepting a proposal.',
  'To propose a new managed object, or a change too large or uncertain to make on your own, load the skill evolve-proposals when it is listed.',
].join(' ')
