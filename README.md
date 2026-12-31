# CiteAsk · 行间追问

在 ChatGPT 或 DeepSeek 回复中选中一段文字，点击「针对该段落追问」。发送后，原文末尾会出现 `[1]` 角标。点击角标展开回答或继续追问，再点一次即可收起。主对话的消息和输入框保持原样。

| 选中回复中的一段话 | 展开角标查看回答 |
| --- | --- |
| ![选中文字，浮出针对该段落追问按钮](docs/selection.png) | ![角标展开为带代码高亮和输入框的浮层](docs/inline-answer.png) |

截图来自 Playwright 加载实际扩展后的本地模拟对话。首版适配 ChatGPT 和 DeepSeek。Kimi、Claude 尚未接入。

## 安装与使用

**升级到 0.1.3** 时，请重新构建后在扩展管理页点击「重新加载」，再刷新已有对话页。新版本移除了 `scripting` 权限，改用 [document_start 入口](src/stream/index.ts) 在 DeepSeek 页面脚本缓存 fetch 前准备观察器。只有带一次性标记的追问页会安装它，启动后立即清除 URL 标记。

需要 Node.js 22.13+ 和 npm。建议使用 Node.js 24。

```sh
git clone https://github.com/LittleBlake/CiteAsk.git
cd CiteAsk
npm ci
npm run build
```

1. 在 Chrome 的 `chrome://extensions` 或 Edge 的 `edge://extensions` 打开开发者模式。
2. 点击「加载已解压的扩展程序」，选择 **`dist/`**。已有打包文件时，解压后选择包含 `manifest.json` 的目录即可。
3. 刷新已打开的对话页。选中同一条 AI 回复中的文字，可跨段落或代码节点。选中自己的消息不会弹出气泡。
4. 点击气泡，在面板里输入追问。Enter 发送，Shift + Enter 换行，Esc 收起。收起后生成继续运行。「停止生成」会终止本地等待或请求，已经提交给服务商的任务仍可能完成。
5. 再次点击角标，可复制 Markdown 原文、继续追问、重新生成最后一轮或删除整组本地问答。点击扩展图标可开关各站点或进入设置。

**默认网页模式会在同一窗口创建后台标签页。** 扩展打开同站点的新对话，将最近已加载的上下文和选区一并作为提示词提交，完成后自动关闭该标签页。它使用新对话的默认模型，消耗网页额度，站点会保存独立记录。扩展在本机按会话 ID 隐藏对应的侧栏条目。原会话 ID、模型选择、附件、隐藏指令和工具状态不会被复制。若需要完全避免网页历史变化，请先在设置里选「独立 API」。

| 行为 | 当前网站（默认） | 独立 API |
| --- | --- | --- |
| 提交目标 | 同站点后台新对话 | 配置的 HTTPS Chat Completions 接口 |
| 发出的内容 | 选区、追问、局部历史、当前已加载的最近 12 条消息，网页上下文上限 8,000 字符 | 选区、追问和局部历史，不带网页其他消息 |
| 依赖 | 已登录且站点允许网页提交，页面结构可识别 | 服务商密钥、模型名和授权的接口域名，可能按量计费 |
| 主会话 | 不提交消息、不改草稿 | 不打开网页、不提交消息 |

两个模式都保留最近 6 轮、最多 6,000 字符的局部问答供生成使用。单次选区上限 12,000 字符，追问上限 4,000 字符。长度按 JavaScript UTF-16 计。网页模式不会在失败时自动把数据转发给 API。

## 1. 架构与目录

```text
public/manifest.json       MV3 静态匹配、后台入口、设置页和权限
public/icons/              扩展图标
src/
  adapters/
    index.ts               SiteAdapter、消息角色识别、站点注册
    generation.ts          空白会话检查、输入与发送、流式完成判断
    text.ts                正文过滤、网页回答转 Markdown
  content/
    index.ts               角色握手、站点开关与 SPA 生命周期
    reader.ts              选区、局部问答、角标渲染与持久化
    sidebar.ts             识别、隐藏和恢复追问会话条目
    anchor.ts              偏移和上下文定位、DOM 修复
    transport.ts           原页面与后台标签页的端口通信
    ui/                    Shadow DOM 气泡、角标、浮层、定位与安全渲染
  background/
    index.ts               Service Worker 请求路由、超时与中止
    page.ts                同站新标签页的创建、验证与回收
    deepseek.ts            后台追问页一次性 SSE 观察器
    provider.ts            ApiProvider、兼容接口及 SSE 解码
  pages/                   popup 与 options 的交互、样式
  shared/                  设置、提示词、通信常量与类型
popup.html / options.html  独立扩展页
scripts/                   Vite 多入口构建与 ZIP 打包
tests/ / e2e/              Vitest 单测与真实浏览器模拟站点测试
```

[适配器接口与实现](src/adapters/index.ts) 统一了主页面的消息识别与后台页面的生成操作。

