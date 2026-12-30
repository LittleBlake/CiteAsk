import type { Site } from '../shared/types'
import { send, type Reply } from '../shared/transport'

const home: Record<Site, string> = {
  chatgpt: 'https://chatgpt.com/',
  deepseek: 'https://chat.deepseek.com/',
}

interface Task {
  site: Site
  attach: (port: chrome.runtime.Port) => void
  takenOver: () => void
}

// 先创建空白页，登记 tabId，再发起导航，杜绝新页面抢先握手的竞态。
const tasks = new Map<number, Task>()

export function siteOf(sender?: chrome.runtime.MessageSender): Site | undefined {
  if (sender?.frameId !== 0 || sender.tab?.id == null || !sender.url) return
  const { origin } = new URL(sender.url)
  if (origin === 'https://chatgpt.com' || origin === 'https://chat.openai.com') return 'chatgpt'
  if (origin === 'https://chat.deepseek.com') return 'deepseek'
}

export function getTask(sender?: chrome.runtime.MessageSender) {
  const task = tasks.get(sender?.tab?.id ?? -1)
  if (task && task.site === siteOf(sender)) return task
}

chrome.tabs.onActivated.addListener(({ tabId }) => tasks.get(tabId)?.takenOver())

export async function askPage(site: Site, windowId: number, prompt: string, update: (text: string) => void, signal: AbortSignal) {
  signal.throwIfAborted()
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false, windowId })
  const id = tab.id
  if (id == null) throw new Error('浏览器未能创建后台标签页。')
  let relay: chrome.runtime.Port | undefined
  let keep = false
  let cleanup = () => {}
  try {
    signal.throwIfAborted()
    return await new Promise<string>((resolve, reject) => {
      const fail = (message: string) => reject(new Error(message))
      const removed = (tabId: number) => {
        if (tabId === id) fail('后台追问标签页已关闭。')
      }
      const onAbort = () => reject(signal.reason)
      chrome.tabs.onRemoved.addListener(removed)
      signal.addEventListener('abort', onAbort, { once: true })
      cleanup = () => {
        chrome.tabs.onRemoved.removeListener(removed)
        signal.removeEventListener('abort', onAbort)
      }
      tasks.set(id, {
        site,
        takenOver() {
          keep = true
          fail('已切换至后台标签页，自动操作已停止。')
        },
        attach(port) {
          if (relay) return port.disconnect()
          relay = port
          port.onDisconnect.addListener(() => fail('后台网页连接中断，请确认已登录并重试。'))
          port.onMessage.addListener((reply: Reply) => {
            if (reply.type === 'update') update(reply.text)
            if (reply.type === 'done') resolve(reply.text)
            if (reply.type === 'error') fail(reply.text)
          })
          if (!send(port, { prompt })) fail('后台网页连接失败。')
        },
      })
      void chrome.tabs.update(id, { url: home[site] }).catch(() => fail('无法打开追问页面。'))
    })
  } finally {
    tasks.delete(id)
    cleanup()
    relay?.disconnect()
    if (!keep) await chrome.tabs.remove(id).catch(() => {})
  }
}
