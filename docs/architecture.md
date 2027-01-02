# 架构

> 本文按代码实际结构写，不是按设计稿。凡是本文与代码冲突的地方，以代码为准，并请提 issue。
> 历史设计文档（交接文档、实现粗规划、规划、独立窗口复刻规格等）已归档到仓库外，见第 8 节。

## 1. 两个半体

一个 DSH 插件包 = 一个 bundle row + 两个半体。两者没有共享模块，只共享字符串常量
（`src/constants.js`）和一套 HTTP 契约。

| 半体 | 入口 | 由谁加载 | 运行环境 |
|---|---|---|---|
| Host | `src/index.js` | Cordis，应用启动时加载一次 | DSH 主进程（Node ESM） |
| Client | `lib/client.js` | `window.__ModuleLoader__.load({ id, factory })`；源在 `src/client/`，构建期拼接 | 渲染进程（浏览器环境） |

Host 半体在 DSH 的 web 服务器上注册**一个**前缀路由 `/session-navigator/api`，所有端点都在
它下面（`src/index.js` 的 `apply(ctx)` 里那次 `webServer.register()`）。Client 半体往 DSH 的 UI 插槽里注册 5 个组件，并把浮窗
portal 到 `<body>` 上的固定层。

### 加载链路

```
package.json
├─ dsh.bundle.patch = "./cordis.patch.yml"
│    └─ - insert: [{ id: session-navigator, name: 'dsh-session-navigator', config: {} }]
│         → Cordis 按包名 import，取 name / inject / apply
│           (src/index.js 的 name / inject / apply)
├─ dsh.client.inject = ["@deepseek-ai/dsh-client-ui-slots",
│                       "@deepseek-ai/dsh-client-ui-primitives"]
└─ dsh.client.platform = "web"
     → 渲染进程把 lib/client.js 当作 out-of-tree client 模块执行
```

`cordis.patch.yml` 只做**增量 insert**，不覆盖任何已发布的行（补丁会替换目标行的整个
`config`，覆盖是危险的）。

`lib/client.js` 真正 `require` 的只有 `@deepseek-ai/dsh-client-ui-primitives`（外加宿主的
`react`），所以它必须出现在 `inject` 里；`…-ui-slots` 是插槽系统的宿主包，本包的 client
半体建在它的 slot 之上，一并声明。两者在运行时里都写着 `immediately: true`，因此今天少写
一个也照样能跑——但那是借了别人的加载时机，不是声明。

## 2. Host 半体：`apply(ctx)` 做了七件事

`src/index.js` 的 `apply(ctx)`，七步的顺序有意义：

1. **拿 webServer**。`inject = ["webServer"]` 是唯一硬依赖：没有 HTTP 服务器的
   profile 就没有浏览器半体，此时直接 return，让 loader 跳过这一行。
2. **开数据目录**：`resolveDataDir()` → `dataPaths()` → `openDocuments()`。
   `openAt(dir)` 让迁移完成后能在**不重启**的情况下切到新目录。
3. **四个可选件**：
   - `component`：Electron 组件状态机（Electron 运行时）；
   - `detached`：独立窗口 helper 进程控制器（懒创建）；
   - `bridge`：浮窗 ↔ 独立窗口的命令总线（内存）；
   - `theme`：浮窗上报、窗口读取的调色板。
4. **组装 `api` 对象**。这是路由处理器唯一的依赖入口：
   `ctx / dataDir / paths / documents / migration / reopen / component / detached / detachedOpen /
   bridge / theme / capabilities / reader / sessionSearch / summarizer`。
   `detachedOpen` 是 `detached` 的只读布尔版：后者懒创建控制器，为此读它等于顺手绑上控制口，
   所以只想知道「窗口开着吗」的地方（清除缓存判断 Chromium profile 能不能删）读 `detachedOpen`。`dataDir` 与 `paths` 是
   getter，迁移后自动指向新值——清单路径也每次现读 `paths`（见 api.md §4.11）。`sessionSearch` 是只读 getter，
   每次从宿主取官方搜索服务，找不到时为 `undefined`；插件不持有它的索引或生命周期。
   `summarizer` 在字面量之后单独赋值：它要引用正在定义的 `api`，而且它的
   `summaries` / `settings` 必须**每次现读** `documents`——迁移会重新赋值那个变量，
   闭包里抓一份旧引用就会写进旧目录。
5. **启动自愈**：`reconcileTrash(api)` 收尾"索引已写、payload 未搬"的中断；
   `reconcileMoves(api)` 做同一件事的移动版（payload 已搬到目标、注册表还没跟上）；
   `component.sweep()` 删除上一次卸载时被占用、删不掉的目录。三者都 best-effort、不 await。
6. **注册前缀路由**，并把返回的 dispose 挂到 `ctx.effect`。
7. **退出时收尾**：插件被禁用/重载时 `api.detached.stop()`，否则 helper 进程会
   活过拥有它的代码。

## 3. 一次请求的生命周期

`handle(api, req, res)`（`src/index.js`）：

```
routeOf(req.url)                 // src/http.js 剥掉 /session-navigator/api
  ↓ null → 404 bad-request
compileRoute 匹配表               // src/index.js 段数相等 + :param 解码
  ↓ 无 → 404 no route for <METHOD> <path>
迁移守卫                          // 非 GET/HEAD 且非 /datadir* → migration-in-progress
assertSameOrigin(req)            // 非 GET/HEAD：跨站 / 非 JSON → 403 / 415
readJsonBody(req)                // 非 GET/HEAD，上限 8 MiB（src/http.js）
handler(api, req, res, query)     // 路径参数已写进 req.params
  ↓ 正常 → ok(res, result)        // { ok: true, result }
  ↓ 抛错 → statusFor(code)        // src/index.js 错误码 → HTTP 状态
           fail(res, status, code, message)
```

三条不变量：

- **信封唯一**：`{ ok: true, result }` / `{ ok: false, error, code }`（`src/http.js` 的 `ok()` / `fail()`）。
  客户端只对 `code` 分支，`error` 只给人看。
- **错误码直通**：DSH 原生错误带的命名空间码（`workspace/name-conflict`、
  `session/title-invalid`）原样透出，不翻译，避免多一层会漂移的映射（`errorCodeOf`，`src/index.js`）。
