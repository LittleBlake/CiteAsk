import { watchDeepSeek } from '../background/deepseek'

// 仅扩展创建的专用标签页带一次性片段。应用启动前清掉它，避免影响站点路由。
const tag = /^#citeask(-read)?=([a-f0-9-]{36})$/.exec(location.hash)
const home = /^\/(?:a\/chat\/?)?$/.test(location.pathname)
const historyPage = /^\/a\/chat\/s\/[\w-]+\/?$/.test(location.pathname)
if (tag && (tag[1] ? historyPage : home)) {
  history.replaceState(history.state, '', location.pathname + location.search)
  if (home) watchDeepSeek(tag[2])

  // 后台标签页可能暂停动画帧。仅给本次任务的专用文档补帧，
  // 用户正常打开的对话页不更改任何调度行为。
  const request = window.requestAnimationFrame.bind(window)
  const cancel = window.cancelAnimationFrame.bind(window)
  const isHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')!.get!.bind(document)
  // 部分页面只在 visible 时处理收到的内容。只改变任务页里的渲染判断，
  // 实际标签页始终在后台，浏览器焦点保持在原文。
  if (isHidden()) {
    Object.defineProperties(document, {
      hidden: { configurable: true, value: false },
      visibilityState: { configurable: true, value: 'visible' },
    })
  }
  const pending = new Map<number, number>()
  window.requestAnimationFrame = callback => {
    if (!isHidden()) return request(callback)
    const id = request(time => {
      clearTimeout(pending.get(id))
      pending.delete(id)
      callback(time)
    })
    pending.set(id, window.setTimeout(() => {
      cancel(id)
      pending.delete(id)
      callback(performance.now())
    }, 80))
    return id
  }
  window.cancelAnimationFrame = id => {
    clearTimeout(pending.get(id))
    pending.delete(id)
    cancel(id)
  }
}
