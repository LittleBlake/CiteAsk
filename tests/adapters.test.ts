import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAdapter } from '../src/adapters'

const chat = getAdapter('chatgpt.com')!
const deep = getAdapter('chat.deepseek.com')!
const controller = new AbortController()
const prompt = '第一段 <strong>不是网页标签</strong>\n第二段'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('location', new URL('https://chatgpt.com/'))
})

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('message boundaries', () => {
  it('only matches known domains', () => {
    expect(getAdapter('chatgpt.com.invalid')).toBeNull()
    expect(getAdapter('chat.openai.com')?.site).toBe('chatgpt')
  })

  it('excludes user text and controls, even when markers split the original text', () => {
    document.body.innerHTML = `
      <div data-message-author-role="user">用户</div>
      <div data-message-author-role="assistant"><p>段<span data-citeask>?</span>落<b>正文</b></p><div hidden>隐藏</div><button>复制</button></div>
      <div data-content-search-unit-key="m:0:user"><div data-user-message-bubble="true">继续</div></div>
      <div data-content-search-unit-key="m:1:assistant"><div class="markdown">完整回答</div></div>`
    const messages = chat.getMessages()
    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(chat.getMessageContainer(messages[0].element.firstChild!)).toBeNull()
    expect(chat.getMessageContainer(document.querySelector('button')!)).toBeNull()
    expect(chat.getMessageContainer(document.querySelector('.markdown')!.firstChild!)).toBe(messages[3].element)
    expect(chat.getTextNodes(messages[1].element).map(t => t.data).join('')).toBe('段落正文')
  })

  it('separates DeepSeek user bubbles, reasoning, and the final reply', () => {
    document.body.innerHTML = `
      <div class="ds-message">用户</div>
      <div class="ds-message"><div class="ds-think-content"><div class="ds-markdown">思考</div></div><div class="ds-markdown"><b>结论</b></div></div>
      <div data-role="user" class="ds-message"><div class="ds-markdown">用户粘贴的 Markdown</div></div>
      <div class="ds-message"><div class="ds-think-content"><div class="ds-markdown">还在思考</div></div></div>`
    const messages = deep.getMessages()
    expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(deep.getMessageContainer(document.querySelector('.ds-think-content .ds-markdown')!)).toBeNull()
    expect(deep.getMessageContainer(messages[2].element.firstChild!)).toBeNull()
    expect(deep.getMessageContainer(document.querySelector('b')!)).toBe(messages[1].element)
    expect(deep.getTextNodes(messages[1].element).map(t => t.data).join('')).toBe('结论')
  })
})

describe('new conversation guard', () => {
  it('fills an empty ChatGPT editor once and sends plain text', async () => {
    document.body.innerHTML = '<div id="prompt-textarea" contenteditable="true"></div><button data-testid="send-button"></button>'
    const click = vi.fn()
    document.querySelector('button')!.onclick = click
    await chat.submitPrompt(prompt, controller.signal)
    expect(document.querySelector('strong')).toBeNull()
    expect(document.querySelector('p')!.textContent).toBe(prompt.split('\n')[0])
    expect(click).toHaveBeenCalledTimes(1)
  })

  it('waits for the DeepSeek button to become available', async () => {
    vi.stubGlobal('location', new URL('https://chat.deepseek.com/a/chat'))
    document.body.innerHTML = '<textarea id="chat-input"></textarea><div role="button" aria-label="发送" aria-disabled="true"></div>'
    const button = document.querySelector('div')!
    const editor = document.querySelector('textarea')!
    const click = vi.fn()
    button.onclick = click
    editor.oninput = () => setTimeout(() => button.setAttribute('aria-disabled', 'false'), 100)
    const sent = deep.submitPrompt(prompt, controller.signal)
    await vi.advanceTimersByTimeAsync(800)
    await sent
    expect(editor.value).toEqual(prompt)
    expect(click).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['/c/current', '', ''],
    ['/', '<article data-message-author-role="assistant">旧回答</article>', ''],
    ['/', '', '原有草稿'],
  ])('preserves prior state on %s %s %s', async (path, previous, draft) => {
    location.pathname = path
    document.body.innerHTML = `${previous}<textarea id="prompt-textarea">${draft}</textarea><button data-testid="send-button"></button>`
    const click = vi.fn()
    document.querySelector('button')!.onclick = click
    await expect(chat.submitPrompt(prompt, controller.signal)).rejects.toThrow('已取消发送')
    expect(document.querySelector('textarea')!.value).toBe(draft)
    expect(click).not.toHaveBeenCalled()
  })

  it('checks the route again after input', async () => {
    document.body.innerHTML = '<textarea id="prompt-textarea"></textarea><button data-testid="send-button"></button>'
    const click = vi.fn()
    document.querySelector('button')!.onclick = click
    document.querySelector('textarea')!.oninput = () => { location.pathname = '/c/other' }
    await expect(chat.submitPrompt(prompt, controller.signal)).rejects.toThrow('已取消发送')
    expect(click).not.toHaveBeenCalled()
  })
})