- **SSE 例外**：`GET /bridge/events` 自己接管响应，`handle` 在 `headersSent` 时不再写信封。
- **写请求必须同源**：没有 token，所以靠 `Sec-Fetch-Site` 与 `Content-Type: application/json`
  这两个浏览器强制的信号拒绝跨站写（`src/index.js` 的 `assertSameOrigin()`，见
  [api.md](api.md#31-写请求的同源约束)）。原始上传 `POST /wallpaper/custom` 的 body 是文件，
  对它只拒绝三种免预检的表单类型，`image/*` / `video/*` 照常放行。

## 4. 分层

```
src/
├─ index.js          2417  插件装配 + 路由表（102 条）+ 错误映射（唯一编排层）
├─ http.js            101  信封、body 解析、URL 切分
├─ constants.js        39  API_PREFIX / PLUGIN_ID / REPO_URL / FIXED_NODES / WORKSPACE_NODE_PREFIX
├─ capabilities.js     73  Cordis 服务的防御式探测
├─ paths.js           459  数据目录解析、`.location` 指针、文档迁入 userdata/cache、原子写临时目录清理
├─ fs.js               52  存在与列举：宿主与组件安装共用的两个判断
│
├─ sources/                 读 DSH 的数据（只读，除 move 的受控重写）
│  ├─ manifest.js     202  L0：上一次启动已经答过的 header 与 projection facts，按文件 size+mtime(+ctime) 自校验；派生文件，坏了当空、删了重扫
│  ├─ heads.js        400  L2：sessions 目录遍历（按实际版本名取最新日志，并发 8，结果排序）；header 按 size+mtime+ctime 缓存，没再动过的日志不解第二遍；有 L0 时连文件都不开
│  ├─ projcache.js    293  L1：storages/session_projcache 的每会话小 JSON；一次只开 8 个，结果仍按目录顺序回填；有 L0 时跳过读文件与解析
│  ├─ workspaces.js   127  workspace registry：优先活服务，回退 storages/workspace.json
│  ├─ logfacts.js     182  日志只回答一件事：这个会话有没有过一轮对话（空白会话），每条日志一份、按 size+mtime 校验的 LRU
│  ├─ live.js         122  哪些会话真的在跑：只信 ctx.agents 的 status，绝不从 ctx.sessions 或日志推断
│  ├─ artifact.js     227  会话文件路径编码/解码、读日志、重写 header
│  ├─ official-search.js 109  DSH 官方正文搜索适配：能力/参数校验、显式 fields、透传 signal/continuation、收流与错误映射
│  └─ reader.js       623  三源合并 + TTL 缓存策略（/bootstrap 的数据源）；L0 的生命周期（读一次、安静期回写、invalidate 不丢）、base 读单飞、tree 首次读取才建
│
├─ domain/                  纯规则，无 IO，可直接单测
│  ├─ sessions.js     310  合并三源 → 扁平会话列表（header 定身份，cache 只填空）
│  ├─ tree.js         477  树投影：workspace 节点 + 固定节点 + 用户文件夹
│  ├─ tree-rules.js   557  规则表 R1–R5 的唯一实现（accepts / scope / ref / homeWorkspaceId 装饰）
│  ├─ folders.js      335  新建/重命名/移动/删除文件夹（改 tree draft）
│  ├─ shortcuts.js    259  快捷方式：引用而非移动
│  ├─ annotations.js  276  标签、备注、收藏/待办
│  ├─ settings.js     640  设置文档形状与归一化（退休的 search 组被丢弃；快捷键只存覆盖，功能入口只存名单）
│  ├─ keymap.js       453  快捷键：可绑定的命令表、和弦语法、冲突裁决（客户端有一份同构拷贝）
│  ├─ trash.js        210  回收站条目形状、恢复阶梯
│  ├─ subagents.js    107  子智能体绑定：isBound / descendantsOf / withDescendants / boundIds
│  ├─ export.js       681  日志 → Markdown / JSONL（surfaceOp 与压缩只报告、不过滤）
│  ├─ summaries.js    763  AI 字段的提示词契约、回答解析、预算、花费账本、待补清单（纯函数）
│  └─ session-state.js 68  单个会话的布尔位（给 DSH 自己的按钮用，含 subagent）
│
├─ store/                   自己的持久化
│  ├─ sidecar.js      238  原子写 + revision + 串行化 + mtime/size 缓存
│  └─ documents.js    151  五份侧车文档的注册表
│
├─ host/                    需要动文件系统或跨进程的操作
│  ├─ actions.js      701  改名/派生/归档/置顶 → 调 DSH 自己的服务
│  ├─ trash.js        549  删除/恢复/清空的字节搬运（并同步 DSH 的工作区登记）
│  ├─ registry.js     141  DSH 工作区登记：删除即解绑、恢复即绑回，走 registry 自己的写链；没有 registry 的宿主静默跳过
│  ├─ move.js         746  跨 workspace 移动/复制（重写 header cwd + 换登记）
│  ├─ move-journal.js 101  移动的意图日志：崩在两次写之间时由启动收尾，不留孤儿
│  ├─ datadir.js      445  数据目录检查与七步迁移
│  ├─ bridge.js       170  命令环形缓冲 + 游标
│  ├─ session-sync.js 256  跟 DSH 保持同步：订阅 session/* 与 agent/* 事件，合并成一次刷新；发的是三档代价（structural / content / cosmetic），只有 structural 才值得重扫文件系统
│  ├─ startup-enhance.js 76  启动增强：有真实已应用的壁纸且相关开关打开时后台预热独立窗口，条件失效时释放隐藏预热，数据目录迁移期间暂停；不做磁盘持久化
│  ├─ storage-watch.js 224  盯两个签名：`storages/workspace.json` 的改动与 `sessions/` 下各会话目录的 mtime——DSH 侧栏删掉一条没在跑的会话时不会发 `session/disposed`，只能靠目录消失被看见
│  ├─ status-board.js  70  会话状态的最后一格缓存：窗口每秒经 `GET /bridge/status` 读它，挂载与回到前台时用 `status-request` 问同一份（推送在后台文档里会被节流，只靠推会一直停在旧状态）
│  ├─ pending-drafts.js 271 文件夹里新建会话的意图：DSH 的 `startSession` 只认工作区、会话 id 也由它给，所以草稿出现后由 host 补一条 placement（基线 + 3 秒容差，120 秒作废）
│  ├─ theme.js        103  调色板令牌白名单与校验
│  ├─ native-reveal.js 107 koffi → `SHOpenFolderAndSelectItems`，"在文件夹中显示"
│  ├─ reveal-agent.js  203 常驻 PowerShell：省掉每次 reveal 一秒多的进程启动
│  ├─ update.js       170  更新检查：版本比较、npm registry 的 latest、5 分钟缓存
│  ├─ open-link.js    161  链接白名单（repo / star / issues / releases）→ 系统浏览器（带降级链）
│  ├─ fsutil.js        22  psQuote / dshHomeOf：两条 PowerShell 命令行共用的引用与 home
│  ├─ maintenance.js  229  缓存清理：内存三件 + `.tmp` / 下载目录 / staging，跳过在装的组件
│  ├─ summarize.js    787  AI 字段队列：模型目录、路由、单飞 worker、重试与 token 落账（调 DSH 的 llm 服务）
│  └─ reset.js        209  清除数据：五份侧车 + 回收站净内容 + 隔离区 + `.tmp`，`DELETE` 把关
│
├─ component/               可选 Electron 运行时：下载一份，或借用别人装好的
│  ├─ layout.js       236  路径、版本、SHA-256、镜像、体积
│  ├─ state.js        182  state.v1.json 生命周期机
│  ├─ downloader.js   339  curl 流式下载（断点续传、镜像、进度）
│  ├─ install.js      558  校验 → 解压 → 原子发布；helper app 的两份落点
│  ├─ borrow.js       258  只读扫描别的插件已装的 Electron（有界 readdir）
│  └─ manager.js      790  单飞状态机（install/cancel/remove 共享一把锁）+ scan()
│
├─ detached/
│  ├─ launcher.js     424  Host 侧：spawn / 重试 / 聚焦 / 关闭、net 控制通道
│  └─ main.cjs        —    跑在 Electron 运行时里，拥有 BrowserWindow
│
└─ dsh/
   ├─ home.js          39  DSH home 解析（与 kernel 同规则）
   └─ zstd.js         197  zstd 帧扫描器（只为跳过帧，不解码）
```

**依赖方向是单向的**：`index` → `host` / `store` / `domain` / `sources`；
`host` → `domain` + `store`；`domain` 不 import 任何 IO 模块；`sources` 不 import `domain` 的规则
（只 import 纯合并函数）。`domain/*` 全部是"传入 draft、返回 draft"，所以测试不需要文件系统。

### 4.1 唯一一次向外发请求：AI 字段

AI 字段（标题 / 描述 / 标签）是插件里**唯一**会把会话内容送到模型的地方，也因此是唯一需要 `llm`
服务的功能。

- 依赖是**可选**的：`inject` 仍然只有 `webServer`（api.md §2），`llm` 与 `sessionController` 都用
  `getService(ctx, …)` 现取。把它们写成硬依赖会让没有模型服务的 profile 整个插件都不加载，
  而树的浏览、标签、导出都不需要模型。
- 模型目录优先问**宿主自己那一套**：`sessionController.modelCatalog()`（与 dsh-orb 同源），
  拿不到才回退到 `llm.listProviders()` / `listModels()` / `resolveModelInfo()`。理由是别在宿主
  已经维护的目录之外再维护一份判断。
- 依赖方向没有破：`domain/summaries.js` 只拼字符串、解析回答与算账（纯函数，可单测），
  `host/summarize.js` 才碰 `LLM` 与文件；客户端只认 `state` 里的几个数字。
- 队列**单飞**：一次一个请求，因为并发写同一个 `summaries.v1.json` 只会换来 `revision-conflict`，
  而写字段不是越并发越快的东西——它是用户在等的一小段文字。
- 每个请求带 180 秒的 `AbortSignal.timeout`：一个卡住的 provider 不该让队列永远停在
  "正在生成 3/12"。**不设 `maxTokens`**：推理模型把思考算进同一个预算，小上限买到的是空正文
  而不是短回答（自带的 `dsh-pet` 插件在 `whisper.ts` 里记下了同一个坑）；提示词只要三个短字段，
  时长由超时兜住。
- 请求**声明零个工具**（`tools: []`）：这是一次文本改写，给了工具模型就会去调它。有些模型
  即使没有工具也会回一个 tool-call 块——那种块按"没有正文"处理，不算错误，旁边的文字照收；
  两次都没有正文才报 `llm/tool-only` / `llm/empty`。系统提示词只有本插件这一份，DSH 的 agent
  提示词不参与（pi-ai 适配器的 `splitSystemPrompt()` 只拼 `options.system` 与请求里的 system 消息）。
- 标签**先问已有的**：`existingTags` 读 `tagVocabulary()`，最多 40 个进系统提示词，回答里的标签再由
  `alignTags()` 按现有写法归一。理由是同义词比没有标签更糟——"导出"/"会话导出"/"导出功能"会让选择器
  长出十几行意思一样的词，而这个库正是下一轮生成要参考的"已有标签"。
- 答案靠解析取出，不靠猜：提示词的契约就是一个 JSON 对象，`extractJsonObject()` 剥掉
  围栏取第一个 `{` 到最后一个 `}`，`normalizeFields()` 逐字段校验；缺字段就重来一次，而且第二次
  请求会附上一句"上次的回答不是那个 JSON 对象，不要调用工具"（原话重复只会得到原样的错）；
  两次都缺则 `ai/bad-answer`，一个半成品都不写——半成品会让这个会话永远不再重试。DSH 的
  `GenerateOptions` 没有 response-format 字段，所以这里能给的最硬保证就是"校验 + 重试 + 拒绝"。
- `summaries.v1.json` 是**文档**不是缓存（见 data-directory.md §1.1）：它是花过钱换来的文字，
  所以坏文件进 `quarantine/`、不随缓存清理消失，也不因为会话被删而删（钱已经花了）。

### 4.2 一件只能 host 做的事：更新检查

设置页「关于」组的三个入口里有两个**不能**由客户端完成，这是它们单独放在 `host/` 的原因：

- **更新检查**：客户端只问自己的 host；`host/update.js` 代问 npm registry 的
  `/<package>/latest`，只读 JSON 的 `version` 再和本机比较。包名与当前版本都来自
  `package.json`；结果缓存 5 分钟——设置页每打开一次就问一次 npm 的话，既慢也多余。
- **打开链接**：`host/open-link.js` 用系统浏览器打开，但**只认四个名字**
  （`repo` / `star` / `issues` / `releases`），不收 URL。这条 API 挂在 DSH 的端口上、没有 token，
  接受任意 URL 就等于送给每个网页一个"用系统浏览器打开这个地址"的按钮。
  打开本身按平台走一条降级链（Windows：`rundll32 url.dll,FileProtocolHandler` → `Start-Process`，
  macOS `open`，Linux `xdg-open` → `gio open`），认的是子进程**退出码**，"spawn 成功"不算数——
  后者会让一个起得来、却打不开任何东西的壳子也报成功，用户看到的就是"点了没反应"；全链失败才
  报错，且错误消息里带着那个 URL，面板原样显示，至少还能复制。

第三个（缓存清理，`host/maintenance.js`）固然是 host 的活，但它有一条同样值得记住的边界：
只清**插件自己的**缓存（内存里的三处与 `.tmp` / 下载目录 / staging），`quarantine/` 与
DSH 自己的 `storages/session_projcache` 一律不碰；组件正在下载/校验/解压时跳过那两项。
  浏览器缓存也不归它管：面板的 `/ui/*` 本来就不缓存，其余属于 DSH 的渲染进程和独立窗口。

### 4.3 唯一不可逆的操作：清除数据

设置页最后一组（「危险操作」）只有一个按钮，它删的是用户自己的东西：**虚拟树**（文件夹、工作区
摆放与顺序）、标签、备注、设置、摘要与它的花费账本、回收站索引，以及回收站里的**会话目录本体**。回收站是 move 不是 copy（`host/trash.js`），
那些目录曾经就是 DSH 的会话目录——这一步没有"再点一次还原"可退。

所以判断全在 `host/reset.js`，客户端只把用户打的字原样送上去：

- 字面上的 `DELETE`（去掉首尾空白）是**第一件**检查的事，不是删到一半才检查；
- `api.dataDir` 必须过 `isUsableDataDir()`——越是要清空一个目录，越要先确认那是它自己的；
- 它清空的三个目录（`trash/` / `quarantine/` / `.tmp/`）保留目录本身：插件下次还得往里写；
- Electron 组件不在其中：那是安装，不是用户数据，它的按钮是清理缓存；
- 删完立刻 `invalidateMemory(api)`：面板每张列表都是 memo 过的，不抖掉的话，被删掉的文件夹
  会一直答到进程重启。

页面上的红按钮与输入框只是礼貌。这条路由没有 token，真正的门必须在 host：

```js
if (typed !== RESET_CONFIRMATION) throw codedError("confirm-required", "…");   // 400，一个字节都没动
if (!isUsableDataDir(dataDir)) throw codedError("reset-refused", "…");        // 409
```

## 5. Client 半体：`apply(ctx)` 注册了什么

`lib/client.js` 的 `apply(ctx)`。`inject = ["slots", "locale", "uiWorkspace", "uiSession"]`。

0.3.0 起宿主会**强制**这份清单：读一个没写进去的服务的属性会抛 `cannot get property "…" without inject`，而那句抛错一旦穿出 `apply()`，整个插件就等于没装（设置页只说「本页面的插件未能完成同步」）。所以进清单的只有四处硬需求，`shortcuts` / `sessions` / `hostBridge` / `sidebarRightTabs` / `sidebarRight` 这些可选服务一律不写——缺一个就会让插件停在 PENDING。它们走 `serviceOf(name)` 取句柄、`serviceProperty(name, key)` 读属性：后者把守卫句柄的那一抛接成 `null`，于是「这版 DSH 没有这个服务」和「服务还在等激活」都只是少一个功能，不是加载失败。`test/service-handle.test.mjs` 把一个「读属性即抛」的 Proxy 当页面递进去，专门盯这条。

**插槽**（order 决定与 DSH 自带条目的相对位置）：

| 插槽 | id | order | 组件 | 作用 |
|---|---|---|---|---|
| `sidebar.footer.action` | `session-navigator-footer` | 40 | `FooterAction` | 入口位置（`shell.entry.mode`）、物理效果（`shell.entry.physics`）与悬浮球样式（`shell.entry.style`，folder / deepseek / chatgpt / claude / grok 五张头像）：侧栏底部按钮、悬浮球或两个都要；球默认停在屏幕右侧中间，64px 圆、可拖动、可抛出：物理开时只有以足够初速抛出才按 dsh-pet 的 1400 px/s² 重力下落、0.78 弹性撞边、只有地面摩擦，松手不扔则停在原处；物理关时抛不出去，松手即停。位置记在浏览器里，再点一下能把它接住；显式 corner-shape:round 抵消宿主全局的 superellipse，系统要求减少动态效果时仍然保留抛掷（只省略挤压）；挂在独立的固定层（z-index 2147483000，层本身 pointer-events:none、只有球接收指针），浮窗打开时也负责关回去；独立窗口不画球（窗口本身就是面板） |
| `settings.section` | `session-navigator` | 510 | `SettingsSection` | 设置页分组（label 是 thunk，跟随语言）；组序 打开方式 → 显示 → 功能入口 → 列表 → 快捷键 → AI 字段 → 浮窗 → 独立窗口（GPU 与壁纸）→ Electron 组件 → 数据目录 → 关于 → 危险操作；功能入口组把标题栏三档样式与每个入口的开关画在一起 |
| `settings.onboarding` | `session-navigator-opener` | 900 | 匿名 | 只为拿到 `openSection` 后立即 `complete()`，不留 UI |
| `conversation.session.header.actions` | `session-navigator-header` | 60 | `SessionHeaderActions` | 会话标题栏五个按钮：样式跟随 `shell.header.style`（自动 / 仅图标 / 关闭），每个按钮还能单独关掉（`shell.header.hidden`） |
| `conversation.header.leading` | `session-navigator-recent-strip` | 80 | `RecentStrip` | 会话标题栏上方那条会话标签条（`shell.strip.enabled` / `.mode` / `.limit`）：`recent` 画最近 `limit` 个（3–20，缺省 12）一级、非空、未归档的会话，按 `updatedAt` 倒序；`opened` 画本窗口打开过的会话，按打开先后从左到右，每枚都带关闭按钮（只剩一枚时不画，否则没处可退；这枚 × 绝对定位浮在标签自己那一格上、不占标签宽度，当前标签的高亮因此能铺满整格，标题为它右缩 26px）；关掉当前会话的标签退回左边最近的标签，左边没有则退右边；圆点跟着 DSH 的会话状态走——运行中慢闪（蓝），等待审批/计划/回答时橙色快闪，已经跑完但没打开的是绿色常亮；这两枚圆点的闪烁不跟随 prefers-reduced-motion（Windows 关掉「动画效果」会让那个查询成立），因为圆点是这一行里唯一报告运行/等待的地方，去掉就只剩颜色、分不出「在跑」和「跑完了」（列表只活在前端，重启清空）；末尾一枚刷新按钮；宿主没有这个插槽时丢的是这条而不是整个插件（`inject` 而非 `register`） |
| `sidebar.workspaces.session.menu.item` | `session-navigator-rows` | 500 | `SessionMenuItems` | 会话行 "…" 菜单两条（同样能逐项关掉，`shell.menu.hidden`） |

**effect**（随插件卸载自动清理）：

- 主题上报：`reportTheme()` + `MutationObserver` 监听 `documentElement` 的
  `class` / `data-theme` / `style`；
- 桥订阅：`subscribeBridge(...)`，处理 `open-session` / `new-session` / `open-settings` /
  `reveal` / `window-open` / `window-closed` / `changed` / `theme-changed` / `lang-changed`；
- 词典注册：`ctx.locale.register(NS, LOCALE_TABLES)`，`LOCALE_TABLES` 按语言码装十种语言的 `settings`（见 [i18n.md](i18n.md)）。

**右侧栏**（`src/client/24b-dock-host.js`）以 tab 类型注册，不走插槽：`ctx.sidebarRightTabs.register({ id: "dsh-session-navigator", kind: "session-navigator", keepMounted: true, title })` 定义，`ctx.slots.register({ name: "sidebar.right.pane.tab", key: "dsh-session-navigator" }, DockBody)` 给正文。标题是 thunk（`() => T("dock.sessionBrowser")`），正文用宿主注入的 `useTabInfo` 拿到 `tab.actions.close()` 关自己：右侧栏不给正文 tabId，「关掉我」只能从钩子来。`keepMounted: true` 让面板的滚动、选中与导航穿过隐藏和会话切换活下来。右侧栏按会话存放，没有会话时 `openTab` 拒绝，`launchExplorer` 据此退回浮窗并把原因写进 `launchHint`（宿主没有 `sidebarRightTabs` 时同理）。这两个服务走 `serviceOf` 与 `ctx.inject(["sidebarRightTabs"])` 探测，**不写进** 插件的 `inject` 列表；`register` / `openTab` 两个方法用 `serviceProperty` 读再 `call` 回去（守卫句柄上的属性读会抛，见本节开头）。

三种打开方式共用一次关闭：×、Esc、点遮罩、再按一次 `panel.open` 都走 `requestPanelClose(reason)`，docked 先关 tab 再关面板（留下空栏等于没关），浮窗只关面板。`panelStore` 是单例，所以浮窗与 docked 互斥：`DockBody` 挂载时把浮窗遮罩层按下去，卸载时复位。

**导出**：`apply` / `inject` / `panelStore` / `SettingsSection` / `mountPanel` / `unmountPanel`。

`mountPanel(el)` 是给第三方插件的第二种落点：把面板画进它自己的容器（同一棵树、不在 `<body>` 上再起一个 React root），返回 `{ unmount }`；`unmountPanel(el)` 等价于句柄的 `unmount`。容器里的面板与 docked 同形——无遮罩、固定框架关掉、100% 填满。

浮窗本体是 `Panel`（`src/client/14-panel-open-tabs-filter.js`，内部按功能分段），
默认被 portal 到 `<body>` 上的固定层——侧栏有 `overflow: hidden`，原地渲染会被裁掉
（同一段的注释）。它还有一个 `host` 参数：`host === "dock"` 时遮罩不画、固定框架不输出、
`return shell` 而不是 portal，整个树由右侧栏的 tab 或 `mountPanel` 的容器给尺寸；
两种挂载因此是同一个 Panel，不会漂成两个。状态与副作用已经拆进九个 `use*` hook，
见 `src/client/13e` 到 `13i`。

**窄宽**：右侧栏只有六百多像素，所以面板不按窗口、按自己的宽度决定三档（`data-bp`，
`src/client/14-panel-open-tabs-filter.js`）。三档的边界跟着「三栏塞不塞得下」算：
`宽 = shellWidth >= navWidth + 可见详情宽 + 320 + 12`（列表保底 320，详情关着就不算），
`中 = >= 560`，其余窄——窗格变宽、或把左树拖窄一点，就该回到三栏并排，而不是继续用抽屉。
列表保底在右侧栏里算 240（那边本来就是贴着对话的窄格，875px 的 tab 用 320 会被错判成抽屉，
抽屉一盖，它的宽度手柄就没法点）。
中档起详情面板改成抽屉：`.pane-detail` 绝对定位，`data-detail="on"` 时才滑进来（`"mid"` 从右、
`"narrow"` 从下），中档抽屉的宽就是 `--detail-width`（上限 62%、下限 240），手柄贴在抽屉左缘、
压在抽屉之上——抽屉盖住原来的列位置后，手柄若还留在行里就再也点不到。不盖左树也不吞掉整张列表，
`src/client/12-detail-pane.js` 只管开关，类名由 shell 的属性驱动，不再给面板自己加
`open`。列密度同理只认数据（`data-cw`，`src/client/11-list-pane.js`：≥660 full、≥480 mid、
其余 slim），不再由断点另藏一遍列——两套规则各藏各的，`--list-w` 却仍把藏起来的列算进合计，
行就比视图宽了。列宽是拖出来存的，合计塞不下时只压名字列（`11-list-pane.js` 的
`fittedColumnName`）：勾选 32、行右内边距 12、表头左右 32 是固定开销，名字列留 110 下限，存着的宽度
不动，窗格一宽就恢复。表头、全选行和行都只认 `--w-name`，所以一起让。拖列手柄以实际画出的宽度为起点，
同一次手势把当时的名字宽记进 `nameHold`；否则在已被窗格压窄的名字旁拖别的列，自动贴合会把名字再压窄同样的
像素数，刚好抵消手柄的移动。名字宽在窗格回到起点或更宽时保持；窄过起点时按窗格缩掉的像素数从手势宽度
让回去，仍服从自动贴合与 110 下限。切换列密度会清掉这次手势。它不写回存储，只有拖名字列本身才把新宽度
记进 `colWidths.name`。

**按时间排容器行**：主列表的表头可以把顺序切到上次对话的最新时间，升序或降序。快捷方式不是会话，按目标
显示的那个时间排。排序只重排每一档里当前展开的文件夹、工作区和快捷方式行，默认「上次对话」降序把有会话的
按时间从新到旧放，没有会话的留在后面；升序把无时间的放前面最旧的一端，同时间保持树里的顺序。按名称、大小
等其它字段排时不改容器行的树顺序。置顶带和普通带分开排，固定的虚拟节点不参加。

左树与详情栏的宽度是拖出来的（`--nav-width` / `--detail-width`，手柄 `.rsz` / `.rsz-detail`，
双击归位），存进设置；绘制时按 body 的 55% 封顶，免得一根拖到 420px 把列表挤没。
浮窗自己也能拖：标题栏就是把手，四边和四角各有一处拉大小的地方（边条 5px 贴着边框、角 12px，
边框上一笔都不画——悬停也不画，只换光标，画出来就成了一条压在面板上的条子，何况这块卡片一直
挂在屏幕上；z-index 又必须高过底部 28px 的状态栏，否则最下面那条边永远抓不到），松手才写一次 `shell.modal.free`。
存下来的矩形自己说明怎么读：`{unit,left,top,width,height}`。`left`/`top` 永远是窗口的比例（0–1），
所以窗口变大变小卡片跟着走；`width`/`height` 在 `unit:"fixed"` 下是像素，在 `unit:"percent"` 下也是比例。
没有 `unit` 的矩形是旧格式（那时存的是像素），`normalizeFreeRect` 直接丢掉——猜它的四个数字是什么意思，
只会把卡片放到用户没拖过的地方。
设置里「窗口缩放」那一行（`shell.modal.sizing`，fixed | percent）就是这个读法：切换只换读法、不换画面，
面板用 `adaptRect` 把手里这块矩形换算成新单位再写回，所以切模式的那一刻卡片不动，下次打开也不会先大后小。
预设尺寸已经删掉，`free` 为空时就是样式表自己那只 1100×720 的居中盒子
（`min(1100px,94vw)` × `min(720px,90vh)`）。整个窗口从 `--se-safe-top: var(--dsh-frame-top-clearance, max(24px, var(--dsh-frame-overlay-top, 24px)))` 以下开始：它优先取最大化起步的那条 chrome clearance，宿主没公布时退回 overlay 边缘（至少 24px）。CSS 的 `inset` 让出顶部，`max-height` 扣掉同一安全顶与底部 8px 留白，自动外边距只在剩余的工作区里居中。
有矩形的时候 `data-placed="free"`，CSS 换成 `position:fixed` 的绝对落位
（`--se-x` / `--se-y` / `--se-w` / `--se-h`，由 `rectPx` 按当前窗口算出来）——居中的盒子没有坐标可拖，
两种落位因此不并存。双击标题栏或把手写回 `free: null`，卡片就回到那只默认盒子；旧文档里的
`size` / `percent` 不再读，留在文件里也不生效。拉哪条边就只动那对边，对边钉着不动，所以往里
拉到 560 是宽度停住、而不是整块跟着指针滑走。拖动与拉边只在 `pointermove` 里 clamp 到安全顶以下、视口以内并重画
（北边与高度都以安全顶为上限，可用高度再减 8px），写盘放在 `pointerup`：一次手势一次 PUT，中途失败也不会留下半截状态。JS 读不到 CSS 长度的数值，`viewportSize()` 用一个隐藏的零尺寸探针把同一个 clearance 优先的 padding-top 表达式解析成像素作为 `top`，`clampedFree` / `resizedFree` / `rectPx` 共用；没有布局环境时按 0。

标题栏的「最大化」把卡片按 100% 的工作区画出来：左、右、下贴边，上沿让到同一个 `--se-safe-top`。
它和居中、拖动、拉边共用一条上沿：`--dsh-frame-top-clearance` 是应用 chrome 结束的地方；`--dsh-frame-overlay-top`
是它加 20px 呼吸区，只在宿主没公布 clearance 时兜底。所以 DSH 自己的窗口按钮还点得到，居中的盒子和拖出来的矩形也按最大化的落位避开上部区域。
落位整个写在样式表里（`.se-shell[data-maximized="true"]`），窗口怎么变都由 CSS 跟着，客户端不写像素框，
也不另存矩形；存着的那块原封不动，再点一次原样还回来，最大化期间也不给拉边（没有可拉的边）。
标题栏的按钮顺序是 独立窗口 → 最大化 → 关闭，独立窗口自己里面不再给最大化。

落位是比例，窗口怎么变都不必重算也不必写盘：同一块矩形在新窗口里就是另一组像素，重画一帧即可。
窗口缩放没有松手可言，矩形本身又没变，所以这里连写盘都没有，只有一次重测。
第一帧还没有文档（boot 在路上），卡片若先画自己，就会画成默认盒子再跳一下。所以上次画过的矩形跟
窗格宽度一起记在 layout 里（`pointerup` 写，每次文档落地也写，设置页写完也写），第一帧先画它；没有那份
记录时（DSH 每次启动换一个端口，localStorage 跟着换，所以每个运行期的第一次打开都没有）卡片干脆先不画
（`placementReady` 给 `visibility:hidden`），等文档落地一次画在位置上。

设置写完要立刻落在已经开着的卡片上。设置页是 DSH 自己的面，浮窗只是被它盖住、没有卸载；
`PUT /settings` 的应答只在设置页那份 boot 里，而广播不会回给发起者，于是那份应答被放进
`settingsStore`，面板订阅它、把自己 boot 里的 settings 换掉（`src/client/03-store-and-bridge.js`）。
重拉一次 `/bootstrap` 也能做到，代价是整个会话列表。应答里的矩形同时抄进 layout：设置页写的时候
面板可能关着，而那份记录正是下次打开第一帧要画的东西。

详情栏有列和卡片两态（`detailMode`，切换按钮在关闭左侧，`src/client/12-detail-pane.js`
的 `.dmode`）。列态就是上面那第三条；卡片态 `.det-float` 绝对定位在 body 里，位置和大小由
drag / grip 两个手势改 `detailBox`（下限 280×220，上限到 body 边缘，标题栏既是拖动把手也
保留按钮的点击），两样都跟 `detailMode` 一起写进 layout，下次打开原样回来。卡片滚的是它自己的正文：`.det-scroll`
夹在标题和手柄之间，`overflow:auto`，卡片本身 `overflow:hidden`。手柄若锚在会滚的盒子里，
会跟着内容滑出右下角。关闭按钮在卡片里保留，列态在宽档不显示关闭（Esc 关整个面板），
卡片浮在列表上，必须能单独关掉。卡片态时
`detailRoom` 记 0——列表是卡片底下的那一层，不该为盖在上面的东西让宽。中档的
抽屉贴右、宽 `min(360px, 62%)`；窄档的抽屉从下沿起，左边界 `min(calc(var(--nav-width) + 6px), 42%)`
——两者都只盖列表，不盖左树。

### 5.1 面板与独立窗口的多语言：两套机制，一条链路

按「这一屏的标签是不是固定的」分工：

- **设置页**用 DSH 的命名键字典（`t("setStarHint")`）：一屏固定表单，键名可读比字面量值钱。
- **面板与独立窗口**用 `T(area.name, params)`（`lib/client.js` 的 `T()`）：键是语义化英文 ID。
  五百多条散在渲染树里的短标签共用一组跨语言键表，各语言只译值；改措辞不动调用点，缺键时
  依次回落到英文表与键名本身（页面不会因为缺条目而显示错语言的中文句子）。插值统一 `{0}` / `{1}`，
  和设置页的 `{size}` 风格互不干扰。

两节都来自同一份数据文件：`assets/i18n/<code>.json`，十种语言（`zh` / `en` / `ja` / `ko` / `de` /
`fr` / `es` / `ru` / `pt` / `zh-hant`），构建时内联进 `lib/client.js` 的 `DICTS`。`settings` 的 356 个具名键注册给
DSH 的 locale 服务，`panel` 的 563 条以十种语言共用的语义化英文 ID 为键，值才是各语言的译文
（`zh.json` 存中文译文）。词典怎么放、清单有几份副本、加一门语言要动哪些文件，见 [i18n.md](i18n.md)。

`T` 读模块级的 `panelLang`，而 `Panel` 每次渲染都从 props 的翻译器刷新它：
`panelLang = uiLangOverride || normalizeLang(t("langCode")) || panelLang`（`lib/client.js`）。
`uiLangOverride` 是设置文档里的 `ui.lang`（插件自己的界面语言，见 [i18n.md](i18n.md) 第 6 节）。
语言开关一动，DSH 用新的 `t` 重渲染插槽，下一帧就是新语言。代价是模块级表（`FIXED_META`、
`COLUMNS`）的 `label` 必须写成 `get label() { return T("common.root"); }` 这样的 getter——直接赋值
会在模块加载时求值、永久冻在首次加载时的语言。当前语言的表在 `panelTable(panelLang)`，缺键时
回落到英文表 `panelDict()`，再回落到语义化键名本身。

宿主发来的名字也属于同一类，只是来源不同：固定目录（所有会话 / 未分组 / 待办 / 收藏 / 回收站 / 根目录）
的 `name` 在 host 那边是标识符、写法就是中文，所以 `nodeLabel()` 不印它，而是取
`FIXED_META[node.id].label`。默认工作区连固定 id 都没有——注册表里它的标题是 `default-workspace`，
host 画成「默认工作区」——节点因此带一个 `default: true` 标志，`nodeLabel()` 看到标志就取
`T("presentation.defaultWorkspace")`；用户自己改过名的工作区保留原名，这也是判据看标志位、不比对字符串的原因。

独立窗口是另一侧：`assets/detached` 是静态页 + 冒充 DSH 的 shim，它读不到 DSH 的语言开关，
也不会跟着 DSH 重渲染。所以语言由面板在 `POST /detached/open` 里报给 host（`uiLang()`，
`lib/client.js`），经控制器 `src/detached/launcher.js` 放进 helper 的 env（`DSH_SE_LANG`），
helper 拼进页面 URL（`?lang=`，`src/detached/main.cjs` 的 `pageUrl()`），shim 从 URL 读出 `LANG`。
面板注册词典时把十份 `settings` 表一起送进窗口，shim 的 `translate()` 按 `LANG` 取表，缺键时
依次试英文表与中文表；窗口里面板自己画的句子由 `T()` 在渲染时查 `panel` 表翻好。shim 自带的那
十几行启动文案仍走 `L(zh, en)`，那时面板还没渲染。中途切换语言时控制器用控制通道广播
`{ type: "lang" }`，helper 直接 `win.loadURL()` reload——字典是页面加载时定死的，
reload 是唯一能让新字典生效的方式。`index.html` 仍然随中文首发（HTML 在任何脚本之前就被解析完），
其它语言的窗口标题与启动语由 shim 事后改写。

`test/panel-copy.test.mjs` 守着这条链的可见后果：`T()` 的每个键都是 `区.名` 形式的语义化英文 ID
且都在英文表里、英文表没有空值或中文、英文与中文条目的占位符一致，以及词典之外不许有裸中文
字面量（注释与样式表除外）。十种语言的键集合与占位符由 `node scripts/check-i18n.mjs` 全量校验。

### 5.2 快捷键：一张表、两份拷贝、一个解析器

面板的每一条命令都从同一张表出发（`src/domain/keymap.js` 的 `KEY_ACTIONS`，分 panel / action
两组：面板功能与操作功能），设置文档只记**覆盖**（`keys.bindings[命令 id] = 和弦 | null`）。没写就用构建时的
缺省，所以以后版本挪一条缺省键不会去改用户的文档；`null` 才是「解绑」。`mergeSettings` 对
`keys.bindings` 是整体替换、不做逐键合并：客户端总送整张表，`{}` 就是恢复全部缺省。逐键合并能解绑
却再也回不到缺省——JSON 里没有「删掉这一项」这种写法。

和弦写作 `[mod+][ctrl+][alt+][shift+]<键>`，修饰键顺序固定，别名（cmd / command / meta / super / win
→ mod，control → ctrl，option / opt → alt）在 `normalizeChord` 里折平。相等性比的是**解析后**的和弦：
`mod` 在 macOS 上是 ⌘、别处是 Ctrl，`ctrl` 永远是字面上的 Control——于是 `⌘K` 与 `⌃K` 在 Mac 上是
两条不同的命令，在 Windows 上却是同一个键、一处冲突。冲突按表的顺序裁决：先认领的留下，后来的解析为
`null`，由 `resolveBindings` 以 `{ map, resolved, conflicts }` 报出来，设置页把输的那条标成「和某条
命令撞了」——撞车因此是一条看得见的提示，而不是「哪个监听器先跑就归谁」。

客户端要自己再写一份（bundle 是单个工厂函数，没有 import）：`src/client/03b-keymap.js` 是
`src/domain/keymap.js` 的同构拷贝，`test/keymap-client.test.mjs` 把两张表、和弦语法、冲突裁决逐条
对照，所以两份只能一起改。派发也分成两份、各自只认自己的命令：`useKeymap(handlers, { bindings, mac,
blocked })`（`src/client/13i-hook-keymap.js`）装一个 window `keydown`，命中表里自己的 id 才
`preventDefault`；面板装一个，剪贴板 hook 再装一个，谁也吞不掉对方那条。输入框里打字时不触发
（INPUT / TEXTAREA / contentEditable），有对话框打开时面板那一份整个让位。录制走 `keymapRecord`：
裸 Delete / Backspace 是解绑，只按修饰键什么也不算，别的都算答案——**没有哪个键是「取消」**，
Esc 也一样：它缺省就是「关闭面板」，能录成别的命令才说得过去。退出录制靠那一行旁边的「取消」按钮，
于是键盘表里每一条都能被表自己重新指派，不给自己留一条看不见的保留键。

读键也是这条路的一部分：先认 `event.key`，认不出来再按物理键 `event.code` 拼（`keyFromCode`）。中文
输入法合成期间 `key` 报的是 `Process`，死键报 `Dead`，有的布局干脆给空串——只有 `code` 还认得出那是
哪一颗键，⌘⇧E 因此在输入法开着的时候也录得下来。只按修饰键时 `code` 是 `ShiftLeft` 之类，拼不出字符键，
于是什么都不记。

有的按下连页面都到不了：输入法收走 Ctrl+Shift（它在 Windows 上就是中英切换），系统收走
Alt+Space 与 Win+键，浏览器收走 Ctrl+W。这种时候抬起那一下仍在，修饰键也还按着，所以录制器也听 `keyup`，
从那里把和弦读出来。真读不出来就报 `setKeysRejected`，并把平台的原话附在后面（`Process / KeyE` 这种
就是在说「我没接到那一键，这是它报的名字」）——存下去却永远不响，比当场拒绝糟得多。

表里一共 12 条命令，其中两条**不在面板里发**：`panel.open`（缺省 `mod+shift+e`，Mac 上是 ⌘⇧E）与
`session.detach`（`shift+d`）。它们由插件根的 `installGlobalKeymap`（`24-entry-point.js`，命令清单是
`GLOBAL_KEYS`）装一个自己的 window `keydown`：长在面板组件里的监听器会跟着面板一起卸载，面板合上时
这两条恰恰是最需要按得响的。它只在没有输入框、没有对话框、没有独立窗口时动手；`panel.open` 开着就关、
关着就开，入口位置选「全部关闭」（`off`）时按钮和球都不画，键盘就是唯一的门；`session.detach` 先照面板的
走法（`detachExplorer`，`02-launch-and-ai-fields.js`），组件没装就退回悬浮窗并说明原因。`folder.new`
（缺省 `mod+shift+n`，也就是资源管理器的「新建文件夹」手势）是这版加的第一条操作类命令：它和
工具栏、空白处右键走的是同一个 `newFolder()`，所以改键与鼠标不会对「建在哪个目录」有两种说法。
设置页按 panel / action 两组折起来（面板功能 / 操作功能），点组标题才展开（`se-key-head`）；
组头的计数说的是这组有几条（4 条 / 8 条）。「在独立窗口中打开」归在**面板功能**里：它是面板本身换到
一个窗口，不是对某一行会话做的事，所以和进出面板的路放在一起。

### 5.3 列表的「带」：先切数据，再画标题

列表由一串**带**（band）拼成。`ListPane` 先把行分组，再统一画成
`button.grp`（标题行：折叠箭头、图标、名字、计数）+ 该带的行，行本身由 `rowsOf()` 生成：

```js
groups.push({ key, title, icon, count, rows });
```

带是渲染前的数据结构，不是 CSS 分组，「这一带有什么」和「这一带画不画」因此在同一个对象里
回答。带按固定优先级排：置顶、搜索/筛选结果、特殊文件夹、容器（文件夹 / 工作区 / 快捷方式）、
`所有会话` 的行、已归档（`lib/client.js` 的九处 `groups.push`）。

没有搜索词、没有筛选时，`所有会话` 按**一条带一个工作区**铺开：
`workspaceBands(sessions, tree)`（`lib/client.js`）按 `session.workspaceId` 分桶，
标题取会话视图里的 `workspaceTitle`——跟树画的是同一个名字，视图过期时回落到 id；
顺序用 DFS 从整棵树取（进到 workspace 节点就记位置、不再下钻，所以拖进用户文件夹的工作区
仍留在文件夹的位置上），树不认识的工作区排在已知之后，没有工作区的沉到最末。
搜索与筛选一旦生效就退回单带（`lib/client.js` 的 `byWorkspace`）：那些列表回答
「哪几行匹配」，每行一条工作区标题只是复读。

折叠只改画不改数据。`foldedBands` 是 `Panel` 的 `Set` 状态（`lib/client.js`，初值来自
布局记忆），键是 `scope + "\u0000" + bandKey`（`lib/client.js`）——同一个「会话」带在
根目录和某个工作区里是两个开关，否则折一次全站没有行。折起来的带在**建行之前**短路：
`rows: bandFolded("normal") ? null : rowsOf(normal)`（`lib/client.js`）。所以不是渲染完
再藏起来——被折的行既不在 DOM 里，也不进框选，删不掉看不见的东西。状态随布局记忆落盘
（`foldedBands: [...foldedBands]`，`lib/client.js`）。

折叠之后还有一层懒：行本身也是按视口建的。`rowOf()`（`lib/client.js`）对还没进过视口的会话先
画一个 `div.rowph`：高度 32px，与 `.row` 严丝合缝，换出来的行因此不会把滚动条顶跳一下。
`IntersectionObserver`（`root` 是 `.listbody`，上下各留 800px 提前量）看见它才换成真正的
`SessionRow`。正在重命名的那一行和当前选中的那一行不走占位：前者要立刻接住焦点，后者是框选
与快捷键的锚点。环境里没有 `IntersectionObserver`（`render-smoke` 的假 document 就是）时全部
行照常建，行为与从前一致。

主列表的容器行（文件夹 / 工作区 / 快捷方式）在日期列回答「最近一次使用是什么时候」：`Panel` 在
`14-panel-open-tabs-filter.js` 里把 /bootstrap 的会话按 home 交给 `latestTimesOf` 沿着父链折叠
（归档被隐藏时不把归档会话算进去，空白和子智能体会话跳过），`ListPane` 用
`formatWhen(containerAt(...), now)` 写进 `ContainerRow` 的 `col-date`，行带 `has-date` 时
`assets/panel.css` 才显示这个日期列。固定视图（所有会话 / 回收站 / 待办 / 未分组 / 收藏）和空容器
不画时间；左侧树行不画日期，只有侧边栏树和这个主列表读同一份「最新会话时间」。

### 5.4 图标：工具栏与右键菜单是两色，别处是单色

`ICONS`（`lib/client.js`）是一张 16×16、`stroke-width` 1.3、圆头圆角的静态表，
`Icon`（`lib/client.js`）把它交给 `svg` 的 `dangerouslySetInnerHTML`。

两色**只给按钮和菜单**，也就是工具栏那一条和行的右键菜单（两处都在 `lib/client.js`）：中性一半跟 `currentColor` 走，画命令**作用于什么**（一张纸、
一个桶、一个文件夹）；带 `class="accent"` 的一半跟 `--sm-accent` 走，画**做什么**
（压在前面的那张纸、门）。这两处一共 25 个字形——`plus`（新建）保持原来的纯十字，
`trash`（删除）整枚单色：红色已经说完了这个命令要做什么，再给桶盖上一块蓝只是把同一句话写成两半。

其余调用点保持单色——面包屑、搜索框、树行、列表行、状态栏。那些地方的图标只是**标签**，不是
按钮，两色只会让一行树看起来像两个控件。为此 `search` / `home` / `monitor` / `chat` /
`list` / `filter` 是单色原样，和本来就单色的 `back` / `fwd` / `up` / `chevdown` /
`chevright` / `check` / `x` / `minus` / `more` 一起。

一张字形表一个名字，而 `folder` 同时是「在文件管理器中显示」和树里的文件夹行，`pin` 同时是
工具栏置顶与树上的置顶小图钉，`star` / `todo` 同时是工具栏按钮和侧栏的收藏/待办页标题。
分色靠**选择器**，不靠拆名字：`.se-shell .accent` 默认为 `currentColor`，只有
`.se-shell .cmd .accent` 与 `.se-shell .mi .accent` 覆盖成 `--sm-accent`，所以同一个名字
在树行里仍然是单色。

选择器写在 `.se-shell .accent`，不是 `.se-shell .ic svg .accent`：`Icon` 把 `className`
直接给 `svg`，有的调用点（`lib/client.js`）的 `svg` 自己就带 `.ic`，窄选择器在
那条路径上匹配不到。`.cmd.danger` 仍把强调半边退回 `currentColor`，危险按钮的两色字形
不会闪出蓝色。

### 5.5 功能入口：样式管整排，名单管单个

会话标题旁那排按钮（`SessionHeaderActions`）和插件加进 DSH 会话菜单的两行（`SessionMenuItems`）
共用一套文档形状：`shell.header.hidden` 记 `HEADER_ACTION_KEYS`（archive / favorite / todo /
reveal / delete）里关掉的，`shell.menu.hidden` 记 `MENU_ACTION_KEYS`（reveal / delete）里关掉的。
两张都是**排除表**：没写就画，所以以后版本新增一个入口，旧文档里不会出生即隐形。

样式与名单分开，是因为它们管的东西不同：`shell.header.style` 三选一（`auto` 按宽度决定要不要
文字、`icon` 只留图标、`off` 整排不画），名单只管单个按钮。`off` 时不画不等于忘掉——名单照旧存着，
改回 `auto` 时之前关掉的几项还是关着。子智能体本来只留 显示 与 删除（归档 / 收藏 / 待办是父会话的
事），和复选框叠着生效。

设置页把它们画成同一组（功能入口）：一排三档样式 chip + 每个入口一个开关。开关写的始终是**整份
名单**（整体替换，理由同 `keys.bindings`：JSON 里没有「删掉这一项」这种写法），`normalizeSettings`
用 `onlyKnownKeys` 按目录顺序筛掉未知 id 与重复，`mergeSettings` 只碰 patch 里出现的键，所以单改
样式不会顺手清空名单。

设置页同一组还有「隐藏官方删除」开关，缺省打开，写独立的 `shell.menu.hideOfficialDelete`，不参与名单的整体替换。DSH 的原生会话菜单由宿主私有注册表绘制，公开接口没有过滤或注销他人条目的入口，所以插件只做按范围限定的展示层隐藏：`SessionMenuItems` 在会话菜单里留下标记，`02a-native-menu-visibility.js` 只在这种 `[data-context-menu]` 内识别带危险修饰的宿主原生命令行，设 `data-se-native-menu-hidden` 交给样式隐藏同时暂时禁用键盘可达，并在设置切回、节点替换或卸载时还原；不改宿主动作、不吞事件，工作区和文件夹菜单不受影响。

插件自己的「在会话资源管理器查看」和「删除」也由宿主的原生菜单接口注册：有 `contextMenus` 的宿主上，`23-panel-dictionary-and-surfaces.js` 以 `order: 650` 把两项贡献进 `afterContent` 页脚，因此它们原生地排在归档（600）之后、官方删除（700）之前，复用宿主的行高、悬停和危险色，并由宿主按 DOM 顺序处理键盘导航；删除项绘制 DSH 原生 `workspace.delete` 使用的 `IconTrashOutlineRegular`（16 视图框、1px 非缩放方头描边、随危险文字继承 currentColor），不再用插件面板那枚粗圆头垃圾桶。两项仍受 `shell.menu.hidden` 名单控制，行文字从 slot 绑定的设置词典解析（与 `hdrDelete*` 弹窗一致）；图标组件直接返回 SVG，标记 `data-se-native-menu-own` 写在 SVG 自身上：宿主已把返回值放进 inline-flex 居中的 `.itemIcon`，再套一层行内 span 会形成按基线排字的行盒，把图标顶离文字中线。隐藏官方删除时据该标记放行插件自己的危险行。较旧宿主没有该接口时回退到原 `sidebar.workspaces.session.menu.item` 槽位行。

会话的删除确认来自 `askDeleteConfirm`：取消与确认都返回 `{ confirmed, direct }`，直接删除复选框每次打开都从 0 开始。勾选后标题栏、右键菜单和面板批量删除都把请求改成 `POST /purge { ids, direct: true }`，不再调用 `/trash`、不增加撤销栈，并按与回收站永久删除相同的逐项错误与记录清理提示报告结果；勾选时正文位置的说明会替换为 `directWarning` 并以红色强调删除后不可恢复，复选框旁的选项文字保持中性；取消勾选或重新打开即恢复普通消息。不勾时继续走回收站。回收站页的永久删除仍走原有的确认与删除路径。

入口本身仍是四个形态（`sidebar` / `ball` / `both` / `off`）。`off` 一个入口都不画，那时进来靠
`panel.open`（插件根那份全局 `keydown`，与按钮是否渲染无关）或 DSH 自己的设置页——
这正是想把界面收干净的人要的。

字形本身也不爱套框：`star`（收藏）是一颗裸星，`shortcut`（快捷方式）直接用「外部打开」那枚
出走箭头——快捷方式这一行本来就是在说「它指向别处」，和「外部打开」同义，分开画只会多一个要认的图形。

### 5.6 侧边栏：把宿主那一格换成自己的树

`sidebar.workspaces` 是**单占用**槽（宿主文档里写着「单槽即可替换」），`priority: -1` 让它压过
DSH 自己那一份。于是「自己的侧边栏」直接接管那一格：工作区与文件夹按本插件的树
展开，会话挂在各自的 home 下。

三条规矩，都是从 `dsh-better-workspace` 的教训里来的：

- **不声明子洞**。`sidebar.workspaces.directoryFlow` 之类是独占声明，重复注册会抛错并把自己静默
  注销——注册时包一层 try/catch，失败就留在原生列表，绝不把整个 fiber 带走。
- **默认原生**。侧边栏是宿主 chrome，静默接管的第一只 bug 会让人失去进入 DSH 的所有其他途径，
  所以 `shell.sidebar.mode` 默认 `native`，要换得明确说。
- **可逆**。切换按钮画在宿主「工作区」标题那一行，紧挨 搜索 / 视图 / 新建：那个 header 属于宿主的
  工作区浏览器，插件只能把它 portall 进去（`data-sidebar-workspace-header` 的最后一个子节点），
  所以「切换侧边栏」与宿主自己的按钮并排；树态没有这个 header，改由树头部那枚「回到原生侧边栏」
  负责回头。设置页把同一件事写成两档 chip，几个入口写的是同一个键。
- **重启即生效**。`installSidebarSwap` 装上槽位的第一件事是 `refreshSidebarMode()`：此前只有设置页
  保存时才读一次 `/settings`，存了 树状 重启之后仍先画原生列表，要再点一次切换按钮才回到树。
  读回来之前按 原生 画、读不回来就一直是原生——宿主 chrome 不猜。设置里那枚「树状侧边栏入口」开关
  （`shell.sidebar.entry`，默认开）只管宿主的「工作区」标题行还要不要挂那枚切换按钮：关掉之后
  模式照旧生效，树头部那张「回到原生侧边栏」还在，所以关掉不会把人锁在树里。

数据走 `/bootstrap`（树 + 会话一次拿全），展开状态是本地视图偏好，不进设置文档；当前高亮读
`uiWorkspace.mainReference.sessionId` 轮询——宿主只换引用对象，不发事件。`所有会话` 与 `回收站`
在树里被跳过：它们是面板页面，不是侧栏分支。

行尾的时间与宿主自己的行一致：会话行是它自己的活动时间，文件夹 / 工作区行是它底下最新会话的时间
（`latestTimesOf` 在 `24d-sidebar-swap.js` 里把每条会话的 `at` 沿 home 向祖先折叠；快捷方式行读目标，
空容器不画时间）。

行长得跟宿主的一样：高度、缩进、字号、圆角、选中底色全部读宿主的变量（`--dsh-sidebar-row-padding`、
`--dsh-workspace-indent`、`--dsh-sidebar-label-gap`、`--dsw-radius-md`、`--dsw-alias-*`），深度只是
`--se-depth`，不写死 padding-left——写死的话在深度 0 就和宿主自己的行对不齐。会话行一律按深度 0 画（顶格）：会话是容器的内容，不是树的又一层，宿主的会话行也把这一格留白；缩进只属于容器。会话行前面那 16px 是状态位：
挂着交互（等待批准 / 计划审查 / 等待回答）画警示点，跑着或带子智能体画绿环，有未读完成画绿点，安静的会话
不画点——尺寸照宿主的 `StateDot`：10px 的框里 6px 的核心（`inset:20%`），进行中是 14px 的环。状态来自 `uiSession.sessionStatus`，与面板的徽标是同一份答案（`withDshStatus`），所以两处不会互相
矛盾。当前打开的会话用主题色标注（名字、图标、状态位一起变色），它在树上经过的每一层文件夹用同一个主题色淡一档——「我在哪」是侧栏要回答的第一个问题。这里不用加粗：字重一变，整行字宽跟着动，而主题色恰好是宿主自己的选中行也在用的记号。强调色声明在 `.se-sbtree` 自己身上（`--se-accent`），不从 `.se-shell` 继承：这棵树画在**宿主的侧栏里**，面板作用域里的变量在这儿是空的；早先的落点框写作 `var(--sm-accent)`，解析成空之后连边框都不画，这是「拖进去没有任何高亮」的一半原因。

头部的度量是照宿主的工作区浏览器抄的，而且**一格不改**：36px 一行、28px 图标按钮、12px 标题，搜索是一个
**就地展开**的图标按钮（28px 圆点 → 32px 药丸输入框，展开时标题与动作让位），而不是树上方另起一个全宽输入框
——后者会把树整体推下去，读起来像贴在侧栏上的一张表单。树的行也是宿主的度量：32px 高、14px/20px 字、
15px 图标、16×20 的状态位、10px/16px 的尾部时间，标题左留 `--dsh-sidebar-label-gap`、右留 12px——一个侧栏里
能塞下多少会话直接决定它值不值得用，所以尺寸不比宿主多一像素，也不比它少一像素。摊开的药丸里放大镜只剩图标（22px、透明底、连悬停也不给底），不再顶着头部按钮那套 28px
方块；搜索关得掉：图标是开关，药丸右侧还有一个 ×（20px 方格、padding 归零，浏览器默认的 1px 6px 加行高会把它挤离中线），输入框里按 Escape 也关，且关闭时**连带清掉过滤词**
——收起控件却把树留在筛选结果里，看起来就是「关不掉」。会话行尾部是 10px 相对时间，悬停时让位给动作条；
工作区行的动作条是宿主的三个点（`renderFactorySlot('contextMenu.button', …)`）加一枚「新建会话」
（`uiWorkspace.startSession(homeWorkspaceId)`，工作区行与它里面的文件夹行都有；slot prop 里没有 `startSession`，
面板是自己注进去的，照 props 要只会永远得到「不支持」），两者都先 `stopPropagation` 再动手，点按钮不会顺带折叠分支，也不会顺带
打开会话。动作条里宿主那个按钮自带底色，在深色行上会显成一块发白的方块，所以 `.se-sbtree-actions > *`
统一把背景、边框、阴影清掉，悬停时才给一层淡色。
高亮每 250ms 读一次 `mainReference`，点行时先乐观置位再打开——侧栏跟不跟得上点击，是这类界面最先被
察觉的毛病。

相对时间的词是插件自己的（`刚刚` / `{0}分钟` / `{0}小时` / `{0}天` / `{0}个月`），不走宿主的
`time.*`。


两个新建入口都在树头部：`新建工作区` 按宿主自己的顺序走——`uiWorkspace.pickDirectory()` 选目录，再
`workspaces.create({ path })` 注册（目录选择器、注册表、磁盘事实都归宿主；宿主若真给 slot 传了
`requestAddWorkspace` 就优先用它）；`新建文件夹` 走插件自己的 `POST /folders`（名字用插件的对话框取，
Electron 里 `window.prompt` 返回 null）。右键菜单不自己画：宿主把 `useContextMenu` 作为标准 prop 交给每个 slot，`getTriggerProps`
绑在行上，会话目标就是宿主自己的 `{ kind: 'session' }`，工作区节点带上注册表 id 与目录——于是归档、pin、
重命名、复制 id 这些条目由宿主提供，插件只负责把行指给它。

换回原生列表等于让宿主的工作区浏览器重新挂载一次，而它把「搜索被请求过」的计数存在组件之外的
store 里，挂载时会把最后一次请求重放一遍——于是每次切回都带着一个打开的搜索框。那个计数没有
对外暴露，只能从可见处收尾：`collapseReplayedSearch()` 在切回后找到 header 里真正占位的输入框，
只在它为空时派发一次 Escape（宿主的输入框本来就用 Escape 清空并收起）。有查询内容时不动它。

树上有两件常用动作，都走面板已有的路由，侧栏不另立规则：

- **拖动换家**。会话拖到容器上 → `POST /sessions/placement` 且带 `move: true`（与面板的粘贴同一条调用）：
  同工作区里只是虚拟换家，落到另一个工作区行或它里面的文件夹时是**真搬家**，会话被拉进那个工作区；文件夹与工作区拖到容器上 →
  `POST /nodes/:id/move`（真搬家）。只有容器接、且只接它宣称的：`accepts.session` 收会话，
  `accepts.folder` 收文件夹。固定行分两种：未分组是真容器（宿主的 `holdsDirectories` 认它），目录拖上去照搬；
  收藏 / 待办 收的是**引用**——拖进去写 `POST /shortcuts { kind, targetId, parent }`（`kind` 取
  `session` / `folder` / `workspace`），会话、文件夹、工作区本身一步不动（`src/domain/tree-rules.js` 的
  `acceptsOf`、`src/domain/shortcuts.js` 的 `canHoldShortcuts`）。判据**不能只看 `accepts.shortcut`**：
  `canHoldShortcuts` 对除根目录 / 全部 / 回收站之外的节点都答 true，任何一个普通文件夹也「能收引用」，
  照它决定走哪条路，拖文件夹到文件夹就被当成「加个快捷方式」发 `POST /shortcuts`、本体一步没动。
  引用只属于**装不下本体**的容器，条件是「`accepts.shortcut` 为真，且 `accepts.folder` 与
  `accepts.session` 都为假」，即只剩收藏 / 待办，其余一律真搬家；工作区的引用存的是**原生 id**：`w-` 前缀由宿主自己补（`src/domain/shortcuts.js`
  用 `w-${targetId}` 回查），发树 id 会变成 `w-w-…`、报「没有可以指向的工作区」；
  回收站两样都不收。**引用行自己不参与拖动**：它是指针不是实体，宿主的 `POST /nodes/:id/move` 对快捷方式
  （`isShortcutNodeId`）改的正是 `shortcut.parent`（`src/domain/folders.js` 的 `moveNode`），拖它等于把
  指针搬到别处、目标原地不动，读到的人只会说「你怎么把快捷方式移动走了」；所以 `canMoveInto` 见
  `kind === "shortcut"` 直接返回 false（不给引导框），`beginPointerDrag` 也不在引用行上起步。
  载荷按行的**种类**发：会话发
  `{ sessions: [id] }`，容器发 `{ nodes: [id] }`——早先所有行都发 `sessions`，于是文件夹一到落点就被
  「既是会话又是节点」的过滤条件丢掉，拖文件夹在任何地方都没反应。
- **手势是 pointer 拖，不是原生 drag**。宿主侧栏里 `dragstart` 不可靠：按下那一刻的事件已经归宿主的行
  处理器，任意一次 `mousedown` 被 `preventDefault` 就把原生拖动一起带走。所以行上**不写 `draggable`**，
  `onPointerDown` 只记起点，位移超过 6px 才算拖动；行上带 `data-se-rowid`，拖动中用
  `document.elementFromPoint` 反查指针下是哪一行（行表放在 ref 里，指针移动不重渲染树）。原生 drop 仍然
  接：那一路来自面板（它发同一种 MIME `application/x-dsh-session-ids`），侧栏看不到面板里的按下，只能
  靠 drop 事件读 `dataTransfer`，模块里也留一份副本给没有 `dataTransfer` 的合成事件。
- **拖动时的提示分三层**：跟着指针走的虚线小 chip（`.se-sbtree-ghost`，`pointer-events:none`，所以
  `elementFromPoint` 不会打到它）、所有能接本次拖动的容器挂淡虚线引导框（`.is-drop-guide`）、指针下
  那一个换成主题色粗虚线框加淡底（`.is-drop`），被拖的行本身淡到 45%（`.is-drag-source`）。松手时先
  过 `dropReadyFor` 再发请求，之后那一次 `click` 用 `lastDragAt` 挡掉——拖动不会顺手打开或折叠行。
- **能落才亮**。引导框挂在 `canMoveInto` 为真的目标上，而不是只问 `accepts`：拖到自己身上、拖进自己
  的子树（会把分支剪下来）、落点就是它现在的父节点（没有东西可搬）、被拖的是固定行，一律不亮。宿主
  在 `POST /nodes/:id/move` 里用 `src/domain/tree-rules.js` 的 `canMove` 复核同一组条件，亮一个注定被
  拒的框等于许一个做不到的承诺。这组条件**不在这里再写一遍**：`canMoveInto` 只是薄包装，真正答题的是面板早有的
  `canDropInTree`（`src/client/10-breadcrumbs-and-rows.js`，树面板自己的高亮也用它），它读宿主的装饰
  （`accepts.folder` / `accepts.workspace` / `hasWorkspace`），再加上「不能落进自己的子树」这唯一一条与拖动
  有关的判断；侧栏只补两句自己的事：引用行不给框、落点就是现在的父节点不亮。搬家那一半同理：容器走
  `sendNodeMoves`（`src/client/13g-hook-drag-and-drop.js`，面板拖动的写入端也用它），一个节点一条
  `POST /nodes/:id/move`。早先侧栏自带一份规则和一份请求循环，两份各自漂移：规则那份把每个普通文件夹都
  当成「能收引用」，请求那份又把固定行一概拒绝——于是「移动什么都变成加快捷方式」。
  `根目录` 的虚线芯片另算：它挂在滚动列表**下面**而不是里面，放进列表时树一长它就掉到折叠线
  以下，「移动到根目录不高亮」其实是那个落点根本不在屏幕上。空中有容器就画出来（否则它时有时无，
  看着像坏了），芯片自己带 `data-se-rootzone`，指针停在它上面就算落点；只有真能上移
  （`dropReadyAtRoot`）时才点亮，否则压成 `is-muted`，列表那圈虚线引导框也只在真能上移时出现。
  会话那一路仍只问 `accepts.session`——会话的换家是 placement（带 `move: true`），重复放置是幂等的。
- **搜索**。树顶部一个输入框，按标题过滤；匹配到的是会话时，它上面的分支整条留下并自动展开——
  只筛顶层会把「文件夹名不匹配但里面有命中」的会话一起藏掉。
- **会话行的置顶与归档**。宿主自己的会话行尾部就有这两枚，侧栏照抄同一套宿主写：`POST /sessions/:id/pin|unpin`、
  `POST /sessions/:id/archive|unarchive`（`src/routes/sessions.js`），写完重读 `/bootstrap`，行上的
  `session.pinned` / `session.archived` 跟着换。置顶是**排序**不是搬家：行留在自己的容器里，只在同容器内
  排到最前（先比 `pinned`，再比活动时间）；静止时行尾显示一枚主题色小图钉，占的是时间那一格，悬停让给按钮。
  三枚按钮的次序照宿主的排法：三个点（宿主自己的 `contextMenu.button` 槽）、归档、置顶，静止时都藏在悬停里；
  每个都是一个 22px 的方格子（`padding:0;line-height:0;display:grid;place-items:center`，图标 `display:block`），
  因为宿主的菜单按钮自带 UA 内边距，混排时三个图标不在一条中线上。
  归档把行留在侧栏并压到 55% 不透明度：侧栏没有面板的「显示已归档」开关，一枚撤不回来的按钮只会把用户
  逼回面板，所以同一个按钮在归档行上变成「取消归档」。
- **快捷方式行**。引用行是宿主树里 `kind: "shortcut"` 的节点（`src/domain/shortcuts.js`，
  形状 `{ id, kind, targetId, parent, label? }`；宿主随行附一个 `ref`，指向解析好的目标树节点 id）。侧栏早先
  直接画 `node.name ?? id`，于是每一行都显示裸的 `s-…`，图标也落到 `glyphOf("shortcut")` 的默认文件夹上。
  现在名称与图标都过面板那两份解析器（`src/client/08-presentation-and-status.js` 的 `nodeLabel` / `iconOfNode`）：
  名称取目标的当前名字（目标改名，引用跟着变；目标没了才显示 失效的快捷方式），图标穿目标的字形（会话 = chat、
  工作区 = monitor、文件夹 = folder），名字后面贴一枚 快捷方式 小标签说清这是指针。会话的引用没有树节点可问，
  `nodeLabel` 的第三个参数 `sessionOf` 补上这一步。点击按种类分流：会话引用直接
  `uiWorkspace.openSession(targetId)` 打开目标会话；文件夹 / 工作区引用跳到真正的目录（`revealNode`）——
  目标自己有行，在引用下面再摊一份同一棵子树就是重复。引用行也不画展开箭头：宿主把目标的会话数镜像到
  `counts` 上（`src/domain/tree.js`），`count > 0` 曾让每个容器引用都顶着一个箭头，按下去却没有东西可展。
  `revealNode` 沿 `node.parent` 把祖先逐层展开、再展开目标自己，然后在列表里滚进视野并闪一下主题色
  （`.is-flash`）：否则「跳过去了」和「点坏了」在屏幕上没有区别。
- **跟着宿主实时刷新**。侧栏和面板读同一条 `sessions-changed` 流（`subscribeLiveUpdates`）：
  会话新建 / 改名 / 结束 / 被另一个窗口删掉时面板会重载，侧栏现在也重载，不用再按 刷新。300ms 去抖把
  一轮批次收成一次读取（`refresh` 标志单向粘性：窗口内任一事件要求走日志，这一次就读 `?refresh=1`）；
  `liveAnswer` 判为 `cosmetic` 的（只有运行集合变了）就地用 `withRunning` 重打 `running`，不重载。
  `visibilitychange` / `focus` 时补一次——窗口被重新看到时不能停在上次事件的答案上。此前侧栏只在挂载时
  读一次 `/bootstrap`、写完自己 `load(true)`，所以宿主里新开的会话要手点刷新才出现。
- **视图菜单**。宿主「工作区」header 上那枚漏斗菜单问两件事：分组方式（按工作区 / 按工作区树 / 单列表）
  与筛选会话（隐藏已归档 / 全部对话 / 仅显示已归档）。树接管了那个 header，这两问就得在这里答，于是
  刷新按钮的位置换成漏斗按钮，摊开的菜单照宿主分成 分组方式 与 筛选会话 两段，每段在右边的答案上打勾
  （勾用主题色，空位留 ⋯ 的宽度，两段才不歪）。能落地的分组只有 按会话树 ↔ 单列表 两档：按工作区就是
  宿主自己的列表，也就是隔壁那枚「回到原生侧边栏」；归档三档照抄宿主。选择存 `shell.sidebar.layout` /
  `shell.sidebar.archive`（`src/domain/settings.js` 的 `SIDEBAR_LAYOUTS` / `SIDEBAR_ARCHIVE_FILTERS`，
  默认 `tree` + `hide`），写入时三个字段一起发：存储层整组替换，只发一个会把另外两个打回默认。
  单列表是扁平的，置顶在前、按最近活动排；归档筛选在行生成处生效，容器计数跟着重算——宿主算的 `counts`
  把归档会话也算进去，不重算就会出现「写着 4、只画了两行」。刷新按钮让出这个位置，是因为实时刷新已经
  接管了它。

### 5.7 使用引导：一次八步，装完就问

- **什么时候问**。`shell.guide.seen` 存的是问过的版本号（`src/domain/settings.js`，空串表示从没问过）。
  `guideDecision(seen)` 只在记录**等于**当前 `GUIDE_VERSION` 时给 `idle`，其余一律 `offer`：这个记的是问过
  的那一趟，不是装过的版本。所以全新安装（空串）、从 1.3.0 上来的老文档、以及别的分支写下的、这个构建
  不认识的号（哪怕 1.9.9 这种更大的）都算「这一趟没看过」。只比大小会把后一种永久压住——退回旧构建、
  或换分支装的机器就再也见不到向导。以后发新版把 `GUIDE_VERSION` 换成本版的号，就是「每个大版本问一次」，
  不必再自己记「是不是首次」。关窗时才把版本写回去，
  中途被打断（崩溃、直接杀进程）下次还会问，这比丢掉一个没看完的向导要好。
- **挂在哪**。`GuideGate` 挂在 `src/client/18-panel-mount-and-sidebar.js` 的入口常驻区（`h(GuideGate)`，
  紧挨 `NotesGate`），不是面板里：面板要用户点开才有，向导得在用户还没点任何东西时就出现。它等 1400ms
  再读 `/settings`（启动那一阵请求正忙，早读会和 `apply(ctx)` 抢），然后 `portalFragment` 画在 overlay root 上。
- **每一步即时落盘**。不是走到最后一次性提交：中途关窗不该把前面选的全丢掉，而且 `open` / `entry` 两步
  还要同步内存里的 store（`openMode.mode`、`entryMode.set`），否则要等下一次读 `/settings` 才生效。
  侧边栏那步走 `setSidebarMode`（它一次写 `mode` + `entry`，存储层整组替换，只发一个会把另一个打回默认）。
- **遮罩那步**。用 dsh 的透明控件（把面板背景调透）时遮罩不拉满，后面的字会透上来、看不清。向导给
  「拉满 80%」与「保持当前」两个选择，写的是 `shell.modal.dim`；`GUIDE_DIM = 0.8` 与 domain 的 `MAX_DIM`
  是同一个数，改上限时两处一起改。已经勾上时再按一次就是取消（写回 0），选的是一枚开关，不是单选。
- **「如何切换」那张图**。不用 PNG：`GuideSwitchArt` 用 DOM 画一个迷你侧栏（同一套 token、主题色虚线按钮、
  编号圆点指向那个切换按钮）。外部图片在深色主题下会变成一块白，也无法跟着十种语言的界面文字翻译。
  图里只标一处入口：设置页里那个「第三方侧边栏」开关确实存在，但它和侧栏标题行不在同一个图层上，
  画进同一张图反而让人以为要两个一起按。
- **每一步都有一张图**（除了最后的完成页）。八步里七步有图，其中五步是新画的示意图（`GuideScene`，
  `src/client/13j-onboarding.js`：欢迎、打开方式、入口、侧边栏、遮罩），「如何切换」沿用 `GuideSwitchArt`，
  标签页那步由 `GuideStripArt` 画：一条横排的标签带（当前那枚带主题色底与下划线、圆点慢闪，一枚普通，
  一枚跑完亮绿点，各带一个 ×），带子下面画会话自己的标题行——这一行落在标题栏**上方**，所以图要画出那条
  分界；右边两条编号说明讲两种模式和圆点的含义。图里几乎不放字：字在标题、选项和字典里，图只用形状
  说明「在哪、多大、和谁比」，所以一张图跟着主题色走、十种语言共用。卡片会按当前选择点亮（`is-pick` = 主题色
  边 + 10% 淡底）：选「两个都要」时两张入口图同时亮，「关闭」时都不亮，遮罩那步按是否已拉满决定右边那张
  干净面板亮不亮。
  几处画法是有意为之：第一屏的图标就是插件自己的 `assets/icon.png`（走 `/ui/icon.png` 那条路由，
  读的是同一张图，不是另画一个）；第二种方式画的是**窗口本身**而不是窗口的位子——浮层是一块宿主窗口上
  再压一块窗口、独立窗口是两块并排的窗口，画成虚线框读者分不出这是两个图层；侧栏入口画成栏底的一整条
  按钮（画成小方钮读者会去侧栏顶上找），悬浮球按真实比例放大了一号。
- **标签页那步问两件**。先问开不开（`启用` / `暂不启用`），`picked.strip === true` 时才在下面多出一组
  「按最近会话排列（固定数量）」/「打开会话追加」——关着的时候问模式没有意义，两个选项也不该画。模式写的是
  `shell.strip.mode`（`choose("stripMode", …)`），和开关一样点一下就落盘；只发 `mode` 一个字段是安全的，
  因为 `mergeSettings`（`src/domain/settings.js`）对这一组是逐字段合并，设置页自己也是这么发的。
- **老用户只补问新的一步**。`guideStartStep(seen)` 决定向导从第几步开门：记录早于 `GUIDE_START_SEEN`
  （"1.3.0"）、或者根本没有记录，就从欢迎页走全趟；记录是 1.3.0 这种「老一趟问完了」的、或本构建不认识的号，
  直接落在这趟新增的那一步（`GUIDE_STEPS.indexOf("strip")`）上，走完就落进完成页；前面那几问不再重问
  一遍——抬版本号只为让新问题被看到，不该让老用户把答案重选五次。向后的「上一步」仍能翻回那几问，答案是
  文档里的现值。
- **最后一页是完成页**。`done` 是固定收尾的一步，只有两行字：标题「已完成基础设置，开始您的自由探索吧！」，
  下面一句「更多功能请详见设置」。不复述答案——每个选择在点下去的那一刻就已经落盘，复述只会变成一份排版
  更差的设置页，而页脚本来就有「完成并打开设置」。所以往后加一步时，新功能一律排在 `strip` 这类「新问题」
  的位置、`dim` 之前，用户走完新问题就直接落到这一页，而不是停在一个刚问完的问题上；从 1.3.0 上来的老用户
  只看得到标签页那一步和这一页。
- **最后一步的两枚按钮**。主按钮是「知道了」，旁边多一个「完成并打开设置」：关掉向导的同时
  `openNativeSettings("session-navigator", …)` 把 DSH 设置开在我们这一节上，省得用户自己去找。
- **和启动便条排个序**。两个弹窗都在启动时想开门，顺序是：向导先问，关掉之后才轮到更新说明。
  `src/client/20-settings-groups.js` 的 NotesGate 盯 `guideLayer` 的两个信号：`open` 是向导此刻在屏幕上，
  `settled` 是它已经定了（用户关掉、或判定没什么可问、或设置读失败放弃）。两个都不成立才去发
  `/release-notes`，期间每 400ms 回来看一眼；`GUIDE_HANDOFF_MS`（10s）只兜「设置一直读不回来」这一种，
  否则一份坏文档能把更新说明永久压住。所以升级上来的用户也是先看完向导、再看到这一版的新内容。
  `src/client/14-panel-open-tabs-filter.js` 的键盘闸也要带上 `guideLayer.open`，否则面板的快捷键会穿透到
  向导后面的树上。
- **文案的键是语义化英文 ID**。面板字典（`assets/i18n/*.json` 的 `panel` 段）里，十种语言共用同一组
  `区.名` 形式的键（例如 `guide.finishOpenSettings`、`guide.notNowWallpaper`），每份表的值才是这门语言的
  译文；`T(key, params)` 按当前语言查自己的表，缺键依次回落到英文表和键名本身。向导的几十句都写成
  `T("…")`，键必须先在十份词典里登记；`test/panel-copy.test.mjs` 要求每个 `T()` 的键都在英文表里且符合
  `area.name` 形状，`test/i18n-render.test.mjs` 要求十份表的键集合一致。带占位符的短句（如步数、保存失败、
  遮罩百分比）由 `check-i18n.mjs` 与 `panel-copy` 要求各语言条目的 `{name}` 集合与英文/中文一致。
## 6. 数据流

```
                       ┌─ L2 heads（sessions 目录 + zstd 第一帧）  ← 真相：存在性、id、cwd
reader.snapshot()  ←───┼─ L1 projcache（每会话小 JSON）            ← 便宜：标题、时间、计数
                       ├─ workspace registry（活服务 → 文件）      ← 归属、归档、置顶
                       └─ L0 manifest（上次的 L2/L1 答案）         ← 只对没变过的文件生效，省掉上面两路的 I/O
        ↓ 合并（domain/sessions.js）
        ↓ 叠加侧车（tree / annotations / trash index）
GET /bootstrap  →  一次往返把面板需要的全部东西给客户端
```

客户端**不重算任何规则**：`tree-rules.js` 在节点上装饰 `accepts` / `scope` / `ref` /
`hasWorkspace` / `homeWorkspaceId`，客户端只读这些字段、只沿 `children` 走两件事（子树、父链）。

两个 workspace 字段名字相近，含义不同，混用会出真 bug：`workspaceId` 只出现在工作区节点上，
意思是"**这个节点就是那个工作区**"（拖放据此区分搬 payload 与纯摆放）；`homeWorkspaceId` 每个节点
都有，意思是"**它属于哪个工作区**"——靠 `nearestWorkspace` 沿父链算出来，文件夹自己从不存这个 id。
`新建会话` 曾经读 `node.workspaceId`，于是站在文件夹里新建的会话全都落到了 DSH 的默认工作区。
`test/tree-mirror.test.mjs` 守着这条线：客户端可以留一个"拖拽时先灰掉"的谓词，但不能有第二套规则表。

工作区里的**文件夹**是 DSH 不认识的一层：`uiWorkspace.startSession(workspaceId)` 只接受工作区，
会话 id 也由 DSH 给，所以草稿不可能一次就落在文件夹里。面板因此分两步走：先
`POST /sessions/placement/pending` 记下"这个文件夹、这个工作区、以及此刻已有的会话"，
再让 DSH 开草稿；`host/pending-drafts.js` 轮询快照，把之后出现在同一工作区里的第一个
新会话写进 placement。判据全是"不是它"的理由：别的工作区、子智能体、回收站、已归档、
已经有 placement、或早于意图 3 秒以上。入口只在 `homeWorkspaceId` 有值的地方出现
（`canStartDraft`）：根目录、未分组、收藏 / 待办 / 回收站里都不显示，因为在那些地方
DSH 只会把草稿开进默认工作区。

归属（`workspaceId`）在 `domain/sessions.js` 里定，且**沿父链继承**：DSH 的
`workspace.sessionIds` 只登记用户从工作区打开的会话，子代理是父会话创建的，永远不在里面。
所以一个 `isSubagent` 且没有登记的会话，按 `parentSession` 向上找最近一个已归属的祖先，
继承它的 `workspaceId` / `workspaceTitle`；整条链都没有归属时才退回到 `cwd` 与工作区
路径的**精确**比较。fork 不是子代理（只有 `parentSession` + `isSeeded`），不参与继承。

子智能体的**操作**也绑定在父会话上，规则同样只在一处：`domain/subagents.js`。它回答三个问题——
`isBound`（能不能单独动）、`descendantsOf`（父会话走了谁跟着走）、`withDescendants`（级联的实际
id 列表）。路由侧统一用 `assertStandalone()` 拒绝单独操作（`subagent-unsupported`），回收站三条
路由再用 `withDescendants()` 把整条委派链一起带走；归档不写子会话，靠 `sessions.js` 的
`archivedUp` 从祖先派生。客户端只消费 `session-state` 里的 `subagent` 位，不自己判断。

**状态不在 `/bootstrap` 里。** 一行会话是"进行中 / 等待审批 / 已完成 / 空闲"这件事，只有 DSH
自己的客户端知道：`uiSession.sessionStatus` 是一个 `HostObservable`，插件用 `useSyncExternalStore`
订阅它（`useDshSessionStatus`），再用 `withDshStatus` 把 `pendingInteraction` / `running` /
`completionUnread` / 运行中的子会话数折进列表行，`statusOf` 按 DSH 的阶梯取第一档。这样侧栏和面板
看的是同一份内存状态，不必等下一次扫描，也不会各自推断出不同的答案——日志只回答"有没有过一轮"，
不再回答"这轮是不是断了"。

**而这份内存状态只有页面那一侧能读。** 独立窗口是另一个 Electron 进程：`uiSession` 在那里是 shim 的
空实现（`sessionStatus` 永远是 `null`），同进程的 `BroadcastChannel` 也到不了它。于是状态行要过
宿主总线：页面在快照变化时发 `session-status { rows }`，host 侧 `normalizeStatusRows` 重建数组再
播出去，窗口按自己的节拍读回来。发布点有两个——`useDshSessionStatus` 的
effect（面板挂着）与 `apply()` 里对 `uiSession.sessionStatus` 的订阅（独立弹窗模式，没有面板）。
细节见 [bridge-and-theme.md](bridge-and-theme.md) §7。

**页面这条路只靠推送不够，所以 host 也记一份。** 两个坑都在时间上，不在内容上：总线里的命令 30 秒后过期，
而页面在快照没变时不会重复播，于是「开得晚一点的窗口」问到的是一根空总线；反过来，
后台文档会被浏览器节流，页面**确实发了**的播报可能晚几分钟才到，窗口分不出「晚」和「没发」，
徽章就一直停在旧档，直到用户点回 DSH。`host/status-board.js` 只留最新一格快照（外加它自己的
时间戳 `at`）：`status-request` 由 host 立刻用缓存答，窗口每秒 `GET /bridge/status` 拉一次，
页面那一侧再加一个 1 秒的自查定时器（投影一遍、JSON 不变就不发）。窗口在挂载与回到前台时
另外发一次 `status-request`，页面收到就强制重播一遍，第一条状态不必等一个节拍。
窗口按 `at` 比较，晚到的旧快照不会把新的顶回去——推送和拉取本来就会互相超车。

## 7. 硬约束（写代码前先读这一节）

1. **零运行时依赖**。`dependencies` 为空，`peerDependencies` 只有 Cordis（optional）。
   React 由宿主提供，`assets/vendor/` 里的两个文件只给独立窗口用。
2. **运行时无构建，但产物由脚本生成**。`lib/client.js` 直接是浏览器可执行的文件，宿主不做任何
   编译。它由 `src/client/` 的分片（`manifest.json` 定序）用 `node scripts/build-client.mjs`
   拼出来，**不进仓库**：CI 在跑测试前先构建，`npm test` 通过 `pretest` 构建，`prepack` 构建进
   tarball。`--check` 保留给本地——它回答"磁盘上这份产物还是不是当前分片的"，直接跑
   `node --test` 时会由 `test/client-bundle-drift.test.mjs` 替你问一次。
3. **拆的是源，不是模块系统**。模块加载器只给一个 factory，所以分片在构建期被拼进同一个
   factory 体，运行时仍是单文件、没有模块加载器。新增客户端代码写进对应分片并在
   `src/client/manifest.json` 里定序；`lib/client.js` 由脚本重写，手改会在下一次构建时
   被覆盖（它不在仓库里，所以也没法提交一份改过的产物）。
4. **绝不背着 kernel 写 DSH 的存储**。标题、归档、置顶、派生都调 DSH 自己的服务
   （`src/host/actions.js`）。两个受控例外：`host/move.js` 移动会话文件并重写 header 的 `cwd`
   （必须同时走 registry 的写路径，否则下次启动会话就丢了），`host/trash.js` 把会话目录整体
   移进/移出回收站（DSH 与插件对"它不在了"的理解因此天然一致）。两个例外都用"先记账、后动手"
   兜住崩溃：回收站写 `pending` 条目，移动写 `move-journal.v1.json`，启动时各自对账。
5. **侧车可删**。`tree.v1.json` / `annotations.v1.json` / `settings.v1.json` /
   `trash/index.v1.json` 只存 DSH 不知道的东西；删掉它们不会丢会话。
   `move-journal.v1.json` 是例外：它记录的是**正在进行**的一次移动，正常情况下是空文件（不存在）。
6. **服务探测全部防御式**。缺服务只降级一个功能（`/bootstrap` 的 `capabilities` 会告诉客户端
   哪些不可用），不能让整个插件挂掉。
7. **副作用都要挂 `ctx.effect`**，否则热重载会漏掉清理（路由 dispose、主题 observer、桥订阅、
   helper 进程）。

## 8. 文档地图

| 文件 | 内容 |
|---|---|
| [README.md](README.md) | 索引、阅读顺序、三条最容易违反的约定 |
| [api.md](api.md) | 全部路由、信封、错误码 → 状态、revision 契约 |
| [data-directory.md](data-directory.md) | 数据目录解析、侧车文件、原子写、七步迁移 |
| [tree-and-placement.md](tree-and-placement.md) | 树结构、R1–R5、节点 id、快捷方式、虚拟放置 |
| [bridge-and-theme.md](bridge-and-theme.md) | 浮窗 ↔ 独立窗口的命令总线与调色板同步 |
| [component.md](component.md) | Electron 组件：下载或借用运行时、校验、安装、独立窗口进程 |
| [testing.md](testing.md) | 测试矩阵与怎么跑 |

历史文档（已移出仓库、未随仓库保留：`交接文档.md`、
`实现粗规划.md`、`规划.md`、`独立窗口复刻规格.md`、`重构方案-核心UI复用.md`、
`session-manager-prototype.html` 等）。它们描述的是开发过程中的计划，与当前代码有多处不一致，
**不要照着它们改代码**——这正是这套文档改为"照代码写"的原因。
