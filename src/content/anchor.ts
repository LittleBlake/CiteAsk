import type { SiteAdapter } from '../adapters'

/** Offsets use DOM/JS UTF-16 units in one assistant message, never page-wide. */
export interface Anchor {
  quote: string
  start: number
  end: number
  startPath: number[]
  endPath: number[]
  messageId: string | null
  messageIndex: number
  messageHash: string
  contextHash: string
  beforeHash: string
  afterHash: string
  afterLength: number
}

const blocks = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,td,th,div'

function paragraph(node: Text, root: HTMLElement): Element {
  const block = node.parentElement?.closest(blocks)
  return block && root.contains(block) ? block : root
}

// Child element indexes survive syntax highlighting, text splits and other markers.
function path(node: Text, root: HTMLElement): number[] {
  const indexes = []
  for (let block = paragraph(node, root); block !== root; block = block.parentElement!) {
    let index = 0
    for (let sibling = block.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (!sibling.hasAttribute('data-citeask')) index++
    }
    indexes.push(index)
  }
  return indexes.reverse()
}

function followPath(root: HTMLElement, indexes: number[]): Element | null {
  let block: Element = root
  for (const index of indexes) {
    let child = block.firstElementChild
    let ordinal = 0
    while (child) {
      if (!child.hasAttribute('data-citeask') && ordinal++ === index) break
      child = child.nextElementSibling
    }
    if (!child) return null
    block = child
  }
  return block
}

function messageId(root: HTMLElement): string | null {
  const element = root.closest('[data-message-id]') ?? root.querySelector('[data-message-id]')
  return element?.getAttribute('data-message-id') ||
    root.querySelector('[data-chatgpt-selection-message-id]')?.getAttribute('data-chatgpt-selection-message-id') || null
}

// A non-security fingerprint. Restoration always verifies the literal quote too.
function hash(value: string): string {
  let result = 2166136261
  for (let i = 0; i < value.length; i++) {
    result = Math.imul(result ^ value.charCodeAt(i), 16777619)
  }
  return (result >>> 0).toString(36)
}

function context(text: string, start: number, end: number, original?: Anchor) {
  // Preserve the original window size when new text streams in at either edge.
  const before = text.slice(Math.max(0, start - Math.min(32, original?.start ?? start)), start)
  const after = text.slice(end, end + (original?.afterLength ?? 32))
  return {
    beforeHash: before && hash(before),
    afterHash: after && hash(after),
    afterLength: after.length,
    contextHash: hash(before + '\0' + after),
  }
}

interface Span {
  node: Text
  block: Element
  start: number
  end: number
}

function indexText(adapter: SiteAdapter, root: HTMLElement) {
  const spans: Span[] = []
  let text = ''
  let previous: Element | undefined
  for (const node of adapter.getTextNodes(root)) {
    if (!node.length) continue
    // Pretty-printed HTML often adds a whitespace-only node between paragraphs.
    if (!node.data.trim() && (
      (node.previousSibling instanceof Element && node.previousSibling.matches(blocks)) ||
      (node.nextSibling instanceof Element && node.nextSibling.matches(blocks))
    )) continue
    const block = paragraph(node, root)
    if (previous && (block !== previous || node.previousSibling?.nodeName === 'BR')) text += '\n'
    const start = text.length
    text += node.data
    spans.push({ node, block, start, end: text.length })
    previous = block
  }
  return { spans, text }
}

export function captureAnchor(adapter: SiteAdapter, range: Range): Anchor | null {
  if (range.collapsed) return null
  const root = adapter.getMessageContainer(range.startContainer)
  if (!root || adapter.getMessageContainer(range.endContainer) !== root) return null
  const messageIndex = adapter.getMessages().findIndex(m => m.role === 'assistant' && m.element === root)
  if (messageIndex < 0) return null
  const { text, spans } = indexText(adapter, root)
  let first: Text | undefined
  let last: Text | undefined
  let start = 0
  let end = 0
  // A selection can start/end on an element boundary, e.g. selectNodeContents(p).
  for (const span of spans) {
    if (!range.intersectsNode(span.node)) continue
    const from = span.node === range.startContainer ? range.startOffset : 0
    const to = span.node === range.endContainer ? range.endOffset : span.node.length
    if (from >= to) continue
    if (!first) {
      first = span.node
      start = span.start + from
    }
    last = span.node
    end = span.start + to
  }
  const quote = text.slice(start, end)
  if (!first || !last || !quote.trim()) return null
  return {
    quote, start, end,
    startPath: path(first, root), endPath: path(last, root),
    messageId: messageId(root), messageIndex, messageHash: hash(text),
    ...context(text, start, end),
  }
}

function toRange(spans: Span[], start: number, end: number): Range | null {
  const first = spans.find(span => span.start <= start && start < span.end)
  const last = spans.find(span => span.start < end && end <= span.end)
  if (!first || !last) return null
  const range = document.createRange()
  range.setStart(first.node, start - first.start)
  range.setEnd(last.node, end - last.start)
  return range
}

