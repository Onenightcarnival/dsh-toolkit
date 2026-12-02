/**
 * Host: the in-place text edit route and the html-* skills.
 * Client: the HTML preview with element picking and text editing, in ./client.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-skill'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyEdit, HtmlEditError, parseEditRequest } from './edit.ts'
import { isLoopbackRequest, readJsonBody, writeJson } from './http.ts'
import { HTML_EDIT_API, MAX_EDIT_TEXT, type HtmlEditResponse } from './protocol.ts'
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
const MAX_BODY_BYTES = 4 * MAX_EDIT_TEXT + 8 * 1024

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

/**
 * Handle `POST /api/dsh-html/edit`.
 * @param req - request.
 * @param res - response.
 * @param rejection - browser-session check; a status refuses the request.
 */
async function handleEdit(req: IncomingMessage, res: ServerResponse, rejection: (req: IncomingMessage) => number | undefined): Promise<void> {
  const refused = refusal(req, rejection)
  if (refused !== undefined) {
    writeJson(res, refused.status, { ok: false, code: 'invalid', error: refused.error } satisfies HtmlEditResponse)
    return
  }
  try {
    await applyEdit(parseEditRequest(await readJsonBody(req, MAX_BODY_BYTES)))
    writeJson(res, 200, { ok: true } satisfies HtmlEditResponse)
  } catch (error) {
    if (!(error instanceof HtmlEditError)) throw error
    writeJson(res, EDIT_STATUS[error.code], { ok: false, code: error.code, error: error.message } satisfies HtmlEditResponse)
  }
}

const EDIT_STATUS: Readonly<Record<HtmlEditError['code'], number>> = { invalid: 400, conflict: 409, unreadable: 404, unwritable: 500 }

/**
 * Trust fence of the edit route: loopback, browser session and method.
 * @param req - request.
 * @param rejection - browser-session check.
 * @returns the refusal status and reason, or undefined to proceed.
 */
function refusal(req: IncomingMessage, rejection: (req: IncomingMessage) => number | undefined): { status: number; error: string } | undefined {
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
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: HTML_EDIT_API,
    handler: (req: IncomingMessage, res: ServerResponse) => handleEdit(req, res, rejection),
  }), 'dsh-html: edit route')

  if (config?.skills === false) return
  ctx.inject(['skills'], (scope) => {
    for (const skill of SKILLS) {
      scope.effect(() => scope.skills.register({ ...skill, source: 'bundled', provider: SKILL_PROVIDER }), `dsh-html: skill ${skill.name}`)
    }
  })
}
