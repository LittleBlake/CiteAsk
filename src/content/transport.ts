import type { SiteAdapter } from '../adapters'
import type { AskRequest } from '../shared/prompt'
import { ASK, RELAY, errorText, send, type Reply } from '../shared/transport'

/** Only the newly created background tab takes this path. */
export function runRelay(adapter: SiteAdapter) {
  const port = chrome.runtime.connect({ name: RELAY })
  const controller = new AbortController()
  const { signal } = controller
  port.onDisconnect.addListener(() => controller.abort())
  const start = async ({ prompt }: { prompt: string }) => {
    port.onMessage.removeListener(start)
    try {
      await adapter.submitPrompt(prompt, signal)
      const text = await adapter.onResponseComplete(
        text => send(port, { type: 'update', text }), signal,
      )
      send(port, { type: 'done', text })
    } catch (error) {
      if (!signal.aborted) send(port, { type: 'error', text: errorText(error) })
    }
  }
  port.onMessage.addListener(start)
}

export function requestAnswer(request: AskRequest, done: (message: Reply) => void): () => void {
  const port = chrome.runtime.connect({ name: ASK })
  let finished = false
  // MV3 can suspend an idle worker even with an open port. Limit traffic to live jobs.
  const heartbeat = window.setInterval(() => send(port, { ping: true }), 20_000)
  function end() {
    finished = true
    clearInterval(heartbeat)
    port.disconnect()
  }
  port.onDisconnect.addListener(() => {
    if (finished) return
    end()
    done({ type: 'error', text: '与扩展的连接已中断，请重试。' })
  })
  port.onMessage.addListener((message: Reply) => {
    if (finished) return
    if (message.type !== 'update') end()
    done(message)
  })
  port.postMessage(request)
  return end
}