export function resolveAnchor(adapter: SiteAdapter, anchor: Anchor, messages = adapter.getMessages()): Range | null {
  if (!anchor.quote || anchor.end - anchor.start !== anchor.quote.length) return null
  let best: { spans: Span[]; at: number } | null = null
  let bestScore = -1
  // Try the original message first. Only search other messages after a mismatch.
  const indexes = [anchor.messageIndex, ...messages.map((_, i) => i).filter(i => i !== anchor.messageIndex)]
  for (const index of indexes) {
    const message = messages[index]
    if (message?.role !== 'assistant') continue
    const root = message.element
    const id = messageId(root)
    if (anchor.messageId && id && anchor.messageId !== id) continue
    const sameId = Boolean(anchor.messageId && id)
    const sameIndex = index === anchor.messageIndex
    const { text, spans } = indexText(adapter, root)
    const unchanged = hash(text) === anchor.messageHash
    if (unchanged && (sameIndex || sameId) && text.slice(anchor.start, anchor.end) === anchor.quote) {
      return toRange(spans, anchor.start, anchor.end)
    }
    const startBlock = followPath(root, anchor.startPath)
    const endBlock = followPath(root, anchor.endPath)
    // Matches arrive in ascending order. Walk both endpoints forward once
    // instead of searching the span list and allocating a Range per occurrence.
    let first = 0
    let last = 0
    for (let at = text.indexOf(anchor.quote); at >= 0; at = text.indexOf(anchor.quote, at + 1)) {
      const end = at + anchor.quote.length
      while (spans[first]?.end <= at) first++
      while (spans[last]?.end < end) last++
      if (!spans[first] || !spans[last] || spans[first].start > at || spans[last].start >= end) continue
      const nearby = context(text, at, end, anchor)
      const full = (anchor.start > 0 || anchor.afterLength > 0) && nearby.contextHash === anchor.contextHash
      const partial = (nearby.beforeHash && nearby.beforeHash === anchor.beforeHash) ||
        (nearby.afterHash && nearby.afterHash === anchor.afterHash)
      if (!sameId && !unchanged && !sameIndex && !partial && !full) continue
      const samePath = spans[first].block === startBlock && spans[last].block === endBlock
      let score = (sameId ? 64 : 0) + (unchanged ? 32 : 0) + (full ? 16 : partial ? 8 : 0)
      if (unchanged || full || partial) {
        score += (sameIndex ? 4 : 0) + (samePath ? 2 : 0) + (at === anchor.start ? 1 : 0)
      }
      if (score > bestScore) {
        bestScore = score
        best = { spans, at }
      } else if (score === bestScore) {
        best = null // No reliable way to distinguish repeated text after a rewrite.
      }
    }
  }
  return best && toRange(best.spans, best.at, best.at + anchor.quote.length)
}

// Only recombine text fragments that we split. Parent.normalize() would also
// remove unrelated sibling nodes managed by the host's rendering framework.
interface Fragments {
  source: Text
  expected: Map<Text, string>
  markers: Set<HTMLElement>
}
const fragmentOwners = new WeakMap<Node, Fragments>()

function release(owner: Fragments) {
  for (const node of owner.expected.keys()) fragmentOwners.delete(node)
  for (const marker of owner.markers) fragmentOwners.delete(marker)
}

/**
 * Run before recovery on host mutations. React/Vue may replace the data of
 * their original Text with the full new answer, or remove only that Text.
 * A generated suffix must never become part of the new answer in either case.
 */
export function repairFragments(marker: HTMLElement): void {
  const owner = fragmentOwners.get(marker)
  if (!owner) return
  const { source, expected } = owner
  if (source.parentNode && source.data === expected.get(source)) return
  release(owner)
  for (const [node, value] of expected) {
    if (node !== source && node.data === value) node.remove()
  }
  for (const citation of owner.markers) citation.remove()
}

export function insertMarker(range: Range, marker: HTMLElement): void {
  const node = range.endContainer
  const offset = range.endOffset
  if (!(node instanceof Text)) {
    node.insertBefore(marker, node.childNodes[offset] ?? null)
    return
  }
  if (offset === 0) {
    node.before(marker)
    return
  }
  const owner = fragmentOwners.get(node) ?? { source: node, expected: new Map(), markers: new Set() }
  owner.markers.add(marker)
  fragmentOwners.set(marker, owner)
  fragmentOwners.set(node, owner)
  if (offset < node.length) {
    const tail = node.splitText(offset)
    owner.expected.set(tail, tail.data)
    fragmentOwners.set(tail, owner)
  }
  owner.expected.set(node, node.data)
  node.after(marker)
}

/** Pass a newly resolved range. Adjacent citations may share one endpoint. */
export function isMarkerAt(range: Range, marker: HTMLElement): boolean {
  const node = range.endContainer
  if (!(node instanceof Text) || range.endOffset !== node.length) return false
  for (let next = node.nextSibling; next instanceof HTMLElement && next.hasAttribute('data-citeask'); next = next.nextSibling) {
    if (next === marker) return true
  }
  return false
}

export function removeMarker(marker: HTMLElement): void {
  repairFragments(marker)
  const owner = fragmentOwners.get(marker)
  marker.remove()
  if (!owner) return
  owner.markers.delete(marker)
  fragmentOwners.delete(marker)
  for (const left of owner.expected.keys()) {
    let right = left.nextSibling
    while (right instanceof Text && fragmentOwners.get(right) === owner) {
      left.appendData(right.data)
      owner.expected.set(left, left.data)
      owner.expected.delete(right)
      fragmentOwners.delete(right)
      right.remove()
      right = left.nextSibling
    }
  }
  if (!owner.markers.size) release(owner)
}
