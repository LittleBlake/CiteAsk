type Target = Range | HTMLElement

function endpoint(target: Target) {
  if (target instanceof HTMLElement) return target.getBoundingClientRect()
  const rects = target.getClientRects?.()
  return rects?.length ? rects[rects.length - 1] : target.getBoundingClientRect?.()
}

/** One observer and one scroll listener for the active floating element. */
export function createPositioner(signal: AbortSignal) {
  let active: { node: HTMLElement; target: Target; bubble: boolean } | undefined
  let frame = 0

  function place() {
    frame = 0
    if (!active) return
    const { node, target, bubble } = active
    const rect = endpoint(target)
    if (!rect) return
    const margin = 10
    const width = node.offsetWidth
    const height = node.offsetHeight
    const above = rect.top
    const below = window.innerHeight - rect.bottom
    const down = below >= height + 2 * margin || below >= above
    const x = rect.right - (bubble ? width / 2 : 44)
    const y = down ? rect.bottom + margin : rect.top - height - margin
    node.style.left = Math.max(margin, Math.min(x, innerWidth - width - margin)) + 'px'
    node.style.top = Math.max(margin, Math.min(y, innerHeight - height - margin)) + 'px'
    node.style.visibility = bubble && (rect.bottom < 0 || rect.top > innerHeight) ? 'hidden' : ''
  }

  function refresh() {
    if (active && !frame) frame = requestAnimationFrame(place)
  }

  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null
  window.addEventListener('scroll', refresh, { capture: true, passive: true, signal })
  window.addEventListener('resize', refresh, { signal })
  function clear() {
    observer?.disconnect()
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    active = undefined
  }
  signal.addEventListener('abort', clear)

  return {
    attach(node: HTMLElement, target: Target, bubble = false) {
      clear()
      active = { node, target, bubble }
      observer?.observe(node)
      place()
    },
    clear,
  }
}
