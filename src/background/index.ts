import { readSettings } from '../shared/settings'
import { buildPrompt, type AskRequest } from '../shared/prompt'
import { ASK, RELAY, READY, OPTIONS, errorText, send } from '../shared/transport'
import { askPage, getTask, siteOf } from './page'
import { compatibleApi } from './provider'

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!siteOf(sender)) return
  if (message === READY) respond(getTask(sender) ? RELAY : 'reader')
  if (message === OPTIONS) {
    void chrome.runtime.openOptionsPage()
    respond(true)
  }
})

chrome.runtime.onConnect.addListener(port => {
  const site = siteOf(port.sender)
  const windowId = port.sender?.tab?.windowId
  if (!site || windowId == null) return port.disconnect()
  if (port.name === RELAY) {
    const task = getTask(port.sender)
    if (task) task.attach(port)
    else port.disconnect()
    return
  }
  if (port.name !== ASK) return port.disconnect()
  const controller = new AbortController()
  const { signal } = controller
  let started = false
  let inspect: (() => void) | undefined
  const timeout = setTimeout(() => {
    send(port, { type: 'error', text: '等待回答超时，请确认站点登录状态或检查 API 设置。' })
    controller.abort()
    port.disconnect()
  }, 180_000)

  port.onDisconnect.addListener(() => {
    clearTimeout(timeout)
    controller.abort()
  })
  port.onMessage.addListener(async (request: AskRequest & { inspect?: boolean }) => {
    if (started) {
      if (request.inspect) inspect?.()
      return
    }
    started = true
    try {
      const settings = await readSettings()
      signal.throwIfAborted()
      if (!settings.enabled[site] || request.mode !== settings.mode) throw new Error('配置已更改，请重新发起追问。')
      const prompt = buildPrompt(request)
      const update = (text: string, type: 'submitted' | 'status' | 'update' = 'update') => send(port, { type, text })
      const answer = settings.mode === 'api'
        ? await compatibleApi.generate(settings, prompt, update, signal)
        : await askPage(site, windowId, prompt, update, signal, open => { inspect = open })
      send(port, { type: 'done', text: answer })
    } catch (error) {
      if (!signal.aborted) send(port, { type: 'error', text: errorText(error) })
    } finally {
      clearTimeout(timeout)
      port.disconnect()
    }
  })
})
