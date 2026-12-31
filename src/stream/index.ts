import { watchDeepSeek } from '../background/deepseek'

const task = /^citeask:([a-f0-9-]{36})$/.exec(window.name)
if (window !== top && task && location.pathname === '/') watchDeepSeek(task[1])
