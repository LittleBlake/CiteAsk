/** Page scripts can dispatch their own clicks and keyboard events into open roots. */
export function isUserInput(event: Event) {
  return event.isTrusted
}
