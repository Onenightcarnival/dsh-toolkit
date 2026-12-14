/** One model call on the user's default model, outside any session: a system prompt and one message in, text out. */
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm'
import type { Ask } from './cases.ts'

const TIMEOUT_MS = 90_000
const MAX_TOKENS = 2000

interface DefaultModel {
  currentSelection(): { provider: string; model: string }
}

/**
 * The call, bound to the host's model services.
 * @returns undefined while the host offers no model service or no default model.
 */
export function modelAsk(ctx: Context): Ask | undefined {
  const llm = ctx.get('llm')
  const defaults = (ctx as unknown as { get(name: 'agentDefaultModel'): DefaultModel | undefined }).get('agentDefaultModel')
  if (!llm || !defaults) return undefined
  return async (system, user) => {
    const { provider, model } = defaults.currentSelection()
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    const call = await llm.prepareCall({ provider, model, maxTokens: MAX_TOKENS }, signal)
    const options: GenerateOptions = {
      ...call.config,
      messages: [createUserMessage({ content: [{ type: 'text', text: user }], source: { kind: 'user' } })],
      system,
      signal,
    }
    const assembler = new BlockAssembler()
    for await (const chunk of call.stream(options)) {
      signal.throwIfAborted()
      assembler.push(chunk)
    }
    const finish = assembler.finish
    if (finish.kind === 'error' || finish.kind === 'aborted') throw new Error(finish.failure.message)
    return assembler.blocks().map(block => block.type === 'text' ? block.text : '').join('').trim()
  }
}
