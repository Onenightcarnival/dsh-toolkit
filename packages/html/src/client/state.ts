/** Per-tab preview state shared by the document body and its toolbar controls. */
import { useSyncExternalStore } from 'react'
import type { PreviewMode } from './bridge.ts'

/** Preview width: the available width, or a device width. */
export type Viewport = 'auto' | 'desktop' | 'tablet' | 'mobile'

/** CSS pixel width of each device viewport. */
export const VIEWPORT_WIDTH: Readonly<Record<Exclude<Viewport, 'auto'>, number>> = { desktop: 1280, tablet: 768, mobile: 375 }

/** Preview scale: fit the available width, or a fixed factor. */
export type Zoom = 'fit' | 0.5 | 0.75 | 1 | 1.25 | 1.5

/** Fixed zoom factors offered. */
export const ZOOM_LEVELS: readonly Exclude<Zoom, 'fit'>[] = [0.5, 0.75, 1, 1.25, 1.5]

/** Export targets. */
export type ExportKind = 'standalone' | 'archive' | 'print'

/** Undo and redo journal ids, valid for one file text. */
export interface EditHistory {
  /** File text the ids apply to. */
  readonly text: string
  readonly undo: readonly string[]
  readonly redo: readonly string[]
}

/** One tab's preview state. */
export interface TabState {
  readonly mode: PreviewMode
  /** Page scripts run; undefined follows the host's interactive preview setting. */
  readonly scripts?: boolean
  /** Last reported document scroll position, restored after each reload. */
  readonly scroll?: { readonly x: number; readonly y: number }
  /** Whether the tweak panel is open. */
  readonly tweaks: boolean
  readonly viewport: Viewport
  readonly zoom: Zoom
  /** Node index of the element selected in style mode. */
  readonly selection?: number
  readonly history?: EditHistory
}

/** Commands the document body performs for the toolbar. */
export interface TabActions {
  undo(): void
  redo(): void
  export(kind: ExportKind): void
}

const INITIAL: TabState = { mode: 'view', tweaks: false, viewport: 'auto', zoom: 'fit' }

/** Tab-keyed state with change subscriptions. */
export class TabStore {
  private readonly states = new Map<string, TabState>()
  private readonly actions = new Map<string, TabActions>()
  private readonly listeners = new Set<() => void>()

  /**
   * @param tab - tab id.
   * @returns the tab's state.
   */
  get(tab: string): TabState {
    return this.states.get(tab) ?? INITIAL
  }

  /**
   * Merge a change into a tab's state. An `undefined` field clears that field.
   * @param tab - tab id.
   * @param change - fields to replace.
   */
  update(tab: string, change: { [Key in keyof TabState]?: TabState[Key] | undefined }): void {
    const next: Record<string, unknown> = { ...this.get(tab) }
    for (const [key, value] of Object.entries(change)) {
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    this.states.set(tab, next as unknown as TabState)
    for (const listener of this.listeners) listener()
  }

  /**
   * Drop a closed tab.
   * @param tab - tab id.
   */
  forget(tab: string): void {
    this.actions.delete(tab)
    if (this.states.delete(tab)) for (const listener of this.listeners) listener()
  }

  /**
   * Register the mounted body's commands for a tab.
   * @param tab - tab id.
   * @param actions - commands.
   * @returns the function that removes them.
   */
  provide(tab: string, actions: TabActions): () => void {
    this.actions.set(tab, actions)
    return () => { if (this.actions.get(tab) === actions) this.actions.delete(tab) }
  }

  /**
   * @param tab - tab id.
   * @returns the mounted body's commands, or undefined while no body is mounted.
   */
  commands(tab: string): TabActions | undefined {
    return this.actions.get(tab)
  }

  /**
   * @param listener - called after every change.
   * @returns the unsubscribe function.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/**
 * Subscribe a component to one tab's state.
 * @param store - shared store.
 * @param tab - tab id.
 * @returns the tab's current state.
 */
export function useTabState(store: TabStore, tab: string): TabState {
  return useSyncExternalStore(store.subscribe, () => store.get(tab))
}
