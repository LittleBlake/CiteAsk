import type { Site } from '../shared/types'
import { readResponse, sendToComposer } from './generation'
import { ignore, textNodes } from './text'

type ChatMessage = { role: 'user' | 'assistant'; element: HTMLElement }

export interface SiteAdapter {
  readonly site: Site
  getMessageContainer(node: Node): HTMLElement | null
  getMessages(): ChatMessage[]
  getTextNodes(container: HTMLElement): Text[]
  injectAskButton(button: HTMLElement): void
  submitPrompt(prompt: string, signal: AbortSignal): Promise<void>
  onResponseComplete(onUpdate: (fullText: string) => void, signal: AbortSignal, accepted?: () => boolean): Promise<string>
}

function roleSelectors(role: ChatMessage['role']) {
  return [
    '[data-message-author-role="' + role + '"]',
    '[data-content-search-unit-key$=":' + role + '"]',
    '[data-chatgpt-search-unit-key$=":' + role + '"]',
    '[data-message-role="' + role + '"]',
    '[data-role="' + role + '"]',
  ].join(', ')
}

const user = roleSelectors('user') + ', [data-user-message-bubble="true"]'
const assistant = roleSelectors('assistant')
const roles = `${user}, ${assistant}`
const deepSeekUser = '.ds-message--user, .ds-user-message, .user-message'

/** A nested markdown block and its parent represent one message, even during streaming. */
abstract class DomAdapter implements SiteAdapter {
  abstract readonly site: Site
  protected abstract readonly selector: string
  protected abstract role(element: HTMLElement): ChatMessage['role'] | null

  getMessages(): ChatMessage[] {
    const result: ChatMessage[] = []
    for (const element of document.querySelectorAll<HTMLElement>(this.selector)) {
      if (element.parentElement?.closest(this.selector) || element.closest(ignore)) continue
      const role = this.role(element)
      if (role) result.push({ role, element })
    }
    return result
  }

  getMessageContainer(node: Node): HTMLElement | null {
    const target = node instanceof Element ? node : node.parentElement
    if (!target || target.closest(ignore)) return null
    let root = target.closest<HTMLElement>(this.selector)
    while (root) {
      const parent = root.parentElement?.closest<HTMLElement>(this.selector)
      if (!parent) break
      root = parent
    }
    return root && this.role(root) === 'assistant' ? root : null
  }

  getTextNodes = textNodes

  injectAskButton(button: HTMLElement) {
    document.body.append(button)
  }

  submitPrompt(prompt: string, signal: AbortSignal) {
    return sendToComposer(this.site, this.selector, prompt, signal)
  }

  onResponseComplete(onUpdate: (text: string) => void, signal: AbortSignal, accepted?: () => boolean) {
    return readResponse(() => this.getMessages().reverse().find(message =>
      message.role === 'assistant' && message.element.textContent?.trim()
    ), onUpdate, signal, accepted)
  }
}

class ChatGPT extends DomAdapter {
  readonly site = 'chatgpt'
  protected readonly selector = roles

  protected role(element: HTMLElement): ChatMessage['role'] {
    return element.matches(user) ? 'user' : 'assistant'
  }
}

class DeepSeek extends DomAdapter {
  readonly site = 'deepseek'
  protected readonly selector = `${roles}, ${deepSeekUser}, .ds-message, .ds-markdown`

  protected role(element: HTMLElement): ChatMessage['role'] | null {
    if (element.matches(`${user}, ${deepSeekUser}`)) return 'user'
    if (element.matches(`${assistant}, .ds-markdown`)) return 'assistant'
    if (element.querySelector(`${user}, ${deepSeekUser}`)) return 'user'
    if (element.querySelector(`${assistant}, .ds-markdown:not(.ds-think-content *)`)) return 'assistant'
    // DeepSeek's unlabelled user bubble is plain text. A reasoning-only turn
    // has no final markdown yet and should not enter the prompt as a user.
    return element.querySelector('.ds-think-content') ? null : 'user'
  }
}

export function getAdapter(hostname: string): SiteAdapter | null {
  switch (hostname) {
    case 'chatgpt.com':
    case 'chat.openai.com':
      return new ChatGPT()
    case 'chat.deepseek.com':
      return new DeepSeek()
    default:
      return null
  }
}
