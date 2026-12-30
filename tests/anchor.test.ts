import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getAdapter } from '../src/adapters'
import { captureAnchor, insertMarker, isMarkerAt, removeMarker, repairFragments, resolveAnchor } from '../src/content/anchor'

const adapter = getAdapter('chatgpt.com')!
const select = (selector: string) => document.querySelector<HTMLElement>(selector)!

function range(from: number, to: number, container = select('p')) {
  const result = document.createRange()
  result.setStart(container.firstChild!, from)
  result.setEnd(container.firstChild!, to)
  return result
}

function marker() {
  const sup = document.createElement('sup')
  sup.dataset.citeask = ''
  sup.textContent = '[?]'
  return sup
}

beforeEach(() => {
  document.body.innerHTML = '<div data-role="user">原题</div><article data-role="assistant"><p>一二三四五六</p></article>'
})

describe('quotation capture and recovery', () => {
  it('preserves paragraphs, inline formatting and UTF-16 offsets on reload', () => {
    select('article').innerHTML = '<p>😃 同一组<strong>线程</strong></p><p>遍历图节点</p>'
    const selection = range(3, 5)
    selection.setEnd(select('p + p').firstChild!, 3)
    const anchor = captureAnchor(adapter, selection)!
    expect(anchor.quote).toBe('同一组线程\n遍历图')
    expect([anchor.start, anchor.end]).toEqual([3, 12])
    expect([anchor.startPath, anchor.endPath]).toEqual([[0], [1]])
    select('article').innerHTML = '<section><p>😃 同一组线程</p><p><em>遍历图</em>节点</p></section>'
    const recovered = resolveAnchor(adapter, JSON.parse(JSON.stringify(anchor)))!
    expect(recovered.toString()).toBe('同一组线程遍历图')
    expect(recovered.endContainer).toBe(select('em').firstChild)
  })

  it('ignores controls and supports non-text boundaries', () => {
    select('p').innerHTML = '首行<br>末行<button>复制</button>'
    const selection = document.createRange()
    selection.selectNodeContents(select('p'))
    const anchor = captureAnchor(adapter, selection)!
    expect(anchor.quote).toBe('首行\n末行')
    expect(resolveAnchor(adapter, anchor)?.endContainer.nodeValue).toBe('末行')
  })

  it('rejects collapsed, blank, user and mixed-message selections', () => {
    expect(captureAnchor(adapter, range(2, 2))).toBeNull()
    expect(captureAnchor(adapter, range(0, 2, select('div')))).toBeNull()
    const cross = range(0, 1, select('div'))
    cross.setEnd(select('p').firstChild!, 3)
    expect(captureAnchor(adapter, cross)).toBeNull()
    select('p').textContent = '  '
    expect(captureAnchor(adapter, range(0, 2))).toBeNull()
  })

  it('relocates repeated quotes after a prefix insertion, using surrounding text', () => {
    select('p').textContent = '问答：并行。示例：并行！'
    const anchor = captureAnchor(adapter, range(9, 11))!
    select('p').textContent = '补充。问答：并行。示例：并行！'
    expect(resolveAnchor(adapter, anchor)?.startOffset).toBe(12)
    select('p').textContent = '并行。并行。'
    expect(resolveAnchor(adapter, anchor)).toBeNull()
    select('p').textContent = '完全改写'
    expect(resolveAnchor(adapter, anchor)).toBeNull()
  })

  it('does not allocate DOM Ranges for every matching character during a stream', () => {
    select('p').textContent = '左边 * 右边'
    const anchor = captureAnchor(adapter, range(3, 4))!
    select('p').innerHTML = '<i>*</i>'.repeat(1000) + '左边 <b>*</b> 右边 今日更新'
    const allocate = vi.spyOn(document, 'createRange')
    expect(resolveAnchor(adapter, anchor)?.startContainer).toBe(select('b').firstChild)
    expect(allocate).toHaveBeenCalledTimes(1)
  })

  it('follows the stable message ID through virtualized lists and skips a changed branch', () => {
    select('article').dataset.messageId = 'old'
    const anchor = captureAnchor(adapter, range(1, 3))!
    const other = select('article').cloneNode(true) as HTMLElement
    other.dataset.messageId = 'other'
    select('article').before(other)
    const original = select('[data-message-id="old"]')
    expect(resolveAnchor(adapter, anchor)?.startContainer.parentElement?.parentElement).toBe(original)
    original.remove()
    expect(resolveAnchor(adapter, anchor)).toBeNull()
  })
})

