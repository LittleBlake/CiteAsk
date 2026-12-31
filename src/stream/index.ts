import { watchDeepSeek } from '../background/deepseek'

// 仅扩展创建的专用标签页带一次性片段。应用启动前清掉它，避免影响站点路由。
const tag = /^#citeask=([a-f0-9-]{36})$/.exec(location.hash)
if (tag && (location.pathname === '/' || location.pathname === '/a/chat')) {
  history.replaceState(history.state, '', location.pathname + location.search)
  watchDeepSeek(tag[1])
}
