import type { SiteAdapter } from '../adapters'
import type { AskRequest } from '../shared/prompt'
import { ASK, RELAY, errorText, send, type Reply } from '../shared/transport'

/** Only the newly created background tab takes this path. */
export function runRelay(adapter: SiteAdapter) {
  const port = chrome.runtime.connect({ name: RELAY })
  const controller = new AbortController()
  const { signal } = controller
  function cleanup() {
    controller.abort()
  }
  port.onDisconnect.addListener(cleanup)
  const start = async ({ prompt, channel }: { prompt: string; channel: string }) => {
    port.onMessage.removeListener(start)
    let streaming = false
    let domResult: Reply | undefined
    function finishDOM(reply: Reply) {
      domResult = reply
      if (!streaming && !signal.aborted) send(port, reply)
    }
    if (adapter.site === 'deepseek') {
      window.addEventListener('message', event => {
        if (event.source !== window || event.origin !== location.origin || event.data?.channel !== channel) return
        const { type, text } = event.data
        if (type === 'fallback') {
          streaming = false
          if (domResult) finishDOM(domResult)
          return
        }
        if (!['update', 'done', 'error'].includes(type) || typeof text !== 'string') return
        streaming = true
        send(port, { type, text })
        if (type !== 'update') cleanup()
      }, { signal })
      signal.addEventListener('abort', () => window.postMessage({ cancel: channel }, location.origin), { once: true })
    }
    try {
      await adapter.submitPrompt(prompt, signal)
      if (!streaming) send(port, { type: 'status', text: '已点击发送，等待网页回复…' })
      const text = await adapter.onResponseComplete(
        text => !streaming && send(port, { type: 'update', text }), signal,
      )
      finishDOM({ type: 'done', text })
    } catch (error) {
      finishDOM({ type: 'error', text: errorText(error) })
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
    if (message.type === 'done' || message.type === 'error') end()
    done(message)
  })
  port.postMessage(request)
  return end
}
