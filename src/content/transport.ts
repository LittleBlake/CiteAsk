import { sessionPath } from '../shared/sessions'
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
  const start = async (job: { prompt: string; channel: string } | { prompt: string; readOnly: true; path: string }) => {
    port.onMessage.removeListener(start)
    const { prompt } = job
    if ('readOnly' in job) {
      if (adapter.site !== 'deepseek' || location.pathname !== job.path) return
      try {
        const text = await adapter.onResponseComplete(() => {}, signal, () => true)
        const messages = adapter.getMessages()
        const user = messages.filter(m => m.role === 'user').at(-1)
        const normalize = (value: string) => value.replace(/\s+/g, '')
        // URL 和实际的提问必须同时匹配，防止重定向或用户切换会话后读错内容。
        if (location.pathname === job.path && user &&
            normalize(adapter.getTextNodes(user.element).map(t => t.data).join('')) === normalize(prompt)) {
          send(port, { type: 'done', text })
        }
      } catch { /* 原标签页仍在等待实时结果 */ }
      return
    }
    const { channel } = job
    let bound = false
    function bindSession() {
      if (bound || signal.aborted) return
      const path = sessionPath(adapter.site, location.pathname)
      if (path) {
        bound = true
        send(port, { type: 'session', path })
      }
    }
    let streaming = false
    let acknowledged = false
    let domResult: Reply | undefined
    function finishDOM(reply: Reply) {
      bindSession()
      domResult = reply
      if (!streaming && !signal.aborted) send(port, reply)
    }
    if (adapter.site === 'deepseek') {
      window.addEventListener('message', event => {
        if (event.source !== window || event.origin !== location.origin || event.data?.channel !== channel) return
        const { type, text } = event.data
        if (type === 'session' && typeof text === 'string' && !bound && sessionPath('deepseek', text)) {
          bound = true
          send(port, { type: 'session', path: text })
          return
        }
        if (type === 'request' || type === 'receiving') {
          acknowledged = true
          send(port, { type: 'status', text })
          return
        }
        if (type === 'fallback') {
          streaming = false
          if (domResult) finishDOM(domResult)
          return
        }
        if (!['update', 'done', 'error'].includes(type) || typeof text !== 'string') return
        bindSession()
        streaming = true
        send(port, { type, text })
        if (type !== 'update') cleanup()
      }, { signal })
      signal.addEventListener('abort', () => window.postMessage({ cancel: channel }, location.origin), { once: true })
      window.postMessage({ arm: channel }, location.origin)
    }
    try {
      await adapter.submitPrompt(prompt, signal)
      const deep = adapter.site === 'deepseek'
      send(port, { type: 'submitted', text: acknowledged ? '已发起请求，正在等待正文…' : '已点击发送，正在确认网页是否接收…' })
      bindSession()
      const poll = window.setInterval(() => {
        bindSession()
        if (bound) clearInterval(poll)
      }, 500)
      signal.addEventListener('abort', () => clearInterval(poll), { once: true })
      let confirmed = false
      let warned = false
      const started = Date.now()
      function accepted() {
        if (acknowledged || confirmed) return true
        if (/^\/a\/chat\/s\//.test(location.pathname) || adapter.getMessages().some(m => m.role === 'user' && m.element.textContent?.trim())) {
          confirmed = true
          send(port, { type: 'status', text: 'DeepSeek 已显示会话，正在等待正文…' })
        } else if (!warned && Date.now() - started > 5_000) {
          warned = true
          send(port, { type: 'status', text: '等待 DeepSeek 确认发送…' })
        }
        // 等待站点确认，不自动重发，以免重复提交。
        if (!confirmed && Date.now() - started > 25_000) throw new Error('DeepSeek 未确认发送，请检查网页输入框或验证提示。')
        return true
      }
      const text = await adapter.onResponseComplete(
        text => !streaming && send(port, { type: 'update', text }), signal,
        deep ? accepted : undefined,
      )
      finishDOM({ type: 'done', text })
    } catch (error) {
      finishDOM({ type: 'error', text: errorText(error) })
    }
  }
  port.onMessage.addListener(start)
}

export function requestAnswer(request: AskRequest, done: (message: Reply) => void) {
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
