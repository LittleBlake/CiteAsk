import { sites, type Settings } from '../shared/settings'
import type { Site } from '../shared/types'
import './styles.css'

export function showStatus(message: string, failed = false) {
  const status = document.querySelector<HTMLElement>('[role="status"]')!
  status.classList.toggle('error', failed)
  status.textContent = message
}

export function switches(settings: Settings, onToggle?: (site: Site, enabled: boolean) => Promise<void>) {
  const container = document.querySelector('#sites')!
  for (const site of Object.keys(sites) as Site[]) {
    const row = document.createElement('label')
    const toggle = document.createElement('input')
    toggle.type = 'checkbox'
    toggle.setAttribute('role', 'switch')
    toggle.checked = settings.enabled[site]
    toggle.addEventListener('change', async () => {
      toggle.disabled = true
      try {
        await onToggle?.(site, toggle.checked)
        settings.enabled[site] = toggle.checked
      } catch {
        toggle.checked = settings.enabled[site]
        showStatus('未能保存站点开关，请重试。', true)
      } finally {
        toggle.disabled = false
      }
    })
    row.append(sites[site], toggle)
    container.append(row)
  }
}
