import { mountSidebar } from './sidebar'
import { getAdapter, type SiteAdapter } from '../adapters'
import { READY, RELAY } from '../shared/transport'
import { readSettings, defaults, type Settings } from '../shared/settings'
import { mountReader, routeKey } from './reader'
import { runRelay } from './transport'

async function start(adapter: SiteAdapter) {
  const role = await chrome.runtime.sendMessage(READY)
  if (role === RELAY) return runRelay(adapter)
  if (role !== 'reader') return
  let settings = await readSettings()
  let reader: ReturnType<typeof mountReader> | undefined
  let route = ''
  let removeSidebar: (() => void) | undefined
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  function refresh() {
    if (!chrome.runtime.id) return teardown()
    const next = routeKey()
    if (reader && (route !== next || !settings.enabled[adapter.site])) {
      reader.destroy()
      reader = undefined
    }
    if (!settings.enabled[adapter.site]) {
      removeSidebar?.()
      removeSidebar = undefined
    }
    route = next
    if (settings.enabled[adapter.site]) {
      removeSidebar ??= mountSidebar(adapter)
      reader ??= mountReader(adapter, route, settings.mode, refresh)
      reader.setMode(settings.mode)
    }
  }
  function onChange(changes: Record<string, chrome.storage.StorageChange>) {
    if (!changes.settings) return
    settings = (changes.settings.newValue as Settings | undefined) ?? defaults
    refresh()
  }
  function teardown() {
    lifecycle.abort()
    removeSidebar?.()
    clearInterval(timer)
    chrome.storage.onChanged.removeListener(onChange)
    reader?.destroy()
    reader = undefined
  }

  chrome.storage.onChanged.addListener(onChange)
  window.addEventListener('popstate', refresh, { signal })
  window.addEventListener('pagehide', event => {
    teardown()
    if (event.persisted) {
      window.addEventListener('pageshow', () => { void start(adapter) }, { once: true })
    }
  }, { signal, once: true })
  // Isolated worlds cannot reliably patch the page's history.pushState.
  const timer = window.setInterval(() => {
    if (!chrome.runtime.id || route !== routeKey()) refresh()
  }, 750)
  refresh()
}

const adapter = getAdapter(location.hostname)
if (adapter) void start(adapter).catch(error => console.warn('CiteAsk 启动失败', error))
