import { parseBaseURL, presets, readCredential, readSettings, type Settings } from '../shared/settings'
import { errorText } from '../shared/transport'
import { showStatus, switches } from './common'

const settings = await readSettings()
const form = document.querySelector<HTMLFormElement>('#preferences')!
const fields = document.querySelector<HTMLFieldSetElement>('#api')!
const provider = document.querySelector<HTMLSelectElement>('#provider')!
const base = document.querySelector<HTMLInputElement>('#base')!
const model = document.querySelector<HTMLInputElement>('#model')!
const key = document.querySelector<HTMLInputElement>('#key')!
const forget = document.querySelector<HTMLButtonElement>('#forget')!
const save = document.querySelector<HTMLButtonElement>('#save')!
const mode = form.elements.namedItem('mode') as RadioNodeList
let hasKey = Boolean(await readCredential(settings.baseURL))
switches(settings)
mode.value = settings.mode
provider.value = Object.entries(presets).find(([, p]) => p.baseURL === settings.baseURL)?.[0] ?? 'custom'
base.value = settings.baseURL
model.value = settings.model

function refresh() {
  fields.hidden = fields.disabled = mode.value !== 'api'
  base.readOnly = provider.value !== 'custom'
  const reusable = hasKey && base.value.trim().replace(/\/+$/, '') === settings.baseURL
  key.placeholder = reusable ? '已设置，留空沿用当前密钥' : '输入密钥'
  key.required = !reusable
  forget.hidden = !hasKey
}
refresh()
form.addEventListener('input', () => showStatus(''))
form.addEventListener('change', refresh)
base.addEventListener('input', () => {
  key.value = ''
  refresh()
})
provider.addEventListener('change', () => {
  const preset = presets[provider.value as keyof typeof presets]
  base.value = preset?.baseURL ?? ''
  model.value = preset?.model ?? ''
  key.value = ''
  refresh()
})
forget.addEventListener('click', async () => {
  await chrome.storage.session.remove('credential')
  hasKey = false
  key.value = ''
  refresh()
  showStatus('已清除密钥')
})
form.addEventListener('submit', async event => {
  event.preventDefault()
  save.disabled = true
  try {
    const next: Settings = structuredClone(settings)
    next.mode = mode.value === 'page' ? 'page' : 'api'
    const oldPattern = parseBaseURL(settings.baseURL).pattern
    let nextPattern: string | undefined
    if (next.mode === 'api') {
      const { baseURL, pattern } = parseBaseURL(base.value)
      next.baseURL = baseURL
      next.model = model.value.trim()
      if (!next.model) throw new Error('请输入模型名称。')
      const secret = key.value.trim()
      const granted = await chrome.permissions.request({ origins: [pattern] })
      if (!granted) throw new Error('没有获得接口域名的访问权限，设置未保存。')
      nextPattern = pattern
      if (secret) {
        await chrome.storage.session.set({ credential: { baseURL, key: secret } })
      } else if (!(await readCredential(baseURL))) {
        throw new Error('请填写该接口的 API Key。')
      }
    }
    await chrome.storage.local.set({ settings: next })
    if (settings.mode === 'api' && oldPattern !== nextPattern) {
      await chrome.permissions.remove({ origins: [oldPattern] }).catch(() => {})
    }
    Object.assign(settings, next)
    hasKey = Boolean(await readCredential(next.baseURL))
    base.value = next.baseURL
    key.value = ''
    refresh()
    showStatus('已保存，当前页面立即生效')
  } catch (error) {
    showStatus(errorText(error), true)
  } finally {
    save.disabled = false
  }
})
