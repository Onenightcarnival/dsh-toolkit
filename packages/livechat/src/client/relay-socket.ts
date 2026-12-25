import type { LIVE_COMPUTER_SOCKET_API, LIVE_SCREEN_SOCKET_API, LIVE_DOUBAO_SOCKET_API, LIVE_QWEN_LIVE_SOCKET_API, LIVE_QWEN_SOCKET_API } from '../protocol.ts'

type RelayPath = typeof LIVE_COMPUTER_SOCKET_API | typeof LIVE_SCREEN_SOCKET_API | typeof LIVE_DOUBAO_SOCKET_API | typeof LIVE_QWEN_SOCKET_API | typeof LIVE_QWEN_LIVE_SOCKET_API

interface StreamHost {
  readonly __DSH_TRANSPORT__?: { readonly streamBaseUrl?: string }
}

/** Desktop serves documents under dsh-app: and streams through the host's loopback origin. */
export function relayUrl(path: RelayPath, base = (globalThis as StreamHost).__DSH_TRANSPORT__?.streamBaseUrl ?? document.baseURI): string {
  const url = new URL(path, base)
  if (url.protocol === 'https:') url.protocol = 'wss:'
  else if (url.protocol === 'http:') url.protocol = 'ws:'
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') throw new Error('DSH WebSocket host unavailable')
  return url.href
}
