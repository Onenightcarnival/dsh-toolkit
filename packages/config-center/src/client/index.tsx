/**
 * Browser-half entry for dsh-config-center: registers the dictionaries, the
 * main-sidebar MCP / Skills panels and the Settings sections (common settings,
 * environment dependencies, local logs). Ids are registered once per
 * page: a second mount (standalone package beside the integrated toolkit) adds nothing.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import { ConfigCenterApi } from './api.ts'
import { en, setRuntimeTranslate, tt, zh } from './locales.ts'
import { mountMcpPanel, mountMainPanel, type Layout } from './McpPanel.tsx'
import { SkillsPage, SkillsIcon } from './SkillsPage.tsx'
import { SettingsTab } from './SettingsTab.tsx'
import { EnvironmentPage } from './EnvironmentPage.tsx'
import { LogsPage } from './LogsPage.tsx'

const NS = 'dsh-config-center'

/** Services required before the client mounts. */
export const inject = ['slots', 'locale', 'layout']

interface Slots {
  inject(name: string, register: () => () => void): () => void
  // oxlint-disable-next-line typescript/no-explicit-any -- The slot registry accepts components of any props.
  register(options: Record<string, unknown>, component: ComponentType<any>): () => void
  entries(name: string): Array<{ options: { id?: string } }>
}

interface Locale {
  register(ns: string, dicts: unknown): () => void
  bind(ns: string): (key: string, values?: Record<string, string | number>) => string
}

export function apply(ctx: ClientContext): void {
  const { slots, locale, layout } = ctx as unknown as { slots: Slots; locale?: Locale; layout: Layout }
  ctx.effect(() => {
    try {
      return locale?.register(NS, { zh, en }) ?? (() => {})
    } catch {
      return () => {}
    }
  }, 'dsh-config-center: dictionaries')
  try {
    if (locale !== undefined) setRuntimeTranslate(locale.bind(NS))
  } catch { /* document-language fallback */ }

  const api = new ConfigCenterApi()
  slots.inject('settings.section', () => {
    if (slots.entries('settings.section').some(entry => entry.options.id === 'dsh-config-center-settings')) return () => {}
    return slots.register({ name: 'settings.section', id: 'dsh-config-center-settings', order: 110, label: () => tt('settings.title'), locale: NS, inject: () => ({ api }) }, SettingsTab)
  })
  // The log section exists only on hosts that supply a readable log.
  ctx.effect(() => {
    let active = true
    let dispose = (): void => {}
    void api.logs().then((logs) => {
      if (!active || logs.sources.length === 0) return
      dispose = slots.inject('settings.section', () => {
        if (slots.entries('settings.section').some(entry => entry.options.id === 'dsh-config-center-logs')) return () => {}
        return slots.register({ name: 'settings.section', id: 'dsh-config-center-logs', order: 130, label: () => tt('logs.title'), locale: NS, inject: () => ({ api }) }, LogsPage)
      })
    }).catch(() => { /* an unreachable route leaves the section out */ })
    return () => { active = false; dispose() }
  }, 'dsh-config-center: log section')
  slots.inject('settings.section', () => {
    if (slots.entries('settings.section').some(entry => entry.options.id === 'dsh-config-center-environment')) return () => {}
    return slots.register({ name: 'settings.section', id: 'dsh-config-center-environment', order: 120, label: () => tt('environment.title'), locale: NS, inject: () => ({ api }) }, EnvironmentPage)
  })
  ctx.effect(() => mountMcpPanel(slots, layout, api), 'dsh-config-center: MCP panel')
  ctx.effect(() => mountMainPanel(slots, layout, api, { id: 'dsh-config-center-skills', order: 56, label: () => tt('skills.title'), icon: SkillsIcon, component: SkillsPage }), 'dsh-config-center: skills panel')
}
