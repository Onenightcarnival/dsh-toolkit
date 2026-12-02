/** Per-tab preview state shared by the document body and its toolbar controls. */
import { useSyncExternalStore } from 'react'
import type { PreviewMode } from './bridge.ts'

/** One tab's preview state. */
export interface TabState {
  readonly mode: PreviewMode
  /** Page scripts run; undefined follows the host's interactive preview setting. */
  readonly scripts?: boolean
  /** Last reported document scroll position, restored after each reload. */
  readonly scroll?: { readonly x: number; readonly y: number }
}

const INITIAL: TabState = { mode: 'view' }

/** Tab-keyed state with change subscriptions. */
export class TabStore {
  private readonly states = new Map<string, TabState>()
  private readonly listeners = new Set<() => void>()

  /**
   * @param tab - tab id.
   * @returns the tab's state.
   */
  get(tab: string): TabState {
    return this.states.get(tab) ?? INITIAL
  }

  /**
   * Merge a change into a tab's state.
   * @param tab - tab id.
   * @param change - fields to replace.
   */
  update(tab: string, change: Partial<TabState>): void {
    this.states.set(tab, { ...this.get(tab), ...change })
    for (const listener of this.listeners) listener()
  }

  /**
   * Drop a closed tab.
   * @param tab - tab id.
   */
  forget(tab: string): void {
    if (this.states.delete(tab)) for (const listener of this.listeners) listener()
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
