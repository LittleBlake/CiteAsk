import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import python from 'highlight.js/lib/languages/python'
import typescript from 'highlight.js/lib/languages/typescript'
import { Marked } from 'marked'

for (const [name, language] of Object.entries({ bash, c, cpp, javascript, json, python, typescript })) {
  hljs.registerLanguage(name, language)
}

function escapeText(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

const markdown = new Marked({
  renderer: {
    // Drop all media URLs and escape raw HTML before it reaches a DOM parser.
    image: ({ text }) => escapeText(text),
    html: ({ text }) => escapeText(text),
    code({ lang, text }) {
      const name = lang?.split(/\s/, 1)[0]
      const body = name && text.length <= 20_000 && hljs.getLanguage(name)
        ? hljs.highlight(text, { language: name, ignoreIllegals: true }).value
        : escapeText(text)
      return '<pre><code>' + body + '</code></pre>'
    },
  },
})

/** Sanitize after highlighting so generated spans pass through the same allowlist. */
export function renderMarkdown(target: HTMLElement, source: string) {
  try {
    const fragment = DOMPurify.sanitize(markdown.parse(source, { async: false }), {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: [
        'p', 'strong', 'em', 'del', 'a', 'br', 'blockquote', 'ul', 'ol', 'li', 'hr',
        'pre', 'code', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'table', 'thead', 'tbody', 'tr', 'th', 'td',
      ],
      ALLOWED_ATTR: ['href', 'class', 'start'],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    })
    if (!fragment) {
      target.textContent = source
      return
    }
    for (const link of fragment.querySelectorAll('a')) {
      if (!/^https?:\/\//i.test(link.getAttribute('href') ?? '')) {
        link.replaceWith(...link.childNodes)
      } else {
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
      }
    }
    target.replaceChildren(fragment)
  } catch {
    // Incomplete or deeply nested Markdown should never break the rest of the panel.
    target.textContent = source
  }
}