describe('response observer', () => {
  it('reads streaming DeepSeek text even when an empty placeholder follows it', async () => {
    document.body.innerHTML = '<div class="ds-message"><div class="ds-markdown">你好</div></div><div class="ds-message"></div>'
    const update = vi.fn()
    const pending = deep.onResponseComplete(update, controller.signal)
    expect(update).toHaveBeenCalledWith('你好')
    document.querySelector('.ds-markdown')!.textContent += '，世界'
    await vi.advanceTimersByTimeAsync(500)
    expect(update).toHaveBeenLastCalledWith('你好，世界')
    await vi.advanceTimersByTimeAsync(5000)
    expect(await pending).toBe('你好，世界')
  })

  it('reports silent send failures before the full generation deadline', async () => {
    const pending = expect(deep.onResponseComplete(vi.fn(), controller.signal)).rejects.toThrow('未返回正文')
    await vi.advanceTimersByTimeAsync(31_000)
    await pending
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reports a DeepSeek login redirect immediately', async () => {
    vi.stubGlobal('location', new URL('https://chat.deepseek.com/sign_in'))
    await expect(deep.submitPrompt(prompt, controller.signal)).rejects.toThrow('请先登录')
  })

  it('survives DOM replacements and long pauses while streaming and returns markdown', async () => {
    document.body.innerHTML = '<button data-testid="stop-button"></button><div data-message-author-role="assistant">半句</div>'
    const update = vi.fn()
    const pending = chat.onResponseComplete(update, controller.signal)
    await vi.advanceTimersByTimeAsync(6000)
    expect(update).toHaveBeenCalledTimes(1)
    document.body.innerHTML = '<div data-message-author-role="assistant"><p>完整<strong>回答</strong></p><pre><button>复制</button><code class="language-ts">const a = 1</code></pre></div>'
    await vi.advanceTimersByTimeAsync(2000)
    const expected = '完整**回答**\n\n```ts\nconst a = 1\n```'
    expect(await pending).toBe(expected)
    expect(update).toHaveBeenLastCalledWith(expected)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('handles an already-rendered DeepSeek answer and skips thought content', async () => {
    document.body.innerHTML = '<div class="ds-message"><div class="ds-think-content">思考</div><div class="ds-markdown">回答</div></div>'
    const pending = deep.onResponseComplete(vi.fn(), controller.signal)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await pending).toBe('回答')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels safely before the first token and disconnects observers', async () => {
    const cancel = new AbortController()
    const update = vi.fn()
    const pending = chat.onResponseComplete(update, cancel.signal)
    cancel.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    document.body.innerHTML = '<div data-message-author-role="assistant">迟到的回答</div>'
    await vi.advanceTimersByTimeAsync(5000)
    expect(update).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
