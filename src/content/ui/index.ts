import type { Mode, Turn } from '../../shared/types'
import { button, el, icon } from './elements'
import { isUserInput } from './interaction'
import { renderMarkdown } from './markdown'
import { createPositioner } from './position'
import css from './panel.css?inline'

export { createMarker } from './elements'

export interface PanelState {
  quote: string
  turns: Turn[]
  busy: boolean
  progress?: string
  inspectable?: boolean
  error?: string
  mode: Mode
}

interface Actions {
  ask(): void
  inspect?(): void
  send(text: string): void
  retry(): void
  stop(): void
  remove(): void
  close(): void
  settings(): void
}

export function createUI(mount: (host: HTMLElement) => void, actions: Actions) {
  const controller = new AbortController()
  const { signal } = controller
  const positioner = createPositioner(signal)
  const host = el('span')
  host.dataset.citeask = 'ui'
  const root = host.attachShadow({ mode: 'open' })
  const bubble = button('针对该段落追问', actions.ask, 'ask', 'bubble')
  bubble.append('针对该段落追问')
  bubble.hidden = true
  // Keep the original selection until the controller has captured it.
  bubble.addEventListener('mousedown', event => event.preventDefault())

  const panel = el('section', 'panel')
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', '段落追问')
  panel.hidden = true
  const header = el('header')
  const brand = el('strong', 'brand', '段落追问')
  brand.prepend(icon('ask'))
  const mode = el('span')
  const settings = button('追问设置', actions.settings, 'settings', 'settings')
  settings.prepend(mode)
  const remove = button('删除追问', () => confirmDelete(true), 'trash', 'remove')
  const close = button('收起追问', actions.close, 'close')
  close.title = '收起追问 (Esc)'
  header.append(brand, settings, remove, close)

  const quote = button('展开原文', () => {
    const expanded = quote.getAttribute('aria-expanded') === 'true'
    quote.setAttribute('aria-expanded', String(!expanded))
    quote.title = expanded ? '展开原文' : '收起原文'
    quote.setAttribute('aria-label', quote.title)
  }, 'down', 'quote')
  const excerpt = el('span')
  quote.prepend(excerpt)
  quote.setAttribute('aria-describedby', 'excerpt')
  excerpt.id = 'excerpt'
  function measureQuote() {
    if (panel.hidden || quote.getAttribute('aria-expanded') === 'true') return
    quote.disabled = excerpt.scrollHeight <= excerpt.clientHeight
    quote.title = quote.disabled ? '' : '展开原文'
    quote.setAttribute('aria-label', quote.disabled ? '选中段落' : '展开原文')
  }
  window.addEventListener('resize', measureQuote, { signal })

  const history = el('div', 'history')
  const turns = el('div')
  const status = el('div', 'status', '正在生成')
  status.setAttribute('role', 'status')
  const error = el('div', 'error')
  error.setAttribute('role', 'alert')
  const retry = button('重新生成', actions.retry, 'retry', 'retry')
  retry.append('重新生成')
  const inspect = button('查看追问页', () => actions.inspect?.(), undefined, 'retry')
  history.append(turns, status, inspect, error, retry)

  const confirmation = el('div', 'confirmation', '删除这组追问和回答？')
  confirmation.hidden = true
  const cancel = button('取消', () => confirmDelete(false))
  confirmation.append(cancel, button('确认删除', actions.remove, undefined, 'remove'))
  function confirmDelete(show: boolean) {
    confirmation.hidden = !show
    composer.hidden = show
    const nextFocus = show ? cancel : remove
    nextFocus.focus({ preventScroll: true })
  }

  const composer = el('div', 'composer')
  const draft = el('textarea')
  draft.setAttribute('aria-label', '追问内容')
  draft.maxLength = 4000
  draft.rows = 2
  const send = button('发送追问', submit, 'send', 'submit')
  send.title = '发送追问 (Enter)，Shift + Enter 换行'
  const stop = button('停止生成', actions.stop, 'stop', 'submit stop')
  const hint = el('div', 'hint')
  composer.append(draft, send, stop)
  panel.append(header, quote, history, confirmation, composer, hint)
  root.append(el('style', '', css), bubble, panel)
  mount(host)

  function submit() {
    const question = draft.value.trim()
    if (!question || send.hidden || panel.hidden || composer.hidden) return
    draft.value = ''
    send.disabled = true
    draft.focus({ preventScroll: true })
    actions.send(question)
  }
  draft.addEventListener('input', () => { send.disabled = !draft.value.trim() })
  draft.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && isUserInput(event)) {
      event.preventDefault()
      submit()
    }
  })
  panel.addEventListener('keydown', event => event.stopPropagation())
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || !isUserInput(event)) return
    if (!panel.hidden) {
      event.preventDefault()
      event.stopPropagation()
      if (!confirmation.hidden) confirmDelete(false)
      else actions.close()
    } else if (!bubble.hidden) hideBubble()
  }, { capture: true, signal })
  document.addEventListener('pointerdown', event => {
    if (panel.hidden || event.composedPath().includes(host) || !isUserInput(event)) return
    if (event.target instanceof Element && event.target.closest('[data-citeask="marker"]')) return
    actions.close()
  }, { capture: true, signal })

  const timers = new Set<number>()
  function copyButton(answer: string) {
    const feedback = el('span', '', '复制回答')
    feedback.setAttribute('role', 'status')
    const copy = button('复制回答', async () => {
      copy.disabled = true
      try {
        await navigator.clipboard.writeText(answer)
        feedback.textContent = '已复制'
      } catch {
        feedback.textContent = '复制失败，请手动选择'
      }
      if (!copy.isConnected) return
      const timer = window.setTimeout(() => {
        feedback.textContent = '复制回答'
        copy.disabled = false
        timers.delete(timer)
      }, 1800)
      timers.add(timer)
    }, 'copy', 'copy')
    copy.append(feedback)
    return copy
  }

  // Reuse completed turns, including their selections and clipboard feedback.
  const rendered: (Turn & { streaming: boolean })[] = []
  function renderTurns(state: PanelState) {
    while (rendered.length > state.turns.length) {
      turns.lastElementChild?.remove()
      rendered.pop()
    }
    state.turns.forEach(({ question, answer }, index) => {
      const streaming = state.busy && index === state.turns.length - 1
      const previous = rendered[index]
      if (previous?.question === question && previous.answer === answer && previous.streaming === streaming) return
      const row = el('article')
      row.append(el('div', 'question', question))
      if (answer) {
        const body = el('div', 'answer')
        renderMarkdown(body, answer)
        row.append(body)
        if (!streaming) row.append(copyButton(answer))
      }
      const oldRow = turns.children[index]
      if (oldRow) oldRow.replaceWith(row)
      else turns.append(row)
      rendered[index] = { question, answer, streaming }
    })
  }

  let pending: PanelState | undefined
  let streamTimer = 0
  function flush() {
    clearTimeout(streamTimer)
    streamTimer = 0
    if (!pending) return
    const follow = rendered.length !== pending.turns.length ||
      history.scrollHeight - history.scrollTop - history.clientHeight < 40
    renderTurns(pending)
    if (follow) history.scrollTop = history.scrollHeight
    pending = undefined
  }
  function update(state: PanelState) {
    if (panel.hidden) return
    const hasTurns = state.turns.length > 0
    if (mode.dataset.mode !== state.mode) {
      mode.dataset.mode = state.mode
      mode.textContent = state.mode === 'api' ? 'API' : '网页'
      hint.textContent = state.mode === 'api'
        ? '仅将选区和这组问答发送至配置的 API。'
        : '本站将在后台新建对话，携带可见上下文，可能留下历史记录。'
    }
    if (excerpt.textContent !== state.quote) {
      excerpt.textContent = state.quote
      measureQuote()
    }
    draft.placeholder = hasTurns ? '继续追问这段内容…' : '想了解这段话的哪一点？'
    remove.hidden = !hasTurns || state.busy
    history.hidden = !hasTurns && !state.error && !state.busy
    status.hidden = !state.busy
    inspect.hidden = !state.busy || !state.inspectable
    status.textContent = state.progress ?? '正在生成'
    retry.hidden = state.busy || !hasTurns
    error.hidden = !state.error
    error.textContent = state.error ?? ''
    send.hidden = state.busy
    send.disabled = !draft.value.trim()
    stop.hidden = !state.busy
    pending = state
    // Bound Markdown work to ten renders per second, even for token-sized deltas.
    if (!state.busy || state.turns.length !== rendered.length) flush()
    else if (!streamTimer) streamTimer = window.setTimeout(flush, 100)
  }

  let activeToggle: HTMLButtonElement | null = null
  function retarget(target: Range | HTMLElement) {
    if (panel.hidden) return
    activeToggle?.setAttribute('aria-expanded', 'false')
    activeToggle = target instanceof HTMLElement ? target.shadowRoot?.querySelector('button') ?? null : null
    activeToggle?.setAttribute('aria-expanded', 'true')
    positioner.attach(panel, target)
  }
  function hideBubble() {
    if (!bubble.hidden) positioner.clear()
    bubble.hidden = true
  }
  function hidePanel() {
    if (panel.hidden) return
    if (root.activeElement) activeToggle?.focus({ preventScroll: true })
    activeToggle?.setAttribute('aria-expanded', 'false')
    activeToggle = null
    panel.hidden = true
    positioner.clear()
    pending = undefined
    clearTimeout(streamTimer)
    streamTimer = 0
    timers.forEach(timer => clearTimeout(timer))
    timers.clear()
    turns.replaceChildren()
    rendered.length = 0
    excerpt.textContent = error.textContent = draft.value = ''
  }

  return {
    showBubble(range: Range) {
      if (!panel.hidden) return
      bubble.hidden = false
      positioner.attach(bubble, range, true)
    },
    hideBubble,
    showPanel(target: Range | HTMLElement, state: PanelState) {
      hideBubble()
      hidePanel()
      panel.hidden = false
      composer.hidden = false
      confirmation.hidden = true
      quote.setAttribute('aria-expanded', 'false')
      update(state)
      retarget(target)
      // Reopen at the latest question rather than the bottom of a long answer.
      const question = turns.lastElementChild?.firstElementChild
      if (!state.busy && question) {
        history.scrollTop += question.getBoundingClientRect().top - history.getBoundingClientRect().top - 2
      }
      draft.focus({ preventScroll: true })
    },
    update,
    retarget,
    hidePanel,
    destroy() {
      hidePanel()
      controller.abort()
      host.remove()
    },
  }
}
