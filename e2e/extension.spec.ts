import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test'
import { resolve } from 'node:path'

const extension = resolve('dist')
const question = '多个任务能同时执行吗？'
const quote = '按顺序提交任务'
const source = '调度器可以按顺序提交任务，但实际执行时间可能重叠。'

function fixture(deepseek: boolean, home: boolean) {
  const bot = deepseek ? 'class="ds-message"' : 'data-message-author-role="assistant" data-message-id="answer1"'
  const user = deepseek ? 'class="ds-message ds-message--user"' : 'data-message-author-role="user"'
  const md = deepseek ? 'ds-markdown' : 'markdown'
  const composer = deepseek
    ? '<textarea id="chat-input"></textarea><button aria-label="发送">发送</button>'
    : '<div id="prompt-textarea" contenteditable="true"><p><br></p></div><button data-testid="send-button">发送</button>'
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <style>
    body { font: 17px/1.9 "Microsoft YaHei", sans-serif; color: #192535; margin: 45px auto; width: 76%; max-width: 800px }
    #user { background: #eff3fb; padding: 12px 20px; border-radius: 20px; width: fit-content; margin: 0 0 36px auto }
    h2 { font-size: 22px; margin-bottom: 10px }
    p { margin: 9px 0 }
    #draft { margin-top: 48px; color: #708090; border-radius: 20px; border: 1px solid #dbe0e5; padding: 10px 18px; width: 95% }
  </style><body>
  ${home ? composer : `
    <main><div id="user" ${user}>任务按顺序提交，是否意味着必须逐个执行？</div>
    <div id="bot" ${bot}><div class="${md}">
    <h2>提交顺序和执行顺序</h2>
    <p id="answer">${source}</p>
    <p>假设两个任务都需要 10 毫秒。如果它们互不依赖，且有足够的执行资源，第二个任务可以在第一个任务结束前开始。</p>
    <p><strong>如何判断？</strong> 对照每个任务实际开始和结束的时间，检查两个时间区间是否有交集。</p>
    </div></div></main><input id="draft" value="保留主对话的草稿">`}
  <script>
  document.querySelector('button')?.addEventListener('click', event => {
    const editor = document.querySelector('textarea, [contenteditable]')
    window.recordPrompt(editor.value || editor.innerText)
    const stop = event.currentTarget
    stop.dataset.testid = 'stop-button'
    const answer = document.createElement('section')
    answer.innerHTML = '<div ${bot}><div class="${md}"><p>有可能。</p></div></div>'
    document.body.append(answer)
    history.pushState({}, '', '/c/background')
    setTimeout(() => {
      answer.querySelector('p').innerHTML = '<strong>有可能。</strong>只要执行资源允许，任务 B 就可以在任务 A 结束前开始。'
      answer.querySelector('p').insertAdjacentHTML('afterend', '<pre><code class="language-js">const overlap = startB &lt; endA</code></pre>')
      stop.remove()
    }, 450)
  })
  </script></body></html>`
}

async function select(page: Page, selector = '#answer', text = quote) {
  await page.locator(selector).evaluate((node, text) => {
    const leaf = node.firstChild!
    const start = leaf.textContent!.indexOf(text)
    const range = document.createRange()
    range.setStart(leaf, start)
    range.setEnd(leaf, start + text.length)
    const selection = document.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  }, text)
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function ask(page: Page) {
  await select(page)
  await button(page, '针对该段落追问').click()
  await page.getByRole('textbox', { name: '追问内容' }).fill(question)
  await button(page, '发送追问').click()
}

let context: BrowserContext
let page: Page
let extensionURL: string
let opened: string[]
let submitted: string[]

test.beforeEach(async () => {
  opened = []
  submitted = []
  context = await chromium.launchPersistentContext('', {
    headless: true,
    channel: process.env.CITEASK_BROWSER === 'msedge' ? 'msedge' : 'chromium',
    args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
    viewport: { width: 1080, height: 820 },
  })
  await context.exposeFunction('recordPrompt', (text: string) => submitted.push(text))
  await context.route('https://**/*', route => {
    const url = new URL(route.request().url())
    if (!['chatgpt.com', 'chat.deepseek.com'].includes(url.hostname)) return route.abort()
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: fixture(url.hostname === 'chat.deepseek.com', url.pathname === '/'),
    })
  })
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker')
  extensionURL = 'chrome-extension://' + new URL(worker.url()).hostname
  page = context.pages()[0]
  context.on('page', tab => opened.push(tab.url()))
})

test.afterEach(async () => { await context?.close() })

for (const url of ['https://chatgpt.com/c/alpha', 'https://chat.deepseek.com/a/chat/s/alpha']) {
  test(new URL(url).hostname + ' · 独立网页追问、重绘、刷新、路由与删除', async ({}, info) => {
    await page.goto(url)
    await page.locator('[data-citeask="ui"]').waitFor({ state: 'attached' })
    await select(page, '#user', '提交')
    await page.waitForTimeout(180)
    await expect(button(page, '针对该段落追问')).toBeHidden()
    await select(page)
    await expect(button(page, '针对该段落追问')).toBeVisible()
    await page.screenshot({ path: info.outputPath('select.png'), animations: 'disabled' })
    await ask(page)
    const dialog = page.getByRole('dialog')
    const marker = page.locator('[data-citeask="marker"]')
    await expect(marker).toHaveCount(1)
    await expect(dialog).toContainText('有可能')
    await expect(button(page, '重新生成')).toBeVisible()
    await expect(dialog.locator('.answer strong')).toHaveText('有可能。')
    await expect(dialog.locator('pre code .hljs-keyword')).toHaveText('const')
    await expect(page.locator('#draft')).toHaveValue('保留主对话的草稿')
    expect(await page.locator('#answer').textContent()).toBe(source)
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toContain(quote)
    expect(submitted[0]).toContain(question)
    expect(submitted[0]).toContain('任务按顺序提交')
    expect(opened).toEqual([])
    await page.screenshot({ path: info.outputPath('answer.png') })
    await button(page, '收起追问').click()
    await expect(dialog).toBeHidden()
    await page.locator('#answer').evaluate(node => { node.innerHTML = '补充说明：' + node.textContent })
    await expect(marker).toHaveCount(1)
    await marker.locator('button').click()
    await expect(dialog).toContainText(question)
    await marker.locator('button').click()
    await expect(dialog).toBeHidden()
    await page.reload()
    await expect(marker).toHaveCount(1)
    await page.evaluate(() => history.pushState({}, '', '/c/other'))
    await expect(marker).toHaveCount(0)
    await page.goBack()
    await expect(marker).toHaveCount(1)
    await marker.locator('button').click()
    await button(page, '删除追问').click()
    await button(page, '确认删除').click()
    await expect(marker).toHaveCount(0)
    expect(await page.locator('#answer').textContent()).toBe(source)
  })
}

test('DeepSeek 后台不渲染 DOM 时逐段显示正文，跳过思考内容并正常结束', async () => {
  await context.route('https://chat.deepseek.com/api/v0/chat/completion', route => route.fulfill({
    contentType: 'text/event-stream',
    body: 'data: {"v":"simulated"}\n\n',
  }))
  await context.route(/^https:\/\/chat\.deepseek\.com\/(?:#.*)?$/, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<textarea id="chat-input"></textarea><button aria-label="发送">发送</button>
    <script>
      const cachedFetch = window.fetch.bind(window)
      // Keep the real fetch and control only the timing of the cloned response stream.
      Response.prototype.clone = () => new Response(new ReadableStream({
        start(controller) {
          const emit = patch => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(patch) + '\\n\\n'))
          emit({v:{response:{fragments:[{type:'THINK',content:'思考'}]}}})
          emit({v:'内部推理'})
          emit({p:'response/fragments',o:'APPEND',v:[{type:'RESPONSE',content:''}]})
          emit({p:'response/fragments/-1/content',o:'APPEND',v:'第一段'})
          window.finish = () => {
            emit({v:'第二段'})
            emit({p:'response/status',v:'FINISHED'})
            controller.close()
          }
        }
      }), {headers:{'Content-Type':'text/event-stream'}})
      let ready = false
      document.querySelector('textarea').oninput = () => setTimeout(() => ready = true, 100)
      document.querySelector('button').onclick = () => ready && cachedFetch('/api/v0/chat/completion').then(r => r.text())
    </script>`,
  }))
  await page.goto('https://chat.deepseek.com/a/chat/s/stream')
  await ask(page)
  await expect(page.locator('.answer')).toHaveText('第一段')
  await expect(button(page, '停止生成')).toBeVisible()
  const relay = page.frames().find(frame => frame !== page.mainFrame())!
  expect(opened).toEqual([])
  await relay.evaluate(() => (window as unknown as { finish(): void }).finish())
  await expect(page.locator('.answer')).toHaveText('第一段第二段')
  await expect(button(page, '重新生成')).toBeVisible()
  await expect.poll(() => page.frames().length).toBe(1)
  expect(opened).toEqual([])
})

