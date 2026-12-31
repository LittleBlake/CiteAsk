import type { SiteAdapter } from '../adapters'
import { recentMessages } from '../shared/prompt'
import { OPTIONS, errorText } from '../shared/transport'
import type { Mode, Turn } from '../shared/types'
import { captureAnchor, insertMarker, isMarkerAt, removeMarker, repairFragments, resolveAnchor, type Anchor } from './anchor'
import { createMarker, createUI } from './ui'
import { requestAnswer } from './transport'

interface Thread {
  id: string
  anchor: Anchor
  turns: Turn[]
  created: number
  error?: string
}

export function routeKey() {
  return location.origin + (location.pathname.replace(/\/+$/, '') || '/')
}

function context(adapter: SiteAdapter) {
  return recentMessages(adapter.getMessages().slice(-12).map(({ role, element }) => ({
    role,
    text: adapter.getTextNodes(element).map(node => node.data).join(''),
  })))
}

// Each reader owns exactly one conversation and one complete cleanup path.
export function mountReader(adapter: SiteAdapter, route: string, initialMode: Mode, onNavigate: () => void) {
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  const prefix = 'citeask:v1:' + encodeURIComponent(route) + ':'
  const threads = new Map<string, Thread>()
  const markers = new Map<string, HTMLElement>()
  const jobs = new Map<string, () => void>()
  const progress = new Map<string, string>()
  const inspections = new Map<string, () => void>()
  let mode = initialMode
  let selected: Anchor | null = null
  let active: Thread | undefined
  let selectionTimer = 0
  let refreshTimer = 0
  let host: HTMLElement

  function state(thread: Thread) {
    return {
      quote: thread.anchor.quote, turns: thread.turns, mode,
      busy: jobs.has(thread.id), error: thread.error,
      progress: progress.get(thread.id),
      inspectable: inspections.has(thread.id),
    }
  }

  function paint(thread: Thread) {
    if (active === thread) ui.update(state(thread))
  }

  function save(thread: Thread) {
    const snapshot = jobs.has(thread.id) ? { ...thread, error: '上次生成已中断，可以重新生成。' } : thread
    void chrome.storage.local.set({ [prefix + thread.id]: snapshot }).catch(() => {
      thread.error = '无法保存到本机，请检查扩展存储空间。'
      paint(thread)
    })
  }

  function close() {
    active = undefined
    ui.hidePanel()
  }

  function toggle(thread: Thread) {
    if (active === thread) return close()
    const marker = markers.get(thread.id)
    if (!marker?.isConnected) return
    selected = null
    active = thread
    ui.showPanel(marker, state(thread))
  }

  function reconcile() {
    clearTimeout(refreshTimer)
    refreshTimer = 0
    if (signal.aborted) return
    if (routeKey() !== route) return onNavigate()
    if (!host.isConnected) adapter.injectAskButton(host)
    for (const marker of markers.values()) repairFragments(marker)
    const messages = threads.size ? adapter.getMessages() : []
    let number = 0
    for (const thread of threads.values()) {
      number++
      const { id, anchor } = thread
      const current = markers.get(id)
      let range = resolveAnchor(adapter, anchor, messages)
      if (current?.isConnected && range && isMarkerAt(range, current)) continue
      if (current) {
        removeMarker(current)
        markers.delete(id)
        range = resolveAnchor(adapter, anchor, messages)
      }
      if (!range) continue // The site may have virtualized the message.
      const marker = createMarker(number, () => toggle(thread))
      insertMarker(range, marker)
      markers.set(id, marker)
      if (active === thread) ui.retarget(marker)
    }
    observer.takeRecords() // Ignore only the synchronous edits made above.
  }

  function scheduleRefresh(changes: MutationRecord[]) {
    if (routeKey() !== route) return onNavigate()
    if (refreshTimer) return
    if (host.isConnected && threads.size === markers.size) {
      if (!threads.size) return
      // Skip unrelated sidebar animations and streams in other messages.
      const affected = [...markers.values()].some(marker => {
        if (!marker.isConnected) return true
        const root = adapter.getMessageContainer(marker.parentNode!)
        return !root || changes.some(change => root.contains(change.target) || change.target.contains(root))
      })
      if (!affected) return
    }
    refreshTimer = window.setTimeout(reconcile, 200)
  }

  function selectionChanged() {
    clearTimeout(selectionTimer)
    selectionTimer = window.setTimeout(() => {
      if (active || signal.aborted || routeKey() !== route) return
      const selection = document.getSelection()
      const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : null
      selected = range && captureAnchor(adapter, range)
      if (selected && range) ui.showBubble(range.cloneRange())
      else ui.hideBubble()
    }, 70)
  }

  function ask() {
    if (!selected || routeKey() !== route) return
    const range = resolveAnchor(adapter, selected)
    ui.hideBubble()
    if (!range) return
    active = { id: crypto.randomUUID(), created: Date.now(), anchor: selected, turns: [] }
    selected = null
    document.getSelection()?.removeAllRanges()
    ui.showPanel(range, state(active))
  }

  function generate(question: string, retry = false) {
    const thread = active
    if (!thread || jobs.has(thread.id) || !question.trim() || routeKey() !== route) return
    const { anchor, id, turns } = thread
    if (!turns.length) {
      if (!resolveAnchor(adapter, anchor)) {
        thread.error = '原文已变化，请重新选择。'
        return paint(thread)
      }
      threads.set(id, thread)
      reconcile()
    }
    const previous = retry ? turns.pop() : undefined
    const turn = { question, answer: '' }
    const request = {
      quote: anchor.quote, question, turns: turns.slice(-6), mode,
      context: mode === 'page' ? context(adapter) : [],
    }
    turns.push(turn)
    thread.error = undefined
    const complete = (error?: string) => {
      jobs.delete(id)
      inspections.delete(id)
      progress.delete(id)
      // A failed retry must not erase a previously successful answer.
      if (error && previous?.answer) turns[turns.length - 1] = previous
      thread.error = error
      save(thread)
      paint(thread)
    }
    try {
      if (mode === 'page') progress.set(id, '正在打开后台新对话…')
      const cancel = requestAnswer(request, ({ type, text }) => {
        if (type === 'status' || type === 'submitted') {
          if (adapter.site === 'deepseek' && type === 'submitted') inspections.set(id, cancel.inspect)
          progress.set(id, text)
          return paint(thread)
        }
        progress.delete(id)
        if (type === 'error') return complete(text)
        turn.answer = text
        if (type === 'done') complete()
        else paint(thread)
      })
      jobs.set(id, () => {
        cancel()
        complete('已停止生成。')
      })
      save(thread)
      paint(thread)
    } catch (error) {
      complete(errorText(error))
    }
  }

  async function remove() {
    const thread = active
    if (!thread || jobs.has(thread.id)) return
    try {
      await chrome.storage.local.remove(prefix + thread.id)
      if (signal.aborted) return
      if (active === thread) close()
      threads.delete(thread.id)
      // Rebuild numbering when a citation in the middle is removed.
      for (const marker of markers.values()) removeMarker(marker)
      markers.clear()
      reconcile()
    } catch {
      thread.error = '删除失败，请重试。'
      paint(thread)
    }
  }

  const ui = createUI(node => {
    host = node
    adapter.injectAskButton(node)
  }, {
    ask, close, remove,
    inspect: () => active && inspections.get(active.id)?.(),
    send: question => generate(question),
    retry: () => generate(active?.turns.at(-1)?.question ?? '', true),
    stop: () => active && jobs.get(active.id)?.(),
    settings: () => { void chrome.runtime.sendMessage(OPTIONS) },
  })
  const observer = new MutationObserver(scheduleRefresh)
  observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true })
  document.addEventListener('mouseup', selectionChanged, { signal })
  document.addEventListener('selectionchange', selectionChanged, { signal })

  async function load() {
    const local = chrome.storage.local
    const keys = typeof local.getKeys === 'function'
      ? (await local.getKeys()).filter(key => key.startsWith(prefix)) : null
    const data = await local.get(keys)
    if (signal.aborted || routeKey() !== route) return
    const records = Object.entries(data).filter(([key]) => key.startsWith(prefix))
      .map(([, value]) => value as Thread).sort((a, b) => a.created - b.created)
    for (const thread of records) threads.set(thread.id, thread)
    reconcile()
  }
  void load().catch(error => console.warn('CiteAsk 无法恢复追问', errorText(error)))

  return {
    setMode(value: Mode) {
      mode = value
      if (active) paint(active)
    },
    destroy() {
      lifecycle.abort()
      observer.disconnect()
      clearTimeout(selectionTimer)
      clearTimeout(refreshTimer)
      close()
      for (const stop of jobs.values()) stop()
      for (const marker of markers.values()) removeMarker(marker)
      ui.destroy()
    },
  }
}
