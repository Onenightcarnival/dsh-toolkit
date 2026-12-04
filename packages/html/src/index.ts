/**
 * Host: the in-place edit route, the image file route and the html-* skills.
 * Client: the HTML preview with element picking, editing and export, in ./client.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-skill'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { parseAssetRequest, storeAsset } from './asset.ts'
import { applyEdit, EditJournal, HtmlEditError, parseEditRequest } from './edit.ts'
import { isLoopbackRequest, readJsonBody, writeJson } from './http.ts'
import { HTML_ASSET_API, HTML_EDIT_API, type HtmlAssetResponse, type HtmlEditResponse, type HtmlFailure } from './protocol.ts'
import { SKILLS } from './skills.ts'

/** Stable cordis plugin name. */
export const name = 'html'

/** Services required before the route mounts; skills register when the skill registry is present. */
export const inject = ['webServer']

/** Plugin config (composition entry). */
export interface Config {
  /** Master switch (route and skills). Default true. */
  enabled?: boolean
  /** Register the html-* skills. Default true. */
  skills?: boolean
}

const SKILL_PROVIDER = 'dsh-html'
/** Request body limit: an element span as JSON, or a 4 MiB image as base64. */
const MAX_BODY_BYTES = 8 * 1024 * 1024

const MOUNTED = Symbol.for('dsh-web.mounted-plugins')

/** One active registration per package and process; disposal releases the slot. */
// oxlint-disable-next-line typescript/no-explicit-any -- Generic callable constraint; `unknown[]` rejects functions with typed parameters.
function mountOnce<T extends (...args: any[]) => unknown>(packageName: string, fn: T): T {
  return ((...args: unknown[]) => {
    const registry = globalThis as { [MOUNTED]?: Set<string> }
    const mounted = (registry[MOUNTED] ??= new Set())
    if (mounted.has(packageName)) return
    mounted.add(packageName)
    const ctx = args[0] as { effect?: (effect: () => unknown) => unknown } | undefined
    ctx?.effect?.(() => () => { mounted.delete(packageName) })
    return fn(...args)
  }) as T
}

export const apply = mountOnce('dsh-html', applyImpl)

type Rejection = (req: IncomingMessage) => number | undefined

/**
 * Run one JSON route behind the trust fence and map refusals to their status.
 * @param req - request.
 * @param res - response.
 * @param rejection - browser-session check; a status refuses the request.
 * @param run - produces the success body from the parsed request body.
 */
async function handle(req: IncomingMessage, res: ServerResponse, rejection: Rejection, run: (body: Record<string, unknown> | null) => Promise<unknown>): Promise<void> {
  const refused = refusal(req, rejection)
  if (refused !== undefined) {
    writeJson(res, refused.status, { ok: false, code: 'invalid', error: refused.error } satisfies HtmlFailure)
    return
  }
  try {
    writeJson(res, 200, await run(await readJsonBody(req, MAX_BODY_BYTES)))
  } catch (error) {
    if (!(error instanceof HtmlEditError)) throw error
    writeJson(res, EDIT_STATUS[error.code], { ok: false, code: error.code, error: error.message } satisfies HtmlFailure)
  }
}

const EDIT_STATUS: Readonly<Record<HtmlEditError['code'], number>> = { invalid: 400, conflict: 409, unreadable: 404, unwritable: 500 }

/**
 * Trust fence of the routes: loopback, browser session and method.
 * @param req - request.
 * @param rejection - browser-session check.
 * @returns the refusal status and reason, or undefined to proceed.
 */
function refusal(req: IncomingMessage, rejection: Rejection): { status: number; error: string } | undefined {
  if (!isLoopbackRequest(req)) return { status: 403, error: 'forbidden: loopback-only' }
  let status: number | undefined
  try { status = rejection(req) } catch { status = undefined }
  if (status !== undefined) return { status, error: status === 401 ? 'unauthorized: browser session required' : 'forbidden' }
  if (req.method !== 'POST') return { status: 405, error: `method not allowed: ${String(req.method)}` }
  return undefined
}

function applyImpl(ctx: Context, config?: Config): void {
  if (config?.enabled === false) return
  const rejection = (req: IncomingMessage): number | undefined => {
    const connection = (ctx as unknown as { get(name: string): { requestRejection?: (r: IncomingMessage) => number | undefined } | undefined }).get('connection')
    return connection?.requestRejection?.(req)
  }
  const journal = new EditJournal()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: HTML_EDIT_API,
    handler: (req: IncomingMessage, res: ServerResponse) =>
      handle(req, res, rejection, async (body): Promise<HtmlEditResponse> => await applyEdit(parseEditRequest(body), journal)),
  }), 'dsh-html: edit route')
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: HTML_ASSET_API,
    handler: (req: IncomingMessage, res: ServerResponse) =>
      handle(req, res, rejection, async (body): Promise<HtmlAssetResponse> => ({ ok: true, reference: await storeAsset(parseAssetRequest(body)) })),
  }), 'dsh-html: asset route')

  if (config?.skills === false) return
  ctx.inject(['skills'], (scope) => {
    for (const skill of SKILLS) {
      scope.effect(() => scope.skills.register({ ...skill, source: 'bundled', provider: SKILL_PROVIDER }), `dsh-html: skill ${skill.name}`)
    }
  })
}