test('DeepSeek 后台会话按 ID 隐藏，刷新后仍隐藏，普通对话和正文链接不受影响', async () => {
  await context.route(/^https:\/\/chat\.deepseek\.com\/(?:#.*)?$/, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: fixture(true, true).replace('/c/background', '/a/chat/s/cite-123'),
  }))
  await page.goto('https://chat.deepseek.com/a/chat/s/manual')
  async function sidebar() {
    await page.evaluate(() => {
      document.body.insertAdjacentHTML('afterbegin', '<aside><a id="copy" href="/a/chat/s/cite-123">追问</a><a id="normal" href="/a/chat/s/manual">普通对话</a></aside>')
      document.querySelector('#bot')!.insertAdjacentHTML('beforeend', '<a id="link" href="/a/chat/s/cite-123">正文</a>')
    })
  }
  await sidebar()
  await ask(page)
  await expect(button(page, '查看追问页')).toHaveCount(0)
  await expect(page.locator('#copy')).toBeHidden()
  await expect(page.locator('.answer')).toContainText('有可能')
  await expect(button(page, '重新生成')).toBeVisible()
  await page.reload()
  await sidebar()
  await expect(page.locator('#copy')).toBeHidden()
  await expect(page.locator('#normal')).toBeVisible()
  await expect(page.locator('#link')).toBeVisible()
  await page.locator('#copy').evaluate(el => el.setAttribute('href', '/a/chat/s/other'))
  await expect(page.locator('#copy')).toBeVisible()
  expect(submitted).toHaveLength(1)
})

