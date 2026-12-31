import { rememberSession, sessionPath } from '../shared/sessions'
import { RELAY, send, type Reply } from '../shared/transport'
import type { Site } from '../shared/types'

type Port = chrome.runtime.Port
const pending = new Map<string, (frame: Port) => void>()

export function attachFrame(frame: Port) {
  const attach = pending.get(frame.name.slice(RELAY.length))
  if (attach) attach(frame)
  else frame.disconnect()
}

// Each job owns one sending frame and at most one read-only snapshot.
export async function askPage(site: Site, owner: Port, prompt: string, signal: AbortSignal) {
  const origin = new URL(owner.sender!.url!).origin
  const channel = crypto.randomUUID()
  const snapshot = crypto.randomUUID()
  const ports = new Map<string, Port>()
  let loading: ReturnType<typeof setTimeout> | undefined
  let refresh: ReturnType<typeof setTimeout> | undefined
  let session = ''
  let submitted = false
  let received = false
  let onAbort = () => {}
  try {
    signal.throwIfAborted()
    return await new Promise<string>((resolve, reject) => {
      const fail = (message: string) => reject(new Error(message))
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
      loading = setTimeout(() => fail('本站未能在当前页内加载，请检查登录状态或站点嵌入限制。'), 20000)

      function scheduleRecovery(delay: number) {
        clearTimeout(refresh)
        if (site !== 'deepseek' || !submitted || !session || received) return
        refresh = setTimeout(() => {
          send(owner, { type: 'status', text: '正在从同一会话读取回答…' })
          open(snapshot, session)
          scheduleRecovery(12000)
        }, delay)
      }

      function open(id: string, path: string) {
        const readOnly = id === snapshot
        ports.get(id)?.disconnect()
        pending.set(id, frame => {
          const sender = frame.sender
          if (!sender?.frameId || sender.tab?.id !== owner.sender!.tab!.id ||
              sender.url !== origin + path) return frame.disconnect()
          pending.delete(id)
          ports.set(id, frame)
          if (readOnly) {
            frame.onMessage.addListener((reply: Reply) => {
              if (!received && reply.type === 'done' && reply.text.trim()) resolve(reply.text)
            })
            send(frame, { readOnly, prompt, path })
            return
          }
          clearTimeout(loading)
          frame.onDisconnect.addListener(() => fail('网页连接中断，请检查登录状态。'))
          frame.onMessage.addListener((reply: Reply | { type: 'session'; path: string }) => {
            if (reply.type === 'session') {
              if (session || !sessionPath(site, reply.path)) return
              session = reply.path
              rememberSession(site, session)
              scheduleRecovery(6000)
              return
            }
            if (reply.type === 'done') return resolve(reply.text)
            if (reply.type === 'error') return fail(reply.text)
            if (reply.type === 'submitted') {
              submitted = true
              scheduleRecovery(6000)
            }
            if (reply.type === 'update') {
              received = true
              clearTimeout(refresh)
            }
            send(owner, reply)
          })
          send(frame, { prompt, channel })
        })
        send(owner, { type: 'frame', id, path })
      }
      open(channel, '/')
    })
  } finally {
    clearTimeout(loading)
    clearTimeout(refresh)
    signal.removeEventListener('abort', onAbort)
    pending.delete(channel)
    pending.delete(snapshot)
    for (const port of ports.values()) port.disconnect()
  }
}
