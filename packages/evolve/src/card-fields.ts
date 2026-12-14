/** Fields and names of the proposal cards, shared by the host and the client. */
import { ID_PATTERN, KINDS, type Kind } from './model.ts'

export const CREATE_ACTION = 'evolve_create'
export const IMPROVE_ACTION = 'evolve_improve'
/** User action that starts the proposed work. */
export const START = 'start'
const MAX_EVIDENCE = 2000

/** Fields the skill asks the model to write in `details`. */
export interface CardDetails {
  kind: Kind
  id: string
  /** What in the conversation supports the proposal. */
  evidence?: string
}

/**
 * Validate the `details` of a card.
 * @returns the typed fields, or a failure for anything the kinds do not define.
 */
export function parseDetails(value: unknown): { success: true; data: CardDetails } | { success: false } {
  if (typeof value !== 'object' || value === null) return { success: false }
  const { kind, id, evidence } = value as Record<string, unknown>
  if (!KINDS.includes(kind as Kind) || typeof id !== 'string' || !ID_PATTERN.test(id)) return { success: false }
  if (evidence !== undefined && (typeof evidence !== 'string' || evidence.length > MAX_EVIDENCE)) return { success: false }
  return { success: true, data: { kind: kind as Kind, id, ...(typeof evidence === 'string' ? { evidence } : {}) } }
}