test('侧栏管理可批量隐藏旧记录和恢复普通会话', async () => {
  await page.goto('https://chat.deepseek.com/a/chat/s/manual')
  await page.evaluate(() => document.body.insertAdjacentHTML('afterbegin',
    '<aside><a id="old" href="/a/chat/s/old">旧追问</a><a id="regular" href="/a/chat/s/regular">普通会话</a></aside>'))
  const popup = await context.newPage()
  await popup.goto(extensionURL + '/popup.html')
  await page.bringToFront()
  await popup.locator('summary').click()
  await popup.getByLabel('旧追问').check()
  await popup.getByText('保存侧栏选择').click()
  await expect(page.locator('#old')).toBeHidden()
  await expect(page.locator('#regular')).toBeVisible()
  await popup.locator('summary').click()
  await popup.getByLabel('旧追问').uncheck()
  await popup.getByText('保存侧栏选择').click()
  await expect(page.locator('#old')).toBeVisible()
})

test('DeepSeek 已保存历史但原页无流和正文时，从同一会话只读找回，不重复提问', async () => {
  await context.route(/^https:\/\/chat\.deepseek\.com\/(?:#.*)?$/, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<textarea id="chat-input"></textarea><button aria-label="发送">发送</button>
      <script>document.querySelector('button').onclick = () => {
        window.recordPrompt(document.querySelector('textarea').value)
        history.pushState({}, '', '/a/chat/s/generated-123')
      }</script>`,
  }))
  let reads = 0
  await context.route(/\/a\/chat\/s\/generated-123(?:#.*)?$/, route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: ++reads === 1 ? '<div class="ds-message">暂未保存</div>' : `<div class="ds-message" id="prompt"></div>
      <div class="ds-message"><div class="ds-markdown">历史中已有的回答</div></div>
      <script>if (!document.hidden && document.visibilityState === 'visible') {
        requestAnimationFrame(() => document.querySelector('#prompt').textContent = ${JSON.stringify(submitted[0])})
      }</script>`,
  }))
  await page.goto('https://chat.deepseek.com/a/chat/s/source')
  await ask(page)
  await expect(page.locator('.answer')).toHaveText('历史中已有的回答', { timeout: 30_000 })
  expect(submitted).toHaveLength(1)
  expect(reads).toBe(2)
  await expect.poll(() => context.pages().length).toBe(1)
})

test('站点开关、追问历史、取消与重试', async () => {
  await page.goto('https://chatgpt.com/c/alpha')
  const popup = await context.newPage()
  await popup.goto(extensionURL + '/popup.html')
  const site = popup.getByRole('switch', { name: 'ChatGPT' })
  await site.uncheck()
  await expect(page.locator('[data-citeask="ui"]')).toHaveCount(0)
  await site.check()
  await expect(page.locator('[data-citeask="ui"]')).toHaveCount(1)
  await popup.close()
  await ask(page)
  await expect(button(page, '重新生成')).toBeVisible()
  const draft = page.getByRole('textbox', { name: '追问内容' })
  await draft.fill('如何验证？')
  await draft.press('Enter')
  await expect.poll(() => submitted.length).toBe(2)
  expect(submitted[1]).toContain('有可能')
  expect(submitted[1]).toContain('如何验证')
  await button(page, '停止生成').click()
  await expect(page.getByRole('alert')).toContainText('已停止')
  await button(page, '重新生成').click()
  await expect(button(page, '重新生成')).toBeVisible()
  await expect(page.locator('.answer')).toHaveCount(2)
  expect(submitted).toHaveLength(3)
  await expect.poll(() => context.pages().length).toBe(1)
})

test('后台首页有草稿时拒绝发送，重新生成失败保留原回答', async () => {
  await page.goto('https://chatgpt.com/c/safe')
  await ask(page)
  const regenerate = button(page, '重新生成')
  await expect(regenerate).toBeVisible()
  await context.route('https://chatgpt.com/', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: fixture(false, true).replace('<p><br></p>', '<p>未发送的草稿</p>'),
  }))
  await regenerate.click()
  await expect(page.getByRole('alert')).toContainText('草稿')
  await expect(page.locator('.answer')).toContainText('有可能')
  expect(submitted).toHaveLength(1)
  await expect.poll(() => context.pages().length).toBe(1)
})

test('主会话在生成中跳转时释放页内框架，原角标可恢复', async () => {
  await page.goto('https://chat.deepseek.com/a/chat/s/original')
  await ask(page)
  await expect.poll(() => submitted.length).toBe(1)
  await page.evaluate(() => history.pushState({}, '', '/a/chat/s/another'))
  await expect(page.locator('[data-citeask="marker"]')).toHaveCount(0)
  await expect.poll(() => context.pages().length).toBe(1)
  await page.goBack()
  await page.locator('[data-citeask="marker"] button').click()
  await expect(page.getByRole('dialog')).toContainText(question)
  await expect(button(page, '重新生成')).toBeVisible()
  expect(submitted).toHaveLength(1)
})

test('独立 API 不转发网页上下文、无后台网页、设置不落盘密钥', async ({}, info) => {
  const options = await context.newPage()
  await options.goto(extensionURL + '/popup.html')
  await expect(options.locator('#key')).toBeHidden()
  await options.locator('#save').click()
  await expect(options.getByRole('status')).toContainText('使用网页版')
  await options.locator('#source').selectOption('api')
  await options.locator('#provider').selectOption('deepseek')
  await options.locator('#key').fill('dummy-key')
  await options.screenshot({ path: info.outputPath('options.png'), fullPage: true })
  // Headless browsers do not present extension permission dialogs. Stub only that gate.
  await options.evaluate(() => { chrome.permissions.request = async () => true })
  await options.locator('#save').click()
  await expect(options.getByRole('status')).toContainText('已保存')
  expect(JSON.stringify(await options.evaluate(() => chrome.storage.local.get(null)))).not.toContain('dummy-key')
  await options.close()
  const worker = context.serviceWorkers()[0]
  await worker.evaluate(() => {
    chrome.permissions.contains = async () => true
    globalThis.fetch = async (input, init) => {
      if (String(input) !== 'https://api.deepseek.com/chat/completions' ||
          new Headers(init?.headers).get('Authorization') !== 'Bearer dummy-key') return new Response('', { status: 400 })
      const body = JSON.parse(String(init?.body)).messages[0].content
      return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: body } }] }) + '\n\ndata: [DONE]\n\n')
    }
  })
  await page.goto('https://chatgpt.com/c/alpha')
  await ask(page)
  await expect(page.locator('.answer')).toContainText(quote)
  await expect(page.locator('.answer')).not.toContainText('任务按顺序提交')
  expect(submitted).toHaveLength(0)
  expect(opened).toHaveLength(1)
})

test('站点禁止嵌入时不创建标签、不切换 API', async () => {
  await context.route('https://chat.deepseek.com/', route => route.fulfill({
    headers: { 'X-Frame-Options': 'DENY' }, contentType: 'text/html', body: fixture(true, true),
  }))
  await page.goto('https://chat.deepseek.com/a/chat/s/blocked')
  await ask(page)
  await expect(page.getByRole('alert')).toContainText('嵌入限制', { timeout: 26000 })
  await expect.poll(() => page.frames().length).toBe(1)
  expect(opened).toEqual([])
  expect(submitted).toEqual([])
})
