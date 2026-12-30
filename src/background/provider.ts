import { parseBaseURL, readCredential, type Settings } from '../shared/settings'

export interface ApiProvider {
  generate(settings: Settings, prompt: string, update: (text: string) => void, signal: AbortSignal): Promise<string>
}

type Completion = {
  error?: unknown
  choices?: { delta?: { content?: string }; message?: { content?: string }; finish_reason?: string | null }[]
}

function choice(data: Completion) {
  if (data.error) throw new Error('接口返回错误，请检查密钥、模型与可用额度。')
  const first = data.choices?.[0]
  if (first?.finish_reason === 'length') throw new Error('回答达到模型长度上限，已保留部分内容。')
  if (first?.finish_reason === 'content_filter') throw new Error('服务商未返回完整回答。')
  return first
}

function requireAnswer(text?: string) {
  if (!text?.trim()) throw new Error('接口没有返回回答，请检查模型是否支持 Chat Completions。')
  return text
}

export async function parseCompletion(response: Response, update: (text: string) => void): Promise<string> {
  if (!response.ok) {
    throw new Error('接口请求失败（HTTP ' + response.status + '），请检查地址、密钥与额度。')
  }
  if (response.headers.get('content-type')?.includes('application/json')) {
    return requireAnswer(choice(await response.json())?.message?.content)
  }
  if (!response.body) throw new Error('接口未提供响应内容。')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let answer = ''
  let finished = false
  let lastUpdate = 0
  // 分包可落在 UTF-8 字符、CRLF、事件或 JSON 的任意位置。
  function event(block: string): boolean {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n').trim()
    if (!data) return false
    if (data === '[DONE]') return true
    let parsed: Completion
    try {
      parsed = JSON.parse(data)
    } catch {
      throw new Error('接口的流式响应不是有效的 Chat Completions 数据。')
    }
    const first = choice(parsed)
    if (first?.finish_reason) finished = true
    if (first?.delta?.content) {
      answer += first.delta.content
      if (Date.now() - lastUpdate >= 60) {
        update(answer)
        lastUpdate = Date.now()
      }
    }
    return false
  }
  try {
    while (true) {
      const { value, done } = await reader.read()
      buffer += value ?? ''
      const blocks = buffer.split(/\r?\n\r?\n/)
      buffer = done ? '' : blocks.pop()!
      for (const block of blocks) {
        if (event(block)) return requireAnswer(answer)
      }
      if (done) {
        if (!finished) throw new Error('接口响应提前中断，请重试。')
        return requireAnswer(answer)
      }
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

export const compatibleApi: ApiProvider = {
  async generate(settings, prompt, update, signal) {
    const { baseURL, pattern } = parseBaseURL(settings.baseURL)
    const key = await readCredential(baseURL)
    if (!key) throw new Error('请在设置中输入 API Key。重启浏览器后需要重新填写。')
    if (!(await chrome.permissions.contains({ origins: [pattern] }))) {
      throw new Error('缺少该接口的访问权限，请重新保存设置。')
    }
    let response: Response
    try {
      response = await fetch(baseURL + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify({ model: settings.model, messages: [{ role: 'user', content: prompt }], stream: true }),
        credentials: 'omit',
        redirect: 'error',
        signal,
      })
    } catch {
      throw new Error('无法连接 API，请检查网络及接口地址。接口不能重定向。')
    }
    return parseCompletion(response, update)
  },
}
