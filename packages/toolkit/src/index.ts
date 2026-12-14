/**
 * Host: child plugin mounting, the module map endpoint and the sidebar preferences endpoint.
 * Config: standalone module options; `false` disables the module.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-app-boot'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { IncomingMessage, ServerResponse } from 'node:http'
import * as memory from '../../memory/src/index.ts'
import * as rdb from '../../rdb/src/index.ts'
import * as s3 from '../../s3/src/index.ts'
import * as http from '../../http/src/index.ts'
import * as subscriptions from '../../subscriptions/src/index.ts'
import * as bridge from '../../browser-bridge/src/index.ts'
import * as browserWorkspace from '../../browser-workspace/src/index.js'
import * as configCenter from '../../config-center/src/index.ts'
import * as gateway from '../../gateway/src/index.ts'
import * as html from '../../html/src/index.ts'
import * as voice from '../../voice/src/index.ts'
import * as livechat from '../../livechat/src/index.ts'
import * as evolve from '../../evolve/src/index.ts'
import otel from '../../otel/src/index.js'
import { errorMessage, isLoopbackRequest, readJsonBody, writeJson } from '../../config-center/src/http.ts'
import { MODULES, MODULES_API, SIDEBAR_API, type Module, type ModuleMap } from './modules.ts'
import { preferences } from './preferences.ts'

export const name = 'toolkit'
export const inject = ['webServer', 'profileContext']

export interface Config {
  memory?: memory.Config | false
  rdb?: rdb.Config | false
  s3?: s3.Config | false
  http?: http.Config | false
  otel?: Record<string, unknown> | false
  browser?: bridge.Config | false
  browserWorkspace?: { executablePath?: string; autoInstall?: boolean; maxSessions?: number; idleTimeout?: number } | false
  subscriptions?: subscriptions.Config | false
  configCenter?: configCenter.Config | false
  gateway?: gateway.Config | false
  html?: html.Config | false
  voice?: voice.Config | false
  livechat?: livechat.Config | false
  evolve?: evolve.Config | false
}

const PLUGINS: Record<Module, unknown> = { memory, rdb, s3, http, otel, browser: bridge, browserWorkspace, subscriptions, configCenter, gateway, html, voice, livechat, evolve }

export function apply(ctx: Context, config: Config = {}): void {
  const mounted = Object.fromEntries(MODULES.map(m => [m, config[m] !== false])) as ModuleMap
  for (const module of MODULES) {
    if (!mounted[module]) continue
    ctx.plugin(PLUGINS[module] as Parameters<Context['plugin']>[0], config[module] ?? {})
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: MODULES_API,
    auth: 'required',
    handler: (req: IncomingMessage, res: ServerResponse) => {
      res.writeHead(req.method === 'GET' ? 200 : 405, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(req.method === 'GET' ? JSON.stringify(mounted) : '{}')
    },
  }), 'dsh-toolkit: module map')

  const prefs = preferences(ctx.profileContext.dir)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: SIDEBAR_API,
    auth: 'required',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      if (req.method !== 'GET' && req.method !== 'PUT') return writeJson(res, 405, {})
      if (req.method === 'PUT' && !isLoopbackRequest(req)) return writeJson(res, 403, {})
      try {
        if (req.method === 'GET') return writeJson(res, 200, { hidden: await prefs.hiddenSidebarPanels() })
        const hidden = (await readJsonBody(req))?.hidden
        if (!Array.isArray(hidden)) return writeJson(res, 400, { error: 'hidden must be an array' })
        writeJson(res, 200, { hidden: await prefs.saveHiddenSidebarPanels(hidden) })
      } catch (error) { writeJson(res, 400, { error: errorMessage(error) }) }
    },
  }), 'dsh-toolkit: sidebar preferences')
}
