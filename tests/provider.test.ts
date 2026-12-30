// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { parseCompletion } from '../src/background/provider'
import { buildPrompt, recentMessages, type AskRequest } from '../src/shared/prompt'
import { parseBaseURL } from '../src/shared/settings'

const request: AskRequest = {
  mode: 'page', quote: '红框中的段落', question: '为什么？',
  context: [{ role: 'user', text: '其他会话内容' }],
  turns: [{ question: '上次提问', answer: '上次回答' }],
}

describe('prompt boundaries', () => {
  it('keeps selection and local history, only sends page context in page mode', () => {
    expect(buildPrompt(request)).toContain('其他会话内容')
    const prompt = buildPrompt({ ...request, mode: 'api' })
    expect(prompt).not.toContain('其他会话内容')
    for (const text of ['上次提问', '上次回答', '红框中的段落', '为什么？']) expect(prompt).toContain(text)
  })

  it('bounds context from the recent end and rejects oversized questions', () => {
    expect(recentMessages([{ role: 'user', text: '1234' }, { role: 'assistant', text: '567' }], 5))
      .toEqual([{ role: 'user', text: '34' }, { role: 'assistant', text: '567' }])
    expect(() => buildPrompt({ ...request, question: 'x'.repeat(4001) })).toThrow('4,000')
  })

  it('normalizes base URL and asks for the specific host', () => {
    expect(parseBaseURL('https://example.org:9443/v1/')).toEqual({
      baseURL: 'https://example.org:9443/v1', pattern: 'https://example.org/*',
    })
  })

  it.each(['http://example.org', 'https://me@example.org', 'https://a.org/?key=x', 'https://a.org/v1/chat/completions', 'https://*.example.org'])(
    'rejects invalid provider address %s', url => expect(() => parseBaseURL(url)).toThrow(),
  )
})

describe('OpenAI-compatible response parser', () => {
  it('reassembles UTF-8 and CRLF across arbitrary bytes and skips reasoning deltas', async () => {
    const text = [
      ': heartbeat', 'data: {"choices":[{"delta":{"reasoning_content":"private"}}]}',
      'data: {"choices":[{"delta":{"content":"第一"}}]}',
      'data: {"choices":[{"delta":{"content":"句。"}}]}',
      'data: [DONE]',
    ].join('\r\n\r\n')
    const body = new ReadableStream({
      start(controller) {
        for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    })
    const update = vi.fn()
    expect(await parseCompletion(new Response(body), update)).toBe('第一句。')
    expect(update).toHaveBeenCalledWith('第一')
  })

  it('accepts a final finish_reason and non-streaming JSON responses', async () => {
    const plain = Response.json({ choices: [{ message: { content: '文本' } }] })
    expect(await parseCompletion(plain, vi.fn())).toBe('文本')
    const stream = new Response('data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}')
    expect(await parseCompletion(stream, vi.fn())).toBe('好')
  })

  it('reports incomplete streams and omits provider error bodies', async () => {
    const partial = new Response('data: {"choices":[{"delta":{"content":"x"}}]}\n\n')
    await expect(parseCompletion(partial, vi.fn())).rejects.toThrow('提前中断')
    const failure = new Response('secret', { status: 401 })
    await expect(parseCompletion(failure, vi.fn())).rejects.toThrow(/HTTP 401/)
    await expect(parseCompletion(failure, vi.fn())).rejects.not.toThrow(/secret/)
  })
})
