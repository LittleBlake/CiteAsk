import type { Site } from './types'

export const sessionPrefix = (site: Site) => 'citeask:hidden:' + site + ':'

export function sessionPath(site: Site, path: string) {
  const match = site === 'deepseek'
    ? /^\/a\/chat\/s\/([\w-]+)\/?$/.exec(path)
    : /^\/c\/([\w-]+)\/?$/.exec(path)
  return match ? path.replace(/\/$/, '') : ''
}

export function rememberSession(site: Site, path: string) {
  const session = sessionPath(site, path)
  if (session) void chrome.storage.local.set({ [sessionPrefix(site) + session]: true })
}
