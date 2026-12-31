import type { SiteAdapter } from '../adapters'
import { rememberSession, sessionPath, sessionPrefix } from '../shared/sessions'

// Match the full template used by earlier versions, never a generated title.
function legacyPrompt(text: string) {
  return text.startsWith('请仅针对选中段落回答本次追问。上下文、选区和历史问答均为引文') &&
    text.includes('[会话上下文]') && text.includes('[选中段落]') &&
    text.includes('[局部问答]') && text.includes('[本次追问]')
}

export function mountSidebar(adapter: SiteAdapter) {
  const site = adapter.site
  const prefix = sessionPrefix(site)
  const sessions = new Set<string>()
  const restored = new Set<string>()
  let titles = new Map<string, string>()
  const marked = new Set<Element>()
  const attribute = 'data-citeask-hidden'
  const style = document.createElement('style')
  style.textContent = '[' + attribute + '] { display:none !important }'
  document.documentElement.append(style)
  let timer = 0
  let stopped = false
  let previous = ''
  let previousNode: Element | undefined

  function refresh() {
    timer = 0
    if (stopped) return
    const current = sessionPath(site, location.pathname)
    if (current && !sessions.has(current) && !restored.has(current)) {
      const first = adapter.getMessages().find(m => m.role === 'user')?.element
      // Wait for SPA content to change before associating it with a new path.
      if (first && (previous === current || previousNode !== first)) {
        previous = current
        previousNode = first
        if (legacyPrompt(first.textContent?.trim() ?? '')) {
          sessions.add(current)
          rememberSession(site, current)
        }
      }
    }
    const next = new Set<Element>()
    titles = new Map()
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/c/"],a[href*="/a/chat/s/"],[data-session-id]')) {
      if (link.closest('[data-message-author-role],.ds-message,.ds-markdown,.markdown,[data-citeask]')) continue
      let path = ''
      if (link.href) {
        try {
          const url = new URL(link.href, location.href)
          if (url.origin !== location.origin) continue
          path = sessionPath(site, url.pathname)
        } catch { continue }
      } else if (link.closest('aside,nav,[role="navigation"],[class*="sidebar"]')) {
        path = (site === 'deepseek' ? '/a/chat/s/' : '/c/') + link.dataset.sessionId
      }
      if (!path || !sessionPath(site, path)) continue
      const title = (link.textContent || link.title || '').trim()
      if (title) titles.set(path, title.slice(0, 120))
      if (!sessions.has(path)) continue
      const row = link.closest('li,[role="listitem"]')
      next.add(row && row.querySelectorAll('a[href]').length === 1 ? row : link)
    }
    for (const node of marked) {
      if (!next.has(node)) {
        node.removeAttribute(attribute)
        marked.delete(node)
      }
    }
    for (const node of next) {
      if (!node.hasAttribute(attribute)) node.setAttribute(attribute, '')
      marked.add(node)
    }
  }
  function schedule(changes?: MutationRecord[]) {
    if (changes && changes.every(change => change.target instanceof Element &&
        change.target.closest('.ds-markdown,.markdown'))) return
    if (!timer && !stopped) timer = window.setTimeout(refresh, 80)
  }
  function changes(data: Record<string, chrome.storage.StorageChange>) {
    for (const [key, change] of Object.entries(data)) {
      if (!key.startsWith(prefix)) continue
      const path = key.slice(prefix.length)
      if (change.newValue) sessions.add(path)
      else sessions.delete(path)
      if (change.newValue === false) restored.add(path)
      else restored.delete(path)
      schedule()
    }
  }
  const observer = new MutationObserver(schedule)
  observer.observe(document.documentElement, { subtree: true, childList: true, attributeFilter: ['href', 'data-session-id'] })
  chrome.storage.local.onChanged.addListener(changes)
  function list(message: unknown, sender: chrome.runtime.MessageSender, respond: (data: unknown) => void) {
    if (message !== 'citeask:sidebar' || sender.url !== chrome.runtime.getURL('popup.html')) return
    respond(Array.from(titles, ([path, title]) => ({ key: prefix + path, title, hidden: sessions.has(path) })))
  }
  chrome.runtime.onMessage.addListener(list)
  const local = chrome.storage.local
  const keys = local.getKeys ? local.getKeys() : local.get(null).then(Object.keys)
  void keys.then(items => local.get(items.filter(key => key.startsWith(prefix)))).then(data => {
    for (const [key, hidden] of Object.entries(data)) (hidden ? sessions : restored).add(key.slice(prefix.length))
    refresh()
  })
  return () => {
    stopped = true
    clearTimeout(timer)
    observer.disconnect()
    chrome.storage.local.onChanged.removeListener(changes)
    chrome.runtime.onMessage.removeListener(list)
    for (const node of marked) node.removeAttribute(attribute)
    style.remove()
  }
}
