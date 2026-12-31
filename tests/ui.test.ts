import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMarker, createUI, type PanelState } from '../src/content/ui'
import * as interaction from '../src/content/ui/interaction'
import { renderMarkdown } from '../src/content/ui/markdown'

const state: PanelState = { quote: '原文', turns: [], busy: false, mode: 'page' }

function setup(emulateUser = true) {
  // jsdom cannot produce browser-trusted events.
  if (emulateUser) vi.spyOn(interaction, 'isUserInput').mockReturnValue(true)
  const actions = {
    ask: vi.fn(), send: vi.fn(), retry: vi.fn(), stop: vi.fn(),
    remove: vi.fn(), close: vi.fn(), settings: vi.fn(),
  }
  const ui = createUI(node => document.body.append(node), actions)
  const root = document.body.lastElementChild!.shadowRoot!
  const draft = root.querySelector('textarea')!
  const find = (name: string) => root.querySelector<HTMLButtonElement>('button[aria-label="' + name + '"]')!
  const marker = createMarker(1, vi.fn())
  document.body.append(marker)
  return { ui, root, actions, draft, find, marker }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('CiteAsk panel', () => {
  it('rejects synthetic click and Enter events from the host page', () => {
    const { ui, marker, actions, draft, find } = setup(false)
    ui.showPanel(marker, { ...state, turns: [{ question: '示例', answer: '回答' }] })
    draft.value = '宿主页代发'
    draft.dispatchEvent(new Event('input'))
    expect(find('发送追问').disabled).toBe(false)
    find('发送追问').click()
    draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    find('重新生成').click()
    find('删除追问').click()
    find('确认删除').click()
    expect(actions.send).not.toHaveBeenCalled()
    expect(actions.retry).not.toHaveBeenCalled()
    expect(actions.remove).not.toHaveBeenCalled()
    ui.destroy()
  })

  it('isolates the UI, preserves the selection and cleans up global listeners', () => {
    const { ui, root, actions, find, marker } = setup()
    ui.showBubble(document.createRange())
    const bubble = find('针对该段落追问')
    const down = new MouseEvent('mousedown', { cancelable: true })
    bubble.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    bubble.click()
    expect(actions.ask).toHaveBeenCalledOnce()
    ui.showPanel(marker, state)
    expect(bubble.hidden).toBe(true)
    expect(document.querySelector('textarea')).toBeNull()
    expect(root.textContent).toContain('本站仍会保存会话，侧栏在本机隐藏')
    expect(root.textContent).not.toContain('查看追问页')
    const toggle = marker.shadowRoot!.querySelector('sup button')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(actions.close).toHaveBeenCalledOnce()
    ui.destroy()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(root.host.isConnected).toBe(false)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(actions.close).toHaveBeenCalledOnce()
  })

  it('supports IME and multiline input, streaming updates, drafts and deletion confirmation', () => {
    vi.useFakeTimers()
    const { ui, actions, marker, root, draft, find } = setup()
    ui.showPanel(marker, { ...state, mode: 'api' })
    expect(root.textContent).toContain('仅将选区和这组问答')
    draft.value = '  举个例子  '
    draft.dispatchEvent(new Event('input'))
    for (const init of [{ isComposing: true }, { shiftKey: true }]) {
      draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ...init }))
    }
    expect(actions.send).not.toHaveBeenCalled()
    draft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(actions.send).toHaveBeenCalledWith('举个例子')
    expect(draft.value).toBe('')
    const turns = [{ question: '举个例子', answer: '' }]
    ui.update({ ...state, busy: true, turns })
    draft.value = '继续提问'
    turns[0].answer = '正在**写作**'
    ui.update({ ...state, busy: true, turns })
    vi.advanceTimersByTime(120)
    expect(root.querySelector('article strong')?.textContent).toBe('写作')
    find('停止生成').click()
    expect(actions.stop).toHaveBeenCalledOnce()
    ui.retarget(document.createRange())
    ui.update({ ...state, turns, error: '已停止' })
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('已停止')
    expect(draft.value).toBe('继续提问')
    find('重新生成').click()
    expect(actions.retry).toHaveBeenCalledOnce()
    find('删除追问').click()
    find('取消').click()
    expect(actions.remove).not.toHaveBeenCalled()
    find('删除追问').click()
    find('确认删除').click()
    expect(actions.remove).toHaveBeenCalledOnce()
    ui.destroy()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('copies the original Markdown and clears draft and content on collapse', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const { ui, marker, draft, find, root } = setup()
    ui.showPanel(marker, { ...state, turns: [{ question: '含义', answer: '**答案**' }] })
    draft.value = '下一问'
    find('复制回答').click()
    expect(writeText).toHaveBeenCalledWith('**答案**')
    ui.hidePanel()
    expect(root.textContent).not.toContain('答案')
    expect(draft.value).toBe('')
    ui.destroy()
  })
})

describe('Markdown', () => {
  it('blocks raw HTML, remote media and unsafe links while highlighting code', () => {
    const node = document.createElement('div')
    renderMarkdown(node, [
      '<img src="https://invalid.example" onerror="alert(1)">',
      '',
      '![跟踪](https://invalid.example/a) [脚本](javascript:alert(1)) [相对路径](/about)',
      '',
      '<svg onload="alert(1)"></svg>',
      '',
      '[链接](https://example.com)',
      '',
      '~~~js',
      'const text = "<img onerror=alert(1)>"',
      '~~~',
    ].join('\n'))
    expect(node.querySelector('img, script, svg, iframe, [src], [onerror]')).toBeNull()
    expect(node.querySelectorAll('a')).toHaveLength(1)
    expect(node.querySelector('a')?.rel).toBe('noopener noreferrer')
    expect(node.querySelector('code .hljs-keyword')?.textContent).toBe('const')
  })
})
