import { isUserInput } from './interaction'

const icons = {
  ask: 'M8 19H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-5l-5 3z M10 9H8v2h2l-1 3 M16 9h-2v2h2l-1 3',
  close: 'M6 6l12 12M6 18 18 6',
  settings: 'M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M18 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  down: 'M6 9l6 6 6-6',
  copy: 'M8 8h13v13H8z M4 15H3V3h12v1',
  retry: 'M4 11a8 8 0 1 1 2 7 M4 5v6h6',
  stop: 'M7 7h10v10H7z',
  send: 'M12 20V4m-7 7 7-7 7 7',
}

export function icon(name: keyof typeof icons) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 24 24')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', icons[name])
  if (name === 'stop') path.setAttribute('fill', 'currentColor')
  svg.append(path)
  return svg
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const node = document.createElement(tag)
  node.className = cls
  node.textContent = text
  return node
}

export function button(label: string, run: () => void, glyph?: keyof typeof icons, cls = '') {
  const node = el('button', cls)
  node.type = 'button'
  node.setAttribute('aria-label', label)
  node.title = label
  node.append(glyph ? icon(glyph) : label)
  node.addEventListener('click', event => {
    if (isUserInput(event)) run()
  })
  return node
}

export function createMarker(index: number, onClick: () => void): HTMLElement {
  const host = el('span')
  host.dataset.citeask = 'marker'
  const root = host.attachShadow({ mode: 'open' })
  const style = el('style')
  style.textContent = `
    :host { all: initial !important; display: inline !important; user-select: none !important; }
    sup { vertical-align: .45em; line-height: 0; margin-inline: 2px; }
    button {
      font: 650 11px/17px system-ui, sans-serif; cursor: pointer; border: 0;
      border-radius: 5px; background: #def5f0; color: #06655d; padding: 0 4px;
    }
    @media (prefers-color-scheme: dark) { button { background: #164945; color: #aff8ec; } }
    button:hover, button[aria-expanded="true"] { color: white; background: #08776d; }
    button:focus-visible { outline: 2px solid #18a699; outline-offset: 2px; }
  `
  const sup = el('sup')
  const toggle = button('展开第 ' + index + ' 条追问', onClick)
  toggle.textContent = '[' + index + ']'
  toggle.setAttribute('aria-haspopup', 'dialog')
  toggle.setAttribute('aria-expanded', 'false')
  // A selection can end inside a link. Never follow the host link when toggling.
  root.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
  })
  sup.append(toggle)
  root.append(style, sup)
  return host
}
