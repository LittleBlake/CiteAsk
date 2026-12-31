import type { Site } from '../shared/types'
import { markdown } from './text'

const stop = [
  '[data-testid="stop-button"]', '[data-testid="fruitjuice-stop-button"]',
  '[aria-label="Stop" i]', '[aria-label^="Stop generating" i]', '[aria-label^="Stop streaming" i]', '[aria-label^="停止"]',
  '.result-streaming', '[data-is-streaming="true"]',
].join(', ')
const send = [
  '[data-testid="send-button"]', '[data-testid="fruitjuice-send-button"]',
  '[aria-label="Send" i]', '[aria-label="Send prompt" i]', '[aria-label="Send message" i]',
  '[aria-label="发送"]', '[aria-label="发送消息"]', '[aria-label="发送提示"]',
].join(', ')

function visible(element: HTMLElement): boolean {
  if (element.closest('[hidden], [aria-hidden="true"], [inert]')) return false
  const css = getComputedStyle(element)
  return css.display !== 'none' && css.visibility !== 'hidden'
}

function enabled(element: HTMLElement): boolean {
  return !element.matches(':disabled, [aria-disabled="true"], [readonly]') && visible(element)
}

function generating() {
  return Array.from(document.querySelectorAll<HTMLElement>(stop)).some(visible)
}

// Batch token mutations. The slower timer also checks quiet periods and input
// value changes (which do not necessarily produce mutation records).
function waitUntil<T>(
  sample: () => T | null, signal: AbortSignal, timeoutMs: number, timeoutError: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    let pending: number | undefined
    const observer = new MutationObserver(() => {
      pending ??= window.setTimeout(check, 90)
    })
    const timeout = window.setTimeout(() => fail(new Error(timeoutError)), timeoutMs)
    const interval = window.setInterval(check, 500)
    const abort = () => fail(signal.reason)
    function clean() {
      observer.disconnect()
      window.clearTimeout(pending)
      window.clearInterval(interval)
      window.clearTimeout(timeout)
      signal.removeEventListener('abort', abort)
    }
    function fail(error: unknown) {
      clean()
      reject(error)
    }
    function check() {
      window.clearTimeout(pending)
      pending = undefined
      try {
        const result = sample()
        if (result !== null) {
          clean()
          resolve(result)
        }
      } catch (error) {
        fail(error)
      }
    }
    signal.addEventListener('abort', abort, { once: true })
    observer.observe(document.body, {
      subtree: true, characterData: true, childList: true, attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'aria-label', 'data-testid', 'data-is-streaming'],
    })
    check()
  })
}

function readInput(editor: HTMLElement) {
  if (editor instanceof HTMLTextAreaElement) return editor.value
  if (editor.childNodes.length && Array.from(editor.childNodes).every(n => n.nodeName === 'P')) {
    return Array.from(editor.childNodes, n => n.textContent).join('\n')
  }
  return editor.innerText ?? editor.textContent
}

function writeInput(editor: HTMLElement, prompt: string) {
  editor.focus()
  if (editor instanceof HTMLTextAreaElement) {
    // Use the native setter so controlled inputs see the change on input.
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    setter.call(editor, prompt)
  } else {
    editor.replaceChildren(...prompt.split('\n').map(line => {
      const paragraph = document.createElement('p')
      paragraph.textContent = line
      return paragraph
    }))
  }
  editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }))
}

export async function sendToComposer(site: Site, messageSelector: string, prompt: string, signal: AbortSignal) {
  if (!prompt.trim()) throw new Error('追问内容不能为空')
  const deepSeek = site === 'deepseek'
  const selector = deepSeek
    ? 'textarea#chat-input, textarea[placeholder*="DeepSeek" i]'
    : [
        '#prompt-textarea[contenteditable="true"]', 'form[data-chatgpt-composer] [role="textbox"][contenteditable="true"]',
        '[data-testid="composer-text-input"][contenteditable="true"]', 'form .ProseMirror[contenteditable="true"]',
        'textarea#prompt-textarea', 'textarea[name="prompt-textarea"]',
      ].join(', ')

  function assertNewChat() {
    signal.throwIfAborted()
    if (/^\/(sign_in|login|auth)(\/|$)/.test(location.pathname)) throw new Error('请先登录后台网页，再重新生成。')
    const expected = deepSeek ? 'chat.deepseek.com' : 'chatgpt.com'
    const home = location.pathname === '/' || (deepSeek && /^\/a\/chat\/?$/.test(location.pathname))
    if (location.origin !== 'https://' + expected || !home || location.search || document.querySelector(messageSelector) || generating()) {
      throw new Error('未检测到空白新会话，已取消发送')
    }
  }

  const editor = await waitUntil(() => {
    assertNewChat()
    return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(enabled) ?? null
  }, signal, 20_000, '未找到输入框，请检查网页登录状态或切换 API 模式')

  assertNewChat()
  if (!editor.isConnected || readInput(editor).trim()) throw new Error('输入框已改变或有草稿，已取消发送')
  writeInput(editor, prompt)
  // DeepSeek 的受控输入与按钮回调分开更新，不能在 input 的同一轮事件里点击。
  const readyAt = Date.now() + (deepSeek ? 250 : 0)

  function assertDraft() {
    assertNewChat()
    if (!editor.isConnected || readInput(editor).replace(/\u00a0/g, ' ') !== prompt.replace(/\u00a0/g, ' ')) {
      throw new Error('追问内容发生变化，已取消发送')
    }
  }
  // Some DeepSeek builds only expose the send arrow. Avoid positional fallbacks
  // such as "the last button", which could activate an unrelated control.
  const arrow = deepSeek ? ', [role="button"]:has(path[d^="M8.3125 0.980206"])' : ''
  const button = await waitUntil(() => {
    assertDraft()
    if (Date.now() < readyAt) return null
    const form = editor.closest('form') ?? document
    return Array.from(form.querySelectorAll<HTMLElement>(send + arrow)).find(enabled) ?? null
  }, signal, 10_000, '未找到可用的发送按钮，请切换 API 模式')
  assertDraft()
  if (!button.isConnected || !button.matches(send + arrow) || !enabled(button)) throw new Error('发送按钮已改变，已取消发送')
  button.click()
}

export function readResponse(
  last: () => { role: string; element: HTMLElement } | undefined,
  onUpdate: (text: string) => void,
  signal: AbortSignal,
  accepted?: () => boolean,
) {
  let previous = ''
  let quietSince = Date.now()
  let sawStop = false
  const started = Date.now()
  return waitUntil(() => {
    if (/^\/(sign_in|login|auth)(\/|$)/.test(location.pathname)) throw new Error('请先登录后台网页，再重新生成。')
    const message = last()
    const busy = generating()
    sawStop ||= busy
    if (!message && !previous && !busy && !document.querySelector('.ds-think-content') && !accepted?.() && Date.now() - started > 30_000) {
      throw new Error('网页未返回正文，请检查发送是否成功、登录状态或切换 API 模式。')
    }
    if (message?.role !== 'assistant') return null
    const answer = markdown(message.element).trim()
    if (busy || answer !== previous) quietSince = Date.now()
    if (answer && answer !== previous) {
      previous = answer
      onUpdate(answer)
    }
    if (!answer || busy) return null
    return Date.now() - quietSince >= (sawStop ? 1_000 : 4_000) ? answer : null
  }, signal, 165_000, '未收到完整回答，请检查网页状态或切换 API 模式')
}