```ts
interface SiteAdapter {
  readonly site: Site
  getMessageContainer(node: Node): HTMLElement | null
  getMessages(): { role: 'user' | 'assistant'; element: HTMLElement }[]
  getTextNodes(container: HTMLElement): Text[]
  injectAskButton(button: HTMLElement): void
  submitPrompt(prompt: string, signal: AbortSignal): Promise<void>
  onResponseComplete(onUpdate: (fullText: string) => void, signal: AbortSignal): Promise<string>
}
```

`getMessageContainer` 只返回 AI 回复根节点，须与 `getMessages` 返回相同元素。`getTextNodes` 的顺序决定锚点偏移，需排除控件、扩展自己的 DOM 和思考过程。后两个异步方法只在为当前任务创建的后台页执行。

## 2. Manifest V3 与模块协作

[清单](public/manifest.json) 将 content script 限定在 `chatgpt.com`、旧域名 `chat.openai.com` 和 `chat.deepseek.com`。构建脚本把 content script 打成一个经典脚本，后台打成 ES 模块，前端依赖均随扩展分发。

- [阅读页](src/content/reader.ts) 监听 `mouseup` 和 `selectionchange`，70 ms 防抖。点击气泡时先冻结选区，首次发送才插入角标，避免留下空记录。
- [角标与浮层](src/content/ui/index.ts) 使用独立 Shadow Root。角标的宿主为 `span[data-citeask]`，内部使用 `sup` 和有键盘焦点的按钮。回答面板以选区末端或角标为定位参照，固定在视口内。滚动、窗口变化和面板尺寸变化时重新定位。
- [Markdown 渲染](src/content/ui/markdown.ts) 使用 marked、highlight.js 和 DOMPurify。原始 HTML 转义，禁用远程图片，仅保留 HTTP(S) 链接。支持 JS、TS、Python、C、C++、Bash、JSON 等常用语言，其他代码按纯文本展示。
- [后台路由](src/background/index.ts) 用扩展 [Port](https://developer.chrome.com/docs/extensions/develop/concepts/messaging) 传递完整回答快照。网页任务先登记空白页的 tabId 再导航，校验顶层发送方、站点和任务 ID。后台输入前及点击前检查是否为新对话，检测到草稿或已有消息即取消。用户主动切入该页时停止自动操作，保留该标签页。

## 3. SPA、锚点恢复与流式回答

1. [锚点](src/content/anchor.ts) 存储选文、消息 ID 和序号、起止段落路径、相对消息正文的首尾偏移、消息指纹和左右各最多 32 字符的上下文指纹。先核对原位置的原文，再按精确引文和上下文重新定位。指纹只用于匹配。若原文消失或候选无法区分，暂时不显示角标。
2. 原文中间需要拆分 Text 节点时，WeakMap 记录扩展创建的片段。宿主重写原始节点时，先清除旧尾部再定位，避免同一段文字重复。移除角标时只合并本扩展拆开的节点。
3. MutationObserver 合并 200 ms 内的相关变化，忽略其他消息的更新。通过 `popstate`、DOM 变化及 750 ms 的 URL 检查识别单页跳转。会话按 origin 与去除末尾斜线的 pathname 隔离，忽略查询参数和 hash。路由切换或关闭站点会取消当前生成、移除角标并释放监听。重新进入时从本地加载。
4. [网页生成](src/adapters/generation.ts) 观察新增回复、停止按钮及流式标志。存在生成标志时持续等待，标志消失且内容稳定约 1 秒后结束。没有标志时采用 4 秒静默窗口。网页内容转 Markdown 为尽力还原，复杂表格、数学公式可能丢失样式。站点改版、登录验证、后台限速或无标志时的长暂停可能导致超时或提前截断。
5. [API 流](src/background/provider.ts) 按 UTF-8 和 SSE 事件边界增量解码，处理跨包字符、CRLF、`[DONE]`、结束原因和普通 JSON 响应。面板最多每 100 ms 更新一次 Markdown。每次请求最长 180 秒，端口断开会取消关联任务。重新生成失败时保留已有答案。

## 4. 接入新站点与外部模型

### 新增网页适配器

1. 为 [Site](src/shared/types.ts) 添加站点名，在 [settings.ts](src/shared/settings.ts) 增加开关名称和默认值。同步更新清单的 `content_scripts.matches`，并为已有用户的设置补上新字段。
2. 在 [adapters/index.ts](src/adapters/index.ts) 继承 `DomAdapter` 或直接实现接口，在 `getAdapter` 按精确域名注册。优先使用稳定角色属性、消息 ID 和可访问名称。ChatGPT 的布局变体可参考 [角色属性变化记录](https://github.com/steipete/oracle/issues/517) 与 [搜索单元属性变化记录](https://github.com/nowledge-co/community/issues/942)。
3. 在 [page.ts](src/background/page.ts) 配置新对话首页并加入 `siteOf` 发送方校验。为该站点实现空白会话校验、受控输入、发送和生成结束识别。对草稿、已有消息、无法判断的按钮和重定向保守处理，避免误提交。
4. 在 [单测](tests/adapters.test.ts) 和 [浏览器用例](e2e/extension.spec.ts) 增加站点 DOM 样本，至少覆盖用户消息排除、流式节点替换、后台有草稿、主页面跳转和取消。

### 配置兼容 API

在「追问设置 → 独立 API」中选服务商、填写账号可用的模型名与 API Key，保存时只授权对应 HTTPS 域名。基础地址不要包含 `/chat/completions`、查询参数或凭据。

| 服务商 | 基础地址 | 接口文档 |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/v1` | [Chat Completions](https://platform.openai.com/docs/api-reference/chat/create) |
| DeepSeek | `https://api.deepseek.com` | [首次调用](https://api-docs.deepseek.com/) |
| 自定义 | 例如 `https://llm.example.com/v1` | 支持 Bearer 鉴权的 Chat Completions 服务 |

若协议不同，在 [provider.ts](src/background/provider.ts) 实现 `ApiProvider.generate(settings, prompt, update, signal)` 并在 [后台入口](src/background/index.ts) 注册。每次 `update` 发送完整文本，最终返回完整回答，遵守取消信号。沿用 [提示词封装](src/shared/prompt.ts) 将选区与局部历史作为引用。当前没有独立向量库或外部文档检索；如需知识库检索，可对接自己的兼容 API 网关。

### DeepSeek 卡在生成中的排查

0.1.3 区分点击发送、发起请求、建立响应流和出现正文。后台页加载超过 25 秒或跳到登录页时会提示错误。已检测到会话或生成请求时，允许等待较长的思考过程，受 180 秒总时限约束。

DeepSeek 追问在原角标内完成，无需点开后台页或刷新主对话。仅在带任务标记的 DeepSeek 专用页面，扩展为暂停的动画帧提供定时器回退，并让页面按可见状态渲染。浏览器焦点仍在原标签页。主动切换到任务页会终止自动操作。

如果获取到会话 ID 后约 6 秒仍无正文，或流式输出长时间停顿，扩展会额外打开一个只读后台页。若第一份历史快照尚未保存回答，扩展约每 12 秒重新加载这条历史，直至收到正文、取消或超时。历史页只核对会话路径和提问全文（忽略空白）并返回结果，绝不重复提交。如果站点没有提供可识别的会话 ID，历史恢复无法运行。

### 管理左侧历史

- 新创建的追问在读取到站点会话 ID 后自动隐藏。隐藏标记保存在本机，刷新页面、切换会话后仍有效。关闭站点开关会恢复原侧栏。
- 旧版本没有保存会话 ID。打开旧追问时，扩展会识别原有的提示词模板。也可展开网页侧栏，点击 CiteAsk 图标 → **管理侧栏记录**，勾选要隐藏的旧记录并保存。取消勾选可恢复。列表仅包含当前页面已加载、可以识别的条目，标题不写入扩展存储。
- 侧栏隐藏不会删除站点服务器的记录。其他设备、站点搜索和未启用扩展的浏览器仍可能显示会话。若要避免产生站点历史，使用独立 API。

### 数据边界

- [chrome.storage.local](https://developer.chrome.com/docs/extensions/reference/api/storage) 保存配置、URL 路径、选中原文、追问和回答，不做跨设备同步或额外加密。删除角标只删除对应本地记录。站点历史由站点管理。
- API Key 仅保存在 `chrome.storage.session`，与基础地址绑定，不传入 content script。重启浏览器、禁用或重载扩展后需重新填写，设置页可主动清除。
- 为兼容自定义服务商，清单声明可选 HTTPS 范围，仅在保存 API 设置时对具体域名[请求访问权限](https://developer.chrome.com/docs/extensions/reference/api/permissions)。请求不携带网页 Cookie，也不跟随重定向。请只授权信任的服务商。
- Shadow DOM 用于隔离样式。宿主页面仍可读取开放的 Shadow Root 内正在展示的内容。请避免在不可信页面展示敏感信息。

## 构建与验证

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | 严格 TypeScript 检查 |
| `npm test` | Vitest 单测 |
| `npm run build` | 检查类型并构建 `dist/` |
| `npm run package` | 生成可解压加载的 `CiteAsk-0.1.3.zip` |
| `npx playwright install --no-shell chromium` | 首次准备 Chromium 测试环境 |
| `npm run test:e2e` | 重新构建后用 Chromium 加载扩展 |
| `npm run check` | 单测、类型检查、构建及浏览器验证 |

要用已安装的 Edge 验证，可在运行 `npm run test:e2e` 前将环境变量 `CITEASK_BROWSER` 设为 `msedge`。测试使用临时浏览器配置，拦截站点请求并返回模拟 DOM。API 测试替换授权对话框和 fetch，不使用付费密钥。真实账号的页面结构、权限弹窗和在线生成仍需在目标环境复验。
