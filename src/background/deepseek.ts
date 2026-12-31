// executeScript 会序列化此函数。所有依赖必须留在函数内。
export function watchDeepSeek(channel: string) {
  if (location.origin !== 'https://chat.deepseek.com') return
  const original = window.fetch
  let reader: ReadableStreamDefaultReader<string> | undefined
  function restore() {
    if (window.fetch === intercept) window.fetch = original
  }
  function stop(event: MessageEvent) {
    if (event.source !== window || event.data?.cancel !== channel) return
    restore()
    window.removeEventListener('message', stop)
    void reader?.cancel().catch(() => {})
  }
  window.addEventListener('message', stop)
  function emit(type: string, text: string) {
    window.postMessage({ channel, type, text }, location.origin)
  }
  async function observe(response: Response) {
    if (!response.ok) {
      emit('error', 'DeepSeek 请求失败（HTTP ' + response.status + '），请检查登录状态或稍后再试。')
      return
    }
    if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) return
    reader = response.clone().body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    let answer = ''
    let fragment = ''
    let path = ''
    let finished = false
    type Piece = { type?: string; content?: string }
    type Patch = { p?: string; o?: string; v?: unknown }
    function append(parts: Piece[]) {
      for (const part of parts) {
        fragment = part.type ?? ''
        path = 'fragments/-1/content'
        if (fragment === 'RESPONSE') answer += part.content ?? ''
      }
    }
    function apply({ p, o, v }: Patch) {
      if (o === 'BATCH' && Array.isArray(v)) {
        for (const change of v) apply(change)
        return
      }
      if (p) path = p.replace(/^response\//, '')
      const snapshot = v as { response?: { fragments?: Piece[] }; fragments?: Piece[] }
      const parts = snapshot?.response?.fragments ?? snapshot?.fragments
      if (Array.isArray(parts)) {
        answer = ''
        append(parts)
      } else if (path === 'fragments' && Array.isArray(v)) {
        append(v)
      } else if (typeof v === 'string') {
        if (path === 'status' && v === 'FINISHED') finished = true
        if (path === 'content' || (fragment === 'RESPONSE' && /^fragments\/-?\d+\/content$/.test(path))) {
          answer = o === 'SET' ? v : answer + v
        }
      }
    }
    try {
      while (!finished) {
        const { done, value } = await reader.read()
        buffer += value ?? ''
        const blocks = buffer.split(/\r?\n\r?\n/)
        buffer = done ? '' : blocks.pop()!
        const before = answer
        for (const block of blocks) {
          const data = block.split(/\r?\n/).filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart()).join('\n').trim()
          if (data === '[DONE]' || /^event:\s*(finish|close)\s*$/m.test(block)) finished = true
          else if (data && !/^event:\s*(ready|update_session|title|ping)\s*$/m.test(block)) {
            apply(JSON.parse(data))
          }
        }
        if (answer && answer !== before) emit('update', answer)
        if (done) break
      }
      if (finished && answer.trim()) emit('done', answer)
      else emit('fallback', '')
    } finally {
      void reader.cancel().catch(() => {})
    }
  }
  const intercept: typeof fetch = function (input, init) {
    const result = original.call(window, input, init)
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    if (url.origin === location.origin && url.pathname === '/api/v0/chat/completion') {
      restore()
      void result.then(observe).catch(() => emit('fallback', ''))
    }
    return result
  }
  window.fetch = intercept
}
