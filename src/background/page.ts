import { rememberSession, sessionPath } from '../shared/sessions'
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

export async function askPage(
  site: Site, windowId: number, prompt: string,
  update: (text: string, type?: 'submitted' | 'status') => void, signal: AbortSignal,
) {
  signal.throwIfAborted()
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false, windowId })
  const id = tab.id
  if (id == null) throw new Error('浏览器未能创建后台标签页。')
  let relay: chrome.runtime.Port | undefined
  let keep = false
  let submitted = false
  let lastUpdate = 0
  let session = ''
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let checking = false
  let historyTab: number | undefined
  let historyPort: chrome.runtime.Port | undefined
  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  const channel = crypto.randomUUID()
  let cleanup = () => {}
  try {
    signal.throwIfAborted()
    return await new Promise<string>((resolve, reject) => {
      const fail = (message: string) => reject(new Error(message))
      const loading = setTimeout(() => fail('后台网页加载超时，请检查网络与登录状态。'), 25_000)
      const removed = (tabId: number) => {
        if (tabId === historyTab) {
          tasks.delete(tabId)
          historyTab = undefined
        }
        if (tabId === id) fail('后台追问标签页已关闭。')
      }
      // 另开只读页，原来的生成连接保持运行。绝不在历史页重新提交。
      const recover = async (path: string) => {
        if (site !== 'deepseek' || !submitted || checking || keep || !/^\/a\/chat\/s\/[\w-]+\/?$/.test(path)) return
        checking = true
        const url = 'https://chat.deepseek.com' + path
        const tab = await chrome.tabs.create({ url: 'about:blank', active: false, windowId })
        const tabId = tab.id
        if (tabId == null) return
        if (!tasks.has(id) || signal.aborted) {
          await chrome.tabs.remove(tabId)
          return
        }
        historyTab = tabId
        update('正在从同一条 DeepSeek 历史会话找回回答，不会重复发送…', 'status')
        const readHistory = async () => {
          if (historyTab !== tabId || signal.aborted || !tasks.has(id)) return
          // Navigate through a blank document so even a cached SPA loads a fresh snapshot.
          if (historyPort) {
            historyPort.disconnect()
            historyPort = undefined
            await chrome.tabs.update(tabId, { url: 'about:blank' })
          }
          if (historyTab !== tabId || signal.aborted || !tasks.has(id)) return
          await chrome.tabs.update(tabId, { url: url + '#citeask-read=' + channel })
        }
        tasks.set(tabId, {
          site,
          takenOver() {
            tasks.delete(tabId)
            historyPort?.disconnect()
            historyTab = undefined
          },
          attach(port) {
            if (!port.sender?.url || new URL(port.sender.url).pathname !== path) return port.disconnect()
            historyPort?.disconnect()
            historyPort = port
            clearTimeout(refreshTimer)
            refreshTimer = setTimeout(() => {
              void readHistory().catch(() => {})
            }, 12_000)
            port.onMessage.addListener((reply: Reply) => {
              if (Date.now() - lastUpdate > 5000 && reply.type === 'done' && reply.text.trim()) resolve(reply.text)
            })
            send(port, { readOnly: true, prompt, path })
          },
        })
        await readHistory()
      }
      const onAbort = () => reject(signal.reason)
      chrome.tabs.onRemoved.addListener(removed)
      signal.addEventListener('abort', onAbort, { once: true })
      cleanup = () => {
        clearTimeout(loading)
        clearTimeout(recoveryTimer)
        clearTimeout(refreshTimer)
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
          update('正在检查后台网页和输入框…', 'status')
          port.onDisconnect.addListener(() => fail('后台网页连接中断，请确认已登录并重试。'))
          port.onMessage.addListener((reply: Reply | { type: 'session'; path: string }) => {
            if (reply.type === 'session') {
              if (session || keep || !sessionPath(site, reply.path)) return
              session = reply.path
              rememberSession(site, session)
              if (site === 'deepseek') recoveryTimer = setTimeout(() => {
                void recover(session).catch(() => update('继续等待实时回复…', 'status'))
              }, 6000)
              return
            }
            if (reply.type === 'submitted') {
              submitted = true
              update(reply.text, 'submitted')
            }
            if (reply.type === 'update') {
              lastUpdate = Date.now()
              if (site === 'deepseek' && session && !checking) {
                clearTimeout(recoveryTimer)
                recoveryTimer = setTimeout(() => { void recover(session).catch(() => {}) }, 12_000)
              }
              update(reply.text)
            }
            if (reply.type === 'status') update(reply.text, 'status')
            if (reply.type === 'done') resolve(reply.text)
            if (reply.type === 'error') fail(reply.text)
          })
          clearTimeout(loading)
          if (!signal.aborted && tasks.has(id) && !send(port, { prompt, channel })) fail('后台网页连接失败。')
        },
      })
      const url = home[site] + (site === 'deepseek' ? '#citeask=' + channel : '')
      void chrome.tabs.update(id, { url }).catch(() => fail('无法打开追问页面。'))
    })
  } finally {
    tasks.delete(id)
    cleanup()
    relay?.disconnect()
    historyPort?.disconnect()
    if (historyTab != null) {
      tasks.delete(historyTab)
      await chrome.tabs.remove(historyTab).catch(() => {})
    }
    if (!keep) await chrome.tabs.remove(id).catch(() => {})
  }
}
