// Use the same exclusions for selection offsets, context and live responses.
export const ignore = [
  '[data-citeask]', '[hidden]', '[aria-hidden="true"]', '[contenteditable="true"]',
  'button', '[role="button"]', '[role="toolbar"]', 'textarea', 'input', 'script', 'style',
  'svg', 'noscript', 'template', '.sr-only', '.ds-icon', '.ds-icon-button', '.ds-think-content',
  '.katex-mathml', '[data-testid="reasoning"]',
].join(', ')

export function textNodes(container: HTMLElement): Text[] {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
    if (node instanceof Text) return NodeFilter.FILTER_ACCEPT
    return (node as Element).matches(ignore) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP
  })
  const result: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) result.push(node as Text)
  return result
}

/** Reconstruct common markdown from the rendered DOM. Never forward page HTML. */
export function markdown(node: Node): string {
  if (node instanceof Text) return node.data
  if (!(node instanceof HTMLElement) || node.matches(ignore)) return ''
  if (node.tagName === 'PRE') {
    const code = node.querySelector('code') ?? node
    const content = textNodes(code).map(text => text.data).join('').trimEnd()
    const language = code.className.match(/\blanguage-([\w+-]+)/)?.[1] ?? ''
    const fence = '`'.repeat(1 + Math.max(2, ...(content.match(/`+/g) ?? []).map(m => m.length)))
    return `${fence}${language}\n${content}\n${fence}\n\n`
  }
  const text = Array.from(node.childNodes, markdown).join('')
  switch (node.tagName) {
    case 'BR': return '\n'
    case 'CODE': return text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``
    // CommonMark cannot close emphasis after punctuation directly before a CJK letter.
    case 'B': case 'STRONG': case 'I': case 'EM': {
      const delimiter = node.matches('b,strong') ? '**' : '*'
      const gap = /\p{P}$/u.test(text) && /^[\p{L}\p{N}]/u.test(node.nextSibling?.textContent ?? '')
      return delimiter + text + delimiter + (gap ? ' ' : '')
    }
    case 'LI': return `- ${text.trim()}\n`
    case 'BLOCKQUOTE': return `${text.trim().replace(/^/gm, '> ')}\n\n`
    case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
      return `${'#'.repeat(Number(node.tagName[1]))} ${text}\n\n`
    case 'P': case 'OL': case 'UL': return `${text.trim()}\n\n`
    case 'DIV': case 'TR': return text.endsWith('\n') ? text : `${text}\n`
    case 'TH': case 'TD': return `${text}\t`
    default: return text
  }
}
