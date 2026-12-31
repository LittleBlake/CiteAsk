import { readSettings } from '../shared/settings'
import { buildPrompt, type AskRequest } from '../shared/prompt'
import { askPage, attachFrame } from './page'
import { RELAY, ASK, OPTIONS, errorText, send } from '../shared/transport'
import type { Site } from '../shared/types'
import { compatibleApi } from './provider'

function siteOf(sender?: chrome.runtime.MessageSender): Site | undefined {
  if (sender?.frameId !== 0 || sender.tab?.id == null || !sender.url) return
  const { origin } = new URL(sender.url)
  if (origin === 'https://chatgpt.com' || origin === 'https://chat.openai.com') return 'chatgpt'
  if (origin === 'https://chat.deepseek.com') return 'deepseek'
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message !== OPTIONS || !siteOf(sender)) return
  if (!chrome.action.openPopup) return respond(false)
  void chrome.action.openPopup().then(() => respond(true), () => respond(false))
  return true
})

chrome.runtime.onConnect.addListener(port => {
  if (port.name.startsWith(RELAY)) return attachFrame(port)
  const site = siteOf(port.sender)
  if (!site || port.name !== ASK) return port.disconnect()
  const controller = new AbortController()
  const { signal } = controller
  let started = false
  const timeout = setTimeout(() => {
    send(port, { type: 'error', text: '等待回答超时，请检查登录状态或网络。' })
    controller.abort()
    port.disconnect()
  }, 180_000)

  port.onDisconnect.addListener(() => {
    clearTimeout(timeout)
    controller.abort()
  })
  port.onMessage.addListener(async (request: AskRequest) => {
    if (started) return
    started = true
    try {
      const settings = await readSettings()
      signal.throwIfAborted()
      if (!settings.enabled[site] || settings.mode !== request.mode) throw new Error('配置已更改，请重新发起追问。')
      const prompt = buildPrompt(request)
      const update = (text: string) => send(port, { type: 'update', text })
      const answer = settings.mode === 'page'
        ? await askPage(site, port, prompt, signal)
        : await compatibleApi.generate(settings, prompt, update, signal)
      send(port, { type: 'done', text: answer })
    } catch (error) {
      if (!signal.aborted) send(port, { type: 'error', text: errorText(error) })
    } finally {
      clearTimeout(timeout)
      port.disconnect()
    }
  })
})
