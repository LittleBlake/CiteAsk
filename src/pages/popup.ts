import { readSettings } from '../shared/settings'
import { switches } from './common'

const settings = await readSettings()
document.querySelector('#mode')!.textContent = settings.mode === 'page' ? '网页模式' : 'API 模式'
switches(settings, async (site, enabled) => {
  const current = await readSettings()
  current.enabled[site] = enabled
  await chrome.storage.local.set({ settings: current })
})
document.querySelector('#settings')!.addEventListener('click', () => chrome.runtime.openOptionsPage())
