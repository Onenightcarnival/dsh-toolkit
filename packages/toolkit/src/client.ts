/**
 * Client: module panels selected by the host's module map, persistence of
 * the shell sidebar's panel pins, and the settings nav icons of toolkit
 * sections (`settings.section.icon`, keyed by section id).
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import * as memory from '../../memory/src/client/index.tsx'
import * as rdb from '../../rdb/src/client/index.tsx'
import * as s3 from '../../s3/src/client/index.tsx'
import * as http from '../../http/src/client/index.tsx'
import * as subscriptions from '../../subscriptions/src/client/index.tsx'
import * as bridge from '../../browser-bridge/src/client/index.js'
import * as browserWorkspace from '../../browser-workspace/src/client.jsx'
import * as configCenter from '../../config-center/src/client/index.tsx'
import * as gateway from '../../gateway/src/client/index.tsx'
import * as html from '../../html/src/client/index.tsx'
import * as voice from '../../voice/src/client/index.tsx'
import * as livechat from '../../livechat/src/client/index.tsx'
import * as evolve from '../../evolve/src/client/index.tsx'
import { clientFor as otelClient } from '../../otel/src/client/index.jsx'
import { MODULES, MODULES_API, type Module, type ModuleMap } from './modules.ts'
import { createSidebarStore, loadSidebarPreferences } from './client/sidebar.ts'
import { SECTION_ICONS } from './client/section-icons.tsx'
import { persistPanelPins, type PinSlots } from './client/pins.ts'

export const inject = ['slots', 'remote']

const PLUGINS: Record<Module, unknown> = {
  memory: { name: 'memory-client', ...memory },
  rdb: { name: 'rdb-client', ...rdb },
  s3: { name: 's3-client', ...s3 },
  http: { name: 'http-client', ...http },
  otel: otelClient('@onenightcarnival/dsh-toolkit'),
  browser: { name: 'bridge-browser-client', ...bridge },
  browserWorkspace: { name: 'browser-workspace-client', ...browserWorkspace },
  subscriptions: { name: 'subscriptions-client', ...subscriptions },
  configCenter: { name: 'config-center-client', ...configCenter },
  gateway: { name: 'gateway-client', ...gateway },
  html: { name: 'html-client', ...html },
  voice: { name: 'voice-client', ...voice },
  livechat: { name: 'livechat-client', ...livechat },
  evolve: { name: 'evolve-client', ...evolve },
}

type Slots = PinSlots & {
  inject(name: string, register: () => () => void): () => void
  // oxlint-disable-next-line typescript/no-explicit-any -- The slot registry accepts components of any props.
  register(options: Record<string, unknown>, component: ComponentType<any>): () => void
}

async function mountedModules(): Promise<ModuleMap> {
  const response = await fetch(MODULES_API, { credentials: 'same-origin' })
  if (!response.ok) throw new Error(`${MODULES_API}: HTTP ${String(response.status)}`)
  return await response.json() as ModuleMap
}

export async function apply(ctx: Context): Promise<void> {
  const { slots } = ctx as unknown as { slots: Slots }
  const [mounted, hidden] = await Promise.all([
    mountedModules(),
    loadSidebarPreferences().then(value => value.hidden, (error: unknown) => {
      console.warn('[dsh-toolkit] sidebar preferences:', error)
      return [] as string[]
    }),
  ])
  const store = createSidebarStore(hidden)

  for (const module of MODULES) {
    if (!mounted[module]) continue
    ctx.plugin(PLUGINS[module] as Parameters<Context['plugin']>[0])
  }

  ctx.effect(() => persistPanelPins(slots, store), 'dsh-toolkit: sidebar pins')
  for (const module of ['otel', 'configCenter', 'voice', 'livechat', 'evolve'] as const) {
    if (!mounted[module]) continue
    for (const { id, icon } of SECTION_ICONS[module]) {
      ctx.effect(() => slots.inject('settings.section.icon', () => slots.register({ name: 'settings.section.icon', id }, icon)), `dsh-toolkit: settings icon ${id}`)
    }
  }
}
