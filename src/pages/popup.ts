import { readSettings } from '../shared/settings'
import { showStatus, switches } from './common'

const settings = await readSettings()
document.querySelector('#mode')!.textContent = settings.mode === 'page' ? '网页模式' : 'API 模式'
switches(settings, async (site, enabled) => {
  const current = await readSettings()
  current.enabled[site] = enabled
  await chrome.storage.local.set({ settings: current })
})
document.querySelector('#settings')!.addEventListener('click', () => chrome.runtime.openOptionsPage())

const history = document.querySelector<HTMLDetailsElement>('#history')!
const records = document.querySelector<HTMLElement>('#records')!
const apply = document.querySelector<HTMLButtonElement>('#apply')!
type RecordItem = { key: string; title: string; hidden: boolean }
history.addEventListener('toggle', async () => {
  if (!history.open) return
  apply.hidden = true
  records.textContent = '正在读取侧栏…'
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const items: RecordItem[] = await chrome.tabs.sendMessage(tab.id!, 'citeask:sidebar')
    records.textContent = items.length ? '' : '请先展开网页侧栏，再打开此列表。'
    for (const item of items) {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.name = item.key
      input.checked = input.defaultChecked = item.hidden
      label.append(input, item.title)
      records.append(label)
    }
    apply.hidden = !items.length
  } catch {
    records.textContent = '请在已启用扩展的对话页面打开。'
  }
})
apply.addEventListener('click', async () => {
  const changes: Record<string, boolean> = {}
  for (const input of records.querySelectorAll('input')) {
    if (input.checked !== input.defaultChecked) changes[input.name] = input.checked
  }
  try {
    await chrome.storage.local.set(changes)
    history.open = false
    showStatus('侧栏选择已保存')
  } catch {
    showStatus('保存失败，请重试。', true)
  }
})
