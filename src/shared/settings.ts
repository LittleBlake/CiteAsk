import type { Mode, Site } from './types'

export interface Settings {
  enabled: Record<Site, boolean>
  mode: Mode
  baseURL: string
  model: string
}

export const sites = { chatgpt: 'ChatGPT', deepseek: 'DeepSeek' }
export const presets = {
  openai: { baseURL: 'https://api.openai.com/v1', model: 'gpt-4.1-mini' },
  deepseek: { baseURL: 'https://api.deepseek.com', model: 'deepseek-flash' },
}

export const defaults: Settings = {
  enabled: { chatgpt: true, deepseek: true },
  mode: 'page',
  ...presets.deepseek,
}

export async function readSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings') as { settings?: Settings }
  return { ...structuredClone(defaults), ...settings, mode: settings?.mode === 'api' ? 'api' : 'page' }
}

export function parseBaseURL(value: string): { baseURL: string; pattern: string } {
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    throw new Error('请填写完整的 HTTPS 接口地址。')
  }
  if (url.protocol !== 'https:' || url.hostname.includes('*') || url.username || url.password || url.search || url.hash ||
      url.href.includes('?') || url.href.includes('#') || /\/chat\/completions\/*$/.test(url.pathname)) {
    throw new Error('只需填写 HTTPS 基础地址，无需 /chat/completions、凭据或查询参数。')
  }
  return { baseURL: url.href.replace(/\/+$/, ''), pattern: 'https://' + url.hostname + '/*' }
}

export interface Credential {
  baseURL: string
  key: string
}

// 仅扩展页面和 service worker 调用。密钥与具体地址绑定，避免更改服务商时误发。
export async function readCredential(baseURL: string): Promise<string> {
  const { credential } = await chrome.storage.session.get('credential') as { credential?: Credential }
  return credential?.baseURL === baseURL ? credential.key : ''
}
