export const ASK = 'citeask:ask'
export const RELAY = 'citeask:relay'
export const READY = 'citeask:ready'
export const OPTIONS = 'citeask:options'

export type Reply =
  | { type: 'update' | 'done' | 'status' | 'submitted'; text: string }
  | { type: 'error'; text: string }

export function send(port: chrome.runtime.Port, message: unknown): boolean {
  try {
    port.postMessage(message)
    return true
  } catch {
    return false
  }
}

export function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : '追问失败，请重试。'
}