describe('marker lifecycle', () => {
  it('resolves simultaneous and overlapping markers and rejoins its own fragments', () => {
    const original = select('p').firstChild
    const later = captureAnchor(adapter, range(0, 5))!
    const first = marker()
    const second = marker()
    const third = marker()
    insertMarker(resolveAnchor(adapter, later)!, first)
    const earlier = captureAnchor(adapter, range(1, 3))!
    insertMarker(resolveAnchor(adapter, earlier)!, second)
    insertMarker(resolveAnchor(adapter, earlier)!, third)
    expect(select('p').textContent).toBe('一二三[?][?]四五[?]六')
    expect(isMarkerAt(resolveAnchor(adapter, earlier)!, second)).toBe(true)
    expect(isMarkerAt(resolveAnchor(adapter, earlier)!, third)).toBe(true)
    expect(isMarkerAt(resolveAnchor(adapter, later)!, first)).toBe(true)
    expect(isMarkerAt(resolveAnchor(adapter, earlier)!, first)).toBe(false)
    removeMarker(second)
    removeMarker(first)
    removeMarker(third)
    expect(select('p').childNodes.length).toBe(1)
    expect(select('p').firstChild).toBe(original)
    expect(original?.nodeValue).toBe('一二三四五六')
  })

  it('does not merge independent adjacent text nodes owned by the host', () => {
    const separate = document.createTextNode('七八')
    select('p').append(separate)
    const sup = marker()
    insertMarker(range(1, 6), sup)
    removeMarker(sup)
    expect(select('p').childNodes.length).toBe(2)
    expect(select('p').lastChild).toBe(separate)
  })

  it('drops every artificial suffix when React streams a full update into the original Text', () => {
    const original = select('p').firstChild as Text
    const first = marker()
    const second = marker()
    const anchor = captureAnchor(adapter, range(1, 3))!
    insertMarker(range(1, 5), first)
    insertMarker(range(1, 3), second)
    repairFragments(first)
    expect(select('p').textContent).toBe('一二三[?]四五[?]六')
    original.data = '一二三四五六七八'
    repairFragments(second)
    repairFragments(first)
    expect(select('p').childNodes.length).toBe(1)
    expect(select('p').firstChild).toBe(original)
    expect(select('p').textContent).toBe('一二三四五六七八')
    insertMarker(resolveAnchor(adapter, anchor)!, first)
    expect(select('p').textContent).toBe('一二三[?]四五六七八')
    removeMarker(first)
    expect(original.data).toBe('一二三四五六七八')
  })

  it('removes orphaned tails when the framework replaces its own Text only', () => {
    const original = select('p').firstChild as Text
    const sup = marker()
    insertMarker(range(1, 4), sup)
    const replacement = document.createTextNode('已换成另一段话')
    original.replaceWith(replacement)
    repairFragments(sup)
    expect(select('p').childNodes.length).toBe(1)
    expect(select('p').firstChild).toBe(replacement)
    expect(select('p').textContent).toBe('已换成另一段话')
  })

  it('does not splice a stale tail onto a newly rewritten source during teardown', () => {
    const original = select('p').firstChild as Text
    const sup = marker()
    insertMarker(range(1, 2), sup)
    original.data = '不同的内容'
    removeMarker(sup)
    expect(select('p').textContent).toBe('不同的内容')
  })
})
