/** Feeds session events into the signal record: uses, stopped turns, failed tool calls and answers the user rated negative. */
import type { Evolve } from './engine.ts'
import type { Kind } from './model.ts'
import type { SignalLog } from './signals.ts'

interface Used {
  kind: Kind
  id: string
  version: number
}

export interface SignalFeed {
  /** Feed one session event. */
  onEvent(session: { id: unknown }, event: { type: string; data: unknown }): void
}

export interface SignalFeedDeps {
  signals: SignalLog
  /** The opened store; undefined until it is ready. */
  store(): Evolve | undefined
  /** Managed plugin that registered a tool, when one did. */
  toolOwner(tool: string): string | undefined
}

const MAX_CALLS = 500
const MAX_MESSAGES = 1000

/**
 * Build the feed. Nothing is recorded while the store is not open or the usage record is switched off.
 * A use is one tool call of a managed plugin or one load of a managed skill. A failed call of a managed plugin's
 * tool is a strong signal for that plugin; an answer the user rated negative is one for every object its turn used,
 * once per answer.
 */
export function signalFeed(deps: SignalFeedDeps): SignalFeed {
  /** Managed object behind each running tool call, by `<session>:<call>`; bounded, oldest dropped first. */
  const calls = new Map<string, Used>()
  /** Turn of each recent answer, by `<session>:<message>`, to place feedback on an answer; bounded likewise. */
  const answers = new Map<string, number>()
  const marked = new Set<string>()
  const effective = (kind: Kind, id: string): Used | undefined => {
    const object = deps.store()?.list().find(candidate => candidate.kind === kind && candidate.id === id)
    return object && object.effective !== null ? { kind, id, version: object.effective } : undefined
  }
  return {
    onEvent(session, event) {
      const store = deps.store()
      const sessionId = String(session.id)
      const data = (event.data ?? {}) as Record<string, unknown>
      if (event.type === 'turn/end') {
        const reason = (data.reason ?? {}) as { kind?: unknown; reason?: { kind?: unknown } }
        deps.signals.turnEnded(sessionId, Number(data.turn), reason.kind === 'aborted' && reason.reason?.kind === 'user')
        return
      }
      if (store?.config.signals !== true) return
      if (event.type === 'assistant/message') {
        const id = (data.message as { id?: unknown } | undefined)?.id
        if (typeof id !== 'string') return
        answers.set(`${sessionId}:${id}`, Number(data.turn))
        if (answers.size > MAX_MESSAGES) answers.delete(answers.keys().next().value ?? '')
        return
      }
      if (event.type === 'feedback/message-put') {
        const item = (data.item ?? {}) as { messageId?: unknown; rating?: unknown; note?: unknown; category?: unknown }
        const key = `${sessionId}:${String(item.messageId)}`
        const turn = answers.get(key)
        if (item.rating !== 'negative' || turn === undefined || marked.has(key)) return
        marked.add(key)
        const detail = [typeof item.category === 'string' ? item.category : '', typeof item.note === 'string' ? item.note : ''].filter(Boolean).join(': ')
        const seen = new Set<string>()
        for (const use of deps.signals.read(undefined, '9999')) {
          if (use.session !== sessionId || use.turn !== turn || seen.has(`${use.kind}/${use.id}`)) continue
          seen.add(`${use.kind}/${use.id}`)
          deps.signals.signal({ kind: use.kind, id: use.id, version: use.version, type: 'feedback', session: sessionId, turn, detail })
        }
        return
      }
      if (event.type === 'tool/call') {
        const tool = String(data.name), turn = Number(data.turn)
        let used: Used | undefined
        if (tool === 'skill') {
          let name: unknown
          try { name = (JSON.parse(String(data.arguments)) as { name?: unknown }).name } catch { return }
          used = typeof name === 'string' ? effective('skill', name) : undefined
        } else {
          const owner = deps.toolOwner(tool)
          used = owner === undefined ? undefined : effective('plugin', owner)
          if (used) {
            calls.set(`${sessionId}:${String(data.callId)}`, used)
            if (calls.size > MAX_CALLS) calls.delete(calls.keys().next().value ?? '')
          }
        }
        if (used) deps.signals.use(used.kind, used.id, used.version, sessionId, turn)
        return
      }
      if (event.type === 'tool/result') {
        const message = (data.message ?? {}) as { toolCallId?: unknown; isError?: unknown; content?: unknown }
        const key = `${sessionId}:${String(message.toolCallId ?? data.callId)}`
        const used = calls.get(key)
        calls.delete(key)
        if (!used || message.isError !== true) return
        const error = (data.error ?? {}) as { code?: unknown; reason?: unknown }
        const text = Array.isArray(message.content)
          ? message.content.map((part: unknown) => typeof (part as { text?: unknown } | null)?.text === 'string' ? (part as { text: string }).text : '').join(' ')
          : ''
        const detail = [typeof error.code === 'string' ? error.code : '', typeof error.reason === 'string' ? error.reason : text].filter(Boolean).join(': ')
        deps.signals.signal({ ...used, type: 'tool-failure', session: sessionId, turn: Number(data.turn), detail })
      }
    },
  }
}
