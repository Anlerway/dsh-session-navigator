# HTTP API

所有端点都挂在 `/session-navigator/api` 前缀下，由 `src/index.js` 的 `ROUTES` 表定义、
`handle()` 分发。共 **83 条**。

## 1. 信封

```jsonc
// 成功
{ "ok": true, "result": <任意 JSON> }
// 失败
{ "ok": false, "error": "给人看的消息", "code": "给机器分支的稳定码" }
```

- 只有 `code` 是契约，`error` 的文案随时可以改。
- 响应头固定 `Cache-Control: no-store`。
- 请求体上限 8 MiB，非 JSON 或超限都是 `bad-request`（`src/http.js`）。
- 空 body 解析成 `{}`。

**九条路由不写信封**，它们自己接管响应：`GET /bridge/events`（SSE）、`GET /export`（文件），
以及七个静态资源（`GET /ui` 与六个 `/ui/*`，见 §4.10）。`handle()` 在 `headersSent` 后不再追加信封。

## 2. 通用约定

### 乐观锁：revision

四份侧车文档各自带单调递增的 `revision`。写入时客户端声明"我基于哪个版本"：

| 写法 | 例子 |
|---|---|
| HTTP 头 | `If-Match: "12"`（引号可有可无，空标签 `""` 表示不表态） |
| body 字段 | `{ "revision": 12, ... }` |

弱标签 `W/"12"` 按 `12` 读——它声明的就是那个版本，只是允许内容被等价改写；`*` 与空标签
一样表示不表态，回落到 body。给了**不是版本号**的值（`If-Match: abc`、`1, 2`）是 `400
bad-request`：一个写错的头不该变成"最后写入者赢"。

两者都不给 = 最后写入者赢（单窗口用户的预期）。给了但落后 = `409 revision-conflict`，
客户端应重新拉取后重试。实现见 `src/index.js` 的 `expectedRevision()`（读期望值）与 `src/store/sidecar.js`（比对）。

### 迁移守卫

数据目录迁移期间（`api.migration !== null`），**除 `/datadir*` 之外的所有非 GET/HEAD 请求**
一律 `409 migration-in-progress`（`handle()` 在进 handler 之前的迁移守卫）。否则写入会落进正在被复制的旧目录。

### id 约定

| 前缀 | 含义 | 例子 |
|---|---|---|
| `f-` | 固定节点 | `f-root` / `f-all` / `f-favorites` / `f-todos` / `f-trash` / `f-ungrouped` |
| `w-` | DSH workspace 的投影节点 | `w-<workspaceId>` |
| `d-` | 用户文件夹 | `d-k3f9ab12` |
| `s-` | 快捷方式 | `s-k3f9ab34` |
| 无前缀 | 原生 id（会话 / workspace） | `01J…` |

`f-` 与 `w-` / `d-` 由 host 生成；快捷方式的 `targetId` 永远是**目标自己那套 id 空间**里的 id
（文件夹 `d-…`、workspace 去掉 `w-`、会话原样），这样解析时不用猜。

## 3. 错误码 → HTTP 状态

`src/index.js` 的 `statusFor()`。DSH 原生的命名空间码原样透出，不翻译。

| code | 状态 | 含义 |
|---|---|---|
| `bad-request` / `gateway/bad-request` | 400 | 参数缺失或形状不对 |
| `session/title-invalid` / `workspace/name-conflict` | 400 | DSH 拒绝的标题 / 重名 |
| `subagent-unsupported` | 400 | 子智能体会话不能单独操作：它跟随父会话（见 §3.2） |
| `session/not-found` / `workspace/not-found` / `trash-not-found` | 404 | 目标不存在 |
| `session-not-found` / `workspace-not-found` / `node-not-found` / `trash-not-found` | 404 | 同上，连字符拼写；树、注解、放置这些插件自己的路由用这一套 |
| `component-not-installed` | 404 | Electron 组件未就绪 |
| `wallpaper-not-found` | 404 | 媒体路由被要了一张不在本机库里的 Wallpaper Engine 壁纸，或还没上传过的自定义壁纸 |
| `target-exists` / `session-active` / `session-corrupt` | 409 | 目标已存在 / 会话在跑 / 日志损坏 |
| `workspace/session-active` | 409 | workspace 里还有在跑的会话 |
| `revision-conflict` | 409 | 乐观锁失败 |
| `tag-library-full` | 409 | 标签库满了（120），先删掉不用的再加（§4.2） |
| `datadir-same` / `datadir-not-empty` / `migration-in-progress` | 409 | 数据目录迁移的三种拒绝 |
| `component-busy` / `component-in-use` | 409 | 组件正在被别的操作占用 / 窗口开着不能删 |
| `nothing-pending` | 409 | 一键补齐时所有会话都已经有描述和标签了（没有可干的活） |
| `ai/no-fields` | 409 | 模型没被要求写任何字段——三个开关全关了，调用没有意义 |
| `nothing-to-apply` | 409 | 点了「应用」但记录里那个字段是空的 |
| `too-many` | 413 | 一次要求生成的会话超过 `MAX_BATCH = 500` |
| `llm/MISSING_CREDENTIAL` / `llm/INVALID_CREDENTIAL` / `llm/AUTH` | 401 | 模型服务拒绝了这个 profile 的凭据 |
| `llm/RATE_LIMIT` / `llm/QUOTA` / `llm/ACCOUNT_QUOTA` | 429 | 被限速或额度用完 |
| `llm/CONTEXT_WINDOW_EXCEEDED` / `llm/empty` / `llm/tool-only` / `llm/no-finish` | 422 | 会话太长 / 模型两次都没吐字 / 模型只想调用工具（请求里并没有工具） / 流没有以 `stop` 结束 |
| `ai/bad-answer` | 422 | 两次尝试都没给出要的 JSON 对象（或缺少要的字段），回答已丢弃、没有写半成品 |
| `nothing-to-summarize` | 422 | 这个会话没有可读的对话（只剩注入上下文或空日志） |
| `llm-unavailable` | 501 | 该 profile 没有 `llm` 服务或没有可用模型 |
| `confirm-required` | 400 | 清除数据没拿到 `DELETE`，一个字节都没动（§4.12） |
| `reset-refused` | 409 | 数据目录不可用（根目录 / `~/.dsh` 或它的祖先），既然是清空就更不能动（§4.12） |
| `component-disk-full` | 507 | 磁盘不足 |
| `disk-full` | 507 | 同上的通用码（写文件时 `ENOSPC`） |
| `io-error` | 500 | 数据目录读不了（`ENOENT`/`EACCES`/`EIO`… 被翻译成这个，不再冒充 `bad-request`） |
| `internal-error` | 500 | 代码自己炸了（`ReferenceError`/`TypeError`/`SyntaxError`）：同样是「不再冒充 `bad-request`」，客户端不该被告诉是自己请求写错了 |
| `move-incomplete` / `move-rollback-failed` | 500 | 跨卷拷贝不完整、回滚没做完——会话**没有**被删，见 `move.js` |
| `trash-rollback-failed` | 500 | 删除搬完文件后 DSH 拒绝解绑登记，且搬不回去——payload 在回收站里，可以恢复 |
| `update-unreachable` | 502 | 连不上 npm registry，或它的 `latest` 响应不是带版本号的 JSON（更新检查，见 §4.11） |
| `open-failed` | 502 | 系统浏览器拉不起来（Star / Issue 链接） |
| `capability-missing` | 501 | 该 profile 缺这个服务 |
| `registry-detach-failed` | 409 | DSH 的工作区登记拒绝了这次解绑，删除已整体撤销，会话原样留在原处 |
| `cross-site` | 403 | 跨站写请求（`Sec-Fetch-Site: cross-site`） |
| `unsupported-media-type` | 415 | 写请求没用 `application/json`，或原始上传用了表单类型 |
| 其它（含 `ui-asset-missing`） | 500 | 未预期的服务端故障 |

### 3.1 写请求的同源约束

路由挂在 DSH 自己的端口上，没有 token，所以浏览器里任何一个页面都能往这里 POST——
响应它读不到，但 `POST /trash/empty` 已经生效了。`src/index.js` 的 `assertSameOrigin()`
用两个浏览器自己加、脚本伪造不了的信号堵住这条路（只对 `GET`/`HEAD` 以外的请求生效）：

- `Sec-Fetch-Site: cross-site` → `403 cross-site`；
- `Content-Type` 不是 `application/json` → `415 unsupported-media-type`。JSON 不是
  CORS 的"简单内容类型"，跨站带这个头发请求会先触发预检，而 DSH 不应答预检。
- `POST /wallpaper/custom` 是唯一例外：它的 body 就是文件，不能是 JSON。这里拒绝的是
  `text/plain`、`application/x-www-form-urlencoded`、`multipart/form-data` 这三种表单类型
  （它们不需要预检）；`image/*`、`video/*` 与没有 content-type 的本地请求照常放行。

插件自己的前端一直带 `content-type: application/json; charset=utf-8`，所以不受影响；
上传壁纸时带的是文件自己的 `image/*` / `video/*`。
用 curl 手工调写接口要显式加这个头：

```bash
curl -X POST -H 'content-type: application/json' -d '{"ids":["s1"]}' \
  http://127.0.0.1:63334/session-navigator/api/trash
```

没有 `Sec-Fetch-Site` 的请求（curl、脚本、本机工具）照常放行——它们不是跨站浏览器请求。

### 3.2 子智能体的绑定

子智能体是父会话一次委派的产物，DSH 仍然把它写成完整的会话目录，但它不是用户可以
单独处置的会话。规则集中在 `src/domain/subagents.js`，路由侧只有一个入口，即 `src/index.js` 的 `assertStandalone(api, ids)`：

| 操作 | 子智能体 | 为什么 |
|---|---|---|
| 读 / 打开 / 导出 / 显示位置 | 允许 | 只读 |
| 删除、还原、清空 | **允许**，唯一例外 | 回收站只搬这个子会话自己的 payload，还原能原样放回，父会话的委派记录仍然指得到一个真实目录；父会话删除时整条链照样一起走（`withDescendants`） |
| 剪切 / 复制 / 移动 | 拒绝 | 搬走子会话等于把它提升成独立会话，父会话的委派历史就断了 |
| 收藏 / 待办 / 重命名 | 拒绝 | 这些字段描述"用户的会话"，而子会话属于父会话的那次运行 |
| 归档 | 拒绝；由父会话派生 | `sessions.js` 的 `archivedUp` 让子会话跟着祖先的归档态，写一条 per-child 记录会让"这次运行归档了"变成 N 条事实 |
| 派生（fork） | 拒绝 | 分叉是给会话开副本，子会话没有可开的东西 |

`isSubagent` 由 header 决定（`origin === "subagent"`，或 `origin === null && delegationDepth > 0`），
**不是** `parentSession` 非空：fork 也带 `parentSession`，但它是用户要的独立会话，所有操作都正常。
客户端在 `session-state` 的响应里拿到同一个 `subagent` 位，据此隐藏按钮、只读行菜单，并给行
加 `bound-row`/`chk-bound` 标记——隐藏是礼貌，上面这张表才是规则。只有删除不走这张表：
行菜单、头部按钮条、DSH 侧栏菜单都保留「删除」/「还原」/「永久删除」，一个不想要的子智能体
不必再为了删掉它而先删父会话。

实机核对：子会话在面板行菜单里确实出现「删除到回收站」并走通；但
`uiWorkspace.openSession` 不肯为子会话开对话页，桥命令退化成"打开面板"，所以头部按钮条
这段过滤是防御性的——DSH 压根不会给子会话挂 `conversation.session.header.actions`。能用的一直是
行菜单（面板内）这条路径。

## 4. 路由

### 4.1 快照与设置

| 路由 | body / query | 返回 |
|---|---|---|
| `GET /bootstrap` | `?refresh=1` 跳过 TTL | 见下 |
| `GET /settings` | — | `{ settings, revision, capabilities, dataDir, version }` |
| `PUT /settings` | 局部设置文档 | `{ settings, revision }` |
| `GET /theme` | — | `null` 或 `{ mode, tokens, at }` |
| `POST /theme` | `{ mode?, tokens? }` | 同 `GET /theme`（调色板真的变了才广播 `theme-changed`） |

`GET /bootstrap` 是面板唯一的一次往返（`src/index.js` 的 `ROUTES` 里同名 handler），字段：

```jsonc
{
  "hello":       { "plugin": "dsh-session-navigator", "schema": 1 },
  "capabilities":{ /* 见 src/capabilities.js */ },
  "workspaces":  { "workspaces": [ { id, title, path, sessionIds, createdAt, updatedAt } ] },
  "sessions":    [ /* 合并视图 + home + homeOverride */ ],
  "trashed":     [ /* 回收站条目，按删除时间倒序 */ ],
  "tree":        { /* 节点表 + sessionHome + sessionPlacement + pins + quickAccess + revision */ },
  "tags":        { /* 使用索引：tag → 会话 id 列表 */ },
  "tagLibrary":  [ /* 共享标签库（创建序）+ 仅被使用的标签 */ ],
  "favorites":   [ /* 会话 id */ ],
  "todos":       [ /* 会话 id */ ],
  "settings":    { /* 归一化后的完整设置文档 */ },
  "revisions":   { "tree": 7, "annotations": 3, "settings": 1 },
  "stats":       { /* 扫描统计 */ },
  "scannedAt":   1730000000000
}
```

`sessions[]` 的 `home` 是它显示在哪个容器节点里，`homeOverride` 表示这是侧车的虚拟放置而非
DSH 自己的归属。两者都由 host 算好，客户端不重放规则。

`tree.nodes` 上每个节点除 `accepts` / `scope` / `ref` / `hasWorkspace` 外还带 `homeWorkspaceId`：
**它属于哪个工作区**（沿父链找最近的工作区，工作区节点就是它自己，没有归属是 `null`）。
这与 `workspaceId` 不是一回事——后者只出现在工作区节点上，意思是「这个节点就是那个工作区」。
文件夹节点从不存 `workspaceId`，客户端要判断「在这个位置新建的会话该归谁」时读 `homeWorkspaceId`。

这个字段由插件从日志里读出（`src/sources/logfacts.js`），DSH 不提供：

| 字段 | 含义 | 从哪来 |
|---|---|---|
| `blank` | 从未开始过一轮对话的会话 | 日志里没有 `turn/start`。DSH 的 projcache 也记这个，但它只覆盖 DSH 自己列过的会话；插件走目录扫描，所以以日志为准，读不到时回落到 projcache，两者都没有就是 `null`（未知，不隐藏） |
读取成本：`blank` 只在日志较小时读全文（≤256 KB），较大的日志只读头部 64 KB 的几帧，
读不到就报未知而不是报空。结果按 `path|size|mtime` 缓存，所以只有正在写的那个会话会被重读。

日志只回答这一个问题。会话是否正在跑、某一轮是否被切断，插件都不推断——DSH 自己在内存里
只有一个 `running`（`packages/api/session-controller/src/list.ts`），面板报同一个答案
（列表的状态阶梯见 §5.1），没有 `interrupted` 这种自造字段。

更新检查、缓存清理和三个项目链接在设置页的「关于」组里，单独记在 §4.11。

`GET /settings` 单独存在，是因为设置页挂在面板之外，不该为渲染一个表单付一次全量扫描。
`PUT /settings` 收**局部**文档（`{ shell: { modal: { dim: 0.2 } } }` 合法），未知键被
`mergeSettings` 丢掉，不落盘。

快捷键没有自己的路由，它就是设置文档里的一组键——而且只存**覆盖**：

| 键 | 缺省 | 含义 |
|---|---|---|
| `keys.bindings` | `{}` | 命令 id → 和弦；值是 `null` 表示这条命令被解绑，没出现的 id 用构建时的缺省 |

- 命令表与和弦语法在 `src/domain/keymap.js`（`KEY_ACTIONS` / `normalizeChord` / `resolveBindings`），
  客户端有一份同构拷贝（`lib/client.js` 的 `KEYMAP_ACTIONS`），两份由 `test/keymap-client.test.mjs` 逐条对照。
- 和弦写作 `[mod+][ctrl+][alt+][shift+]<键>`，修饰键顺序固定。`mod` 在 macOS 上是 ⌘、别处是 Ctrl；
  `ctrl` 是字面上的 Control——Mac 上 `⌘K` 与 `⌃K` 因此是两条命令，Windows 上是同一个键。
- 冲突按命令表的顺序裁决：先认领的留下，后来的解析为 `null`，并作为 `{ id, chord, resolved, owner }`
  出现在设置页的提示里。
- `PUT /settings` 的 `keys.bindings` 是**整体替换**，不做逐键合并：客户端总送整张覆盖表，`{}` 就是
  恢复全部缺省。逐键合并能解绑却再也回不到缺省——JSON 表达不了「删掉这一项」。
- `normalizeKeyBindings` 丢掉未知 id、写不成和弦的值，以及和缺省完全相同的覆盖（它没说任何新话，
  只会挡住以后版本改缺省值）。

入口和功能点也一样，只存"关掉了什么"，而且名单与样式分开：

| 键 | 缺省 | 含义 |
|---|---|---|
| `shell.entry.mode` | `sidebar` | `sidebar` / `ball` / `both` / `off`（全部关闭：一个入口都不画，靠 `panel.open` 快捷键或 DSH 设置页进来） |
| `shell.header.hidden` | `[]` | 会话标题栏里关掉的按钮，取值是 `HEADER_ACTION_KEYS`（archive / favorite / todo / reveal / delete），按目录顺序存 |
| `shell.menu.hidden` | `[]` | 插件加进 DSH 会话菜单的两行里关掉的那几行（`MENU_ACTION_KEYS`：reveal / delete） |
| `shell.menu.hideOfficialDelete` | `true` | 是否隐藏 DSH 原生会话右键菜单底部的官方删除行；只影响会话菜单的显示与键盘操作，不改变宿主的官方删除 API，也不隐藏插件自己的删除或回收站。DSH 0.4.1-alpha.2+ 提供官方会话删除；插件不接管或改写宿主注册的动作，只按 `data-context-menu` 内是否有插件标记限定范围 |
| `shell.strip.enabled` | `false` | 会话标题栏上方那条会话标签条的开关；只有真正的布尔值才画，手改的字符串当关 |
| `shell.strip.mode` | `opened` | 标签页列什么：`recent` 最近用过的会话（按 `updatedAt` 倒序），`opened` 本窗口打开过的会话（按打开先后从左到右，除最后一枚外各带关闭按钮；关掉当前标签会退到左边最近的标签，左边没有才退右边；列表只活在前端，重启即空） |
| `shell.strip.limit` | `12` | `recent` 模式最多画几个标签，取值 3–20；设置页里是一个数字输入框，按下回车或离开焦点才写，越界按最近的边界算，空着或填的不是数字就保持原值。存进去的值无论如何都夹在 3–20，非数字回缺省 |

- 两张名单都是**排除表**：没写就画。以后版本新增一个入口，旧文档里不会出生即隐形。
- `shell.menu.hideOfficialDelete` 是独立的布尔开关（不参与名单），缺省 `true`：不想让两个删除入口并排时由它隐藏宿主那一行；设为 `false` 立即恢复。`mergeSettings` 只改补丁里出现的菜单键，所以旧客户端只送 `hidden` 也不会把开关重置。
- `shell.header.style` 仍是 `auto` / `icon` / `off` 三选一，和名单互不影响：`off` 只是整排不画，
  名单照旧存着，改回 `auto` 时关掉的那几项还是关着。
- 写名单是整体替换（同 `keys.bindings` 的理由），`normalizeSettings` 按目录顺序筛掉未知 id 与重复；
  `mergeSettings` 只合并 patch 里出现的键，所以单改样式不会把名单清空。

### 4.2 标签

| 路由 | body | 返回 |
|---|---|---|
| `GET /tags` | — | `{ tags, library }` |
| `POST /tags` | `{ tag }` | `{ tag, library, revision }` |
| `DELETE /tags/:tag` | — | `{ tag, library, revision }` |

删除库里的标签**不会**把它从会话上摘掉——那些会话仍然带着它，只是不再出现在候选列表的库段。

库有上限（`TAG_LIBRARY_LIMIT = 120`）：满了回 `409 tag-library-full`，消息说明「标签库最多 120 个标签，
先删掉不用的再加」，不会静默丢掉这一次添加。只存在于会话上、还没进库的标签不占这个额度。

### 4.3 会话注解

| 路由 | body | 返回 |
|---|---|---|
| `PATCH /annotations/:id` | `{ tags?, note? }` | `{ id, annotation, revision, tags, favorites, todos }` |
| `GET /session-state/:id` | — | `{ id, favorite, todo, archived, trashed }` |

`PATCH` 的 `annotation` 在该条目已被清空时是 `null`——注解不存"空壳"，一旦没有任何信息就整条删除。

`favorite` / `todo` **不在**这条路由的 body 里：收藏和待办是树上的快捷方式（`f-favorites` / `f-todos`
两个固定节点的子项），注解文档只放标签与备注。传这两个键回 `400 bad-request`，消息指向 `POST /shortcuts`；
旧版本写进注解文档的标志由 `migrateFlagsToShortcuts` 一次性搬成快捷方式（`src/host/flags.js`）。
所以响应里的 `favorites` / `todos` 读的是树（`shortcutSessionTargets`），不是注解文档；两份都是**成员表**，
同一个会话被两条快捷方式指到也只出现一次。
未知会话 id 回 `404 session-not-found`，不写孤儿条目。

`:id` 必须是合法会话 id（`isAnnotationId`：非空、≤ 上限、不在 `__proto__` / `constructor` /
`prototype` 里、只含 `[A-Za-z0-9._:-]`），否则 `400 session id is not a valid id`。注解文档用会话 id
当键，`__proto__` 会写原型，条目不会出现——补丁静默消失、接口却回报成功，所以这一层在路由和
`patchAnnotation` 里各挡一次。

`GET /session-state/:id` 是给 DSH 自己的会话标题栏和行菜单用的：它们没有 bootstrap 快照，
只想知道三个布尔，其中 `favorite` / `todo` 同样按树上的快捷方式判（`src/domain/session-state.js`）。`trashed` 有两个来源（本插件的回收站索引，或 DSH 报告的 `trashed`），
任一为真即"不在"（`src/domain/session-state.js`）。

### 4.4 树：文件夹、快捷方式、置顶、快速访问、放置

| 路由 | body / query | 返回 |
|---|---|---|
| `POST /folders` | `{ name, parent? }` | `{ id, folder, revision }` |
| `PATCH /folders/:id` | `{ name }` | `{ id, folder, revision }` |
| `DELETE /folders/:id` | `?lift=0` 拒绝而非上提 | `{ ...结果, revision }` |
| `POST /shortcuts` | `{ kind, targetId, parent?, label? }` | `{ id, shortcut, revision }` |
| `DELETE /shortcuts/:id` | — | `{ removed, revision }` |
| `POST /nodes/:id/pin` | `{ pinned?: boolean }` | `{ nodeId, pinned, revision }` |
| `POST /nodes/:id/quick-access` | `{ quickAccess?: boolean }` | `{ nodeId, quickAccess, revision }` |
| `POST /nodes/:id/reorder` | `{ order }`（数字或数字字符串） | `{ nodeId, order, revision }` |
| `POST /quick-access` | `{ ids }`（整条顺序，首行在前） | `{ order, skipped, quickAccess, revision }` |
| `POST /nodes/:id/move` | `{ parent }` | `{ nodeId, parent, revision }` |
| `POST /sessions/placement` | `{ ids, parent?, move? }` | `{ ids, parent, revision, sessionPlacement, moved, failed }` |
| `POST /sessions/placement/pending` | `{ parent }` | `{ parent, workspaceId, since, expiresAt }` |

- `DELETE /folders/:id` 默认把内容**上提到父节点**（`lift` 默认 1）；`?lift=0` 时若文件夹非空
  则拒绝。同时会连带删掉指向该文件夹的快捷方式——指向已删节点的行比没有这行更糟。
- `POST /shortcuts` 的 `kind ∈ {folder, workspace, session}`，永远是**引用**，绝不移动目标。
- `POST /folders` 撞名不报错：同一父节点下已有同名（`trim` + 小写比较）时自动编号成 `名称 (1)`、
  `名称 (2)`……，响应里的 `folder.name` 才是最终名字，客户端提示要用它。改名（`PATCH`）与移动仍然拒绝重名。
- `POST /nodes/:id/move` 先过 `canMove()`（`src/domain/tree.js`），不合法直接带规则码抛错。
- `POST /nodes/:id/reorder` 写同级里的名次（`order`），文件夹、快捷方式与 workspace 都吃这一条；
  workspace 的名次落在 `workspaceOrder[workspaceId]`（裸 id，树推导读的就是这个键），也就是左栏 目录 的顺序；
  写成 `workspaceOrder["w-<id>"]` 的名字不会被读到，所以写入时顺手清掉。不是数字时 `400 order must be a number`；
  节点不存在时 `404 node-not-found`——workspace 只活在登记表里，不查一遍就会给一个没人画的行写名次。
- `POST /sessions/placement` 默认只写侧车的 `sessionPlacement`，**不动文件**：DSH 从 header 的
  `cwd` 推导会话归属，改它意味着搬 payload。`parent` 省略 = 清除覆盖。
  能接受会话的容器是「未分组」、任何工作区，以及**工作区里的普通文件夹**（`acceptsSessions()`，
  `src/domain/tree-rules.js`）——最后一种就是工作区内的再分类。工作区外的文件夹仍然拒绝。
- 落到**工作区行或工作区内的文件夹**上，语义分两种：
  - 会话已经属于那个工作区：纯虚拟摆放（同上），一个树写入就够。
  - 会话属于别的工作区：请求带 `move: true` 时，host 先按 `/move` 的事务把 payload 搬进
    目标工作区（工作区行本身就是目标，文件夹取其所属工作区；重写 header `cwd`、换 registry 登记），
    再写 placement 把它摆到工作区行或文件夹里。落点是工作区内的文件夹且没带 `move: true`
    时回 `400 bad-request`（这个文件夹只接受它所在工作区里的会话）；落点是工作区行且没带
    `move: true` 时仍只回一个虚拟摆放，跨工作区的覆盖不会成立，行仍按会话真实归属显示。
  `move: true` 的响应多两个字段：`moved` 是真正搬过去的 id，`failed` 是 `{ sessionId, code,
  message }` 行（例如 `session-active`）。搬失败的会话**不写 placement**，保持原来的归属；
  整批都搬不动时沿用 `/move` 的约定直接抛错，不回一个 200 空结果。
  客户端把「剪切→粘贴到工作区内的文件夹」和拖放都走这条路，撤销时先清 placement、再按原
  workspaceId 把 payload 搬回去（见 `placeSessions`）。
- `POST /sessions/placement/pending` 是**意图**，不是写入：它只说「下一步会在 `parent` 这个
  文件夹里新建一个会话」，并附上此刻已经存在的会话 id 作为基线（响应里的 `since` 是主机时钟）。
  DSH 的 `uiWorkspace.startSession(workspaceId)` 只认工作区、且会话 id 由它自己决定，所以文件夹
  内的落位只能**等会话出现之后**补一条 placement（`src/host/pending-drafts.js`）。命中条件是：
  同一个工作区里、基线里没有、`createdAt` 不早于 `since` 减 3 秒（两条请求走的是不同的线，草稿
  可能快一点）、不是子智能体 / 回收站 / 已归档、且没有已经写好的 placement。一个文件夹同时只留
  一条意图（再点一次就是覆盖），120 秒后作废——点一下却没建会话的用户，不该让十分钟后他
  自己在 DSH 侧栏建的会话跑进这个文件夹。父节点在此期间被删掉，意图跟着丢弃。
  容器校验与 placement 相同（存在、能接受会话），除此之外还要求它在某个工作区里：
  未分组能装会话但装不进草稿，那边回 `400`（这个位置不在任何工作区里，DSH 没法在那里新建会话）。
- `POST /nodes/:id/quick-access` 只写侧车的 `quickAccess[id]`（`quickAccess: false` 删掉它），只有真实容器能当书签
  （`isBookmarkable`：文件夹还在的 `d-…`，或 `w-…`），否则 `400 this node cannot be bookmarked`。视图、收藏 / 待办、快捷方式都不是「地方」——它们在左栏
  已经是一行。节点本身不在了是 `404 node-not-found`，pin 同样先查这一条。它和 `POST /nodes/:id/pin` 是两件事：pin 是**在本来的带子里排前面**，quick-access 是**同一容器多一个
  入口**（共用一张表时，置顶一个文件夹会把它从 目录 里挪走）。
- `POST /quick-access` 一次写整条带子，**请求就是整份快照**：加一个（把容器拖到带上）、重排（把一个书签拖到另一个上）、
  删一个（把最后一行拖走）都是同一句话
  「现在就是这个顺序」，所以没有「移到第 N 位」这种单行接口。`ids` 里没出现的书签会被删除；不合法或已消失的
  id 被**跳过**而不是 400（手势来自一棵活的树，一条过期行不该作废整个动作），`skipped` 报出被跳过的 id，
  `order` 只含真正写进去的行。`ids` 不是数组时 `400 ids must be an array of node ids`，不会把整条带子清空；
  只想删一行时用 `POST /nodes/:id/quick-access { quickAccess: false }`。

### 4.5 会话操作

| 路由 | body / query | 返回 |
|---|---|---|
| `POST /sessions/:id/rename` | `{ title }` | `{ sessionId, title, seq }` |
| `POST /sessions/:id/archive` | `{ stopActivity?: boolean }` | `{ archivedSessionIds }` |
| `POST /sessions/:id/unarchive` | — | `{ archivedSessionIds }` |
| `POST /sessions/:id/pin` | — | `{ pinnedSessionIds }` |
| `POST /sessions/:id/unpin` | — | `{ pinnedSessionIds }` |
| `POST /sessions/:id/fork` | `{ atSeq?: number }` | `{ sessionId, parentSessionId }` |
| `POST /sessions/:id/log-path` | — | `{ path, name }` |
| `POST /sessions/:id/reveal-file` | — | `{ path, opened }` |
| `POST /move` | `{ ids, target: { workspaceId }, copy? }` | `{ results }` |
| `POST /trash` | `{ ids }` | `{ trashed, skipped, errors }` |
| `POST /restore` | `{ ids }` | `{ restored, skipped, errors }` |
| `POST /purge` | `{ ids, direct? }` | `{ purged, skipped, errors, official, records, recordsError }` |
| `POST /trash/empty` | — | 同上（清空时 `ids` 来自整个回收站索引） |
| `GET /export` | `?sessionId&format=md\|jsonl&download=1` | 文件本体 |

前六个都是**DSH 自己的概念**，走 DSH 的服务（`src/host/actions.js`），插件不落盘：

- 改名追加一条用户署名的 `session/title` 事件并压制自动标题生成；随后显式 flush 投影缓存，
  否则新标题最多要等 5 秒（缓存默认 200 事件 / 5 秒节流）。
- 归档不搬文件，只在列表里降级；有会话在跑时需 `stopActivity: true`。
- `fork` 省略 `atSeq` 时与官方默认一致：从最后一个完成的回合继续。
- 派生失败的子代理会话返回 `subagent-unsupported`。
- 所有"单独改存储"的路由（`PATCH /annotations/:id`、`POST /move`、`POST /sessions/placement`，
  以及改名 / 归档 / 置顶这一组会话动作）先过 `assertStandalone`：ids 里只要有一个子智能体就整单拒绝
  `subagent-unsupported`，不做"跳过后继续"。规则在 `src/domain/subagents.js`，理由在 §3.2。
- `/trash`、`/restore`、`/purge` **不过** `assertStandalone`：删除是子智能体唯一能单独做的写操作
  （见 §3.2）。它们仍然用 `withDescendants` 把父会话的整条委派链一起带走，所以删父会话会连带
  删掉子会话，删子会话只影响它自己和它自己的下级。
`POST /purge` 的 `direct: true` 跳过「先放回收站再清空」：会话先进入回收站的安全备份，再在同一把队列里立即按普通清空处理；成功不会留下回收站条目，失败则保留可恢复的备份并逐项返回错误。`direct` 缺省或不是 `true` 时仍只处理已在回收站里的条目。

DSH 0.4.1-alpha.2+ 提供官方会话删除时，永久删除交给 `deleteSession`，插件自己的备份仍是权威副本：先把原 payload 暂存到 DSH 看得见的位置并写入 journal，只有回执明确列出被删 id 才确认；根会话成功后按回执清理随同级联的子会话。抛错、回执缺失或结果无法探测时备份与 journal 保留，接口返回 `official-delete-failed`、`official-delete-unconfirmed` 或 `official-delete-pending`，不把未确认当成成功。旧宿主或没有官方能力时照旧直接删插件备份。`official` 列出本次由 DSH 官方路径删掉的根会话，`records` / `recordsError` 是随后清理插件侧车记录的结果；会话失败与记录清理失败可以同时出现。

`POST /move`（`src/host/move.js`）是唯一会**改会话文件**的操作：重写 header 的 `cwd` + 搬目录
+ 换 registry 登记，三件事一个事务；只有其中一件成功会导致下次启动找不到会话。
`copy: true` 写第二份独立会话（新 id），不移动原会话。有会话在跑时拒绝（`session-active`）——
DSH 还握着旧路径的写句柄，从底下挪走会损坏尾部。只是被打开、没有在生成的会话可以搬：先冲刷
（缓冲的事件要跟着走），再关掉那个空闲写句柄（不关的话 Windows 根本不许改名），搬完再解绑，
面板下一次打开会读到新位置的日志。同样不 dispose fiber，理由和删除一样。

`POST /sessions/:id/log-path` 是"复制文件路径"：只解析不打开，把会话日志的绝对路径交给面板写剪贴板。
回收站里的会话也答得出来（走索引），所以它和 `reveal-file` 共用同一套解析、却不碰操作系统。

`POST /sessions/:id/reveal-file` 是"跳转至文件位置"：在资源管理器/Finder 里**选中**该会话的日志文件本身，
不是它所在的目录。客户端只送 `sessionId`，路径由 host 解析（`sessionLogFile`）：活着的会话取快照里的
`logPath`，已进回收站的会话取 `<dataDir>/trash/<trashId>/<原文件名>`（回收站索引记着
`originalLogPath`）。两处都查不到就 `session-not-found`，不做猜测。它和 `POST /reveal-path` 分开，
是因为后者的白名单只认目录。

Windows 上还多两件事，都是踩过的坑（`src/host/actions.js`）：

- **分隔符**：`C:/x/y` 交给资源管理器的 `Explore` 找不到窗口，交给 `explorer.exe` 会打开"文档"。
  所以只在实际调系统时把 `/` 换成 `\`（`nativePath`），返回值仍是调用方给的原样路径。
- **前台**：窗口"打开了"和"用户看见了"是两件事。脚本会 `ShowWindow`+`SwitchToThisWindow`+
  `SetForegroundWindow`，再用 `GetForegroundWindow()` 比对句柄，最后输出一个状态词：
  `opened`（新建并到前台）/ `focused`（复用已有窗口并到前台）/ `behind`（存在但没抢到前台）/
  `activated`（只能按标题激活，未验证）/ `none`（根本没窗口）。面板按这个词决定提示文案，
  `behind` 会明说"窗口没有到前台"，不再拿"已打开"糊弄。
- **为什么不用 `explorer.exe /select,`**：这条路在本机不通——正斜杠被 shell 直接拒绝（`E_INVALIDARG`），
  而命令行交接走 DDE，DSH 进程是提权的（`WindowsPrincipal.IsInRole(Administrator)` 为真）驱动不了
  非提权的资源管理器，于是它退回去打开"文档"。原生 API 把这两个坑一起绕开。

**三级顺序**（`src/host/actions.js` 的 `revealOnWindows`，前一级成功就不再往下走）：

1. **shell API**（首选，`src/host/native-reveal.js`）：`SHOpenFolderAndSelectItems`（shell32）。这就是
   资源管理器"在文件夹中显示"和 Electron `shell.showItemInFolder` 用的那个调用——由 shell 自己开窗
   并置前，实测 42–57 ms（进程内第一次 155 ms），不产生任何外部进程。Node 没有内置 FFI，所以经
   `koffi`（Node-API 预编译绑定，不需要编译器）调用；绑定缺失、平台不是 Windows、或调用失败时
   该模块返回 `null`/`{ok:false}`，自动落到下一级——**缺绑定只损失速度，不损失功能**。
2. **常驻 PowerShell**（`src/host/reveal-agent.js`）：`Shell.Application.Explore` + 前台验证，冷启动
   约 1.8 s，之后每次 130–180 ms。只有在第 1 级不可用时才会在面板打开时预热。
3. **DSH `openWorkspacePath`**：最后兜底。反过来做过（先 DSH），结果是**没有桌面宿主的构建里它会正常
   resolve 而什么也不做**——面板提示"已打开"，桌面上却没有窗口。DSH 的返回值不能证明窗口出现过。

`POST /sessions/:id/reveal-dir` 是"在文件管理器中显示"：打开会话的工作目录 `cwd`；会话没记过
`cwd` 时退到日志所在目录。同样只收 `sessionId`，不让调用方自己给路径。

`move` 是**逐条**的：一条搬不动（`session-active`、目标目录被占、payload 中途消失）不会取消
其余，`results` 里每条是 `{ sessionId, ok, code?, message?, ... }`。两种例外是整单错误：
目标 workspace 解析不了时，一条都不动（`bad-request` / `workspace-not-found`）；
**全部**失败时把第一条错误抛出来，避免回一个全是 `ok: false` 的 200——客户端只看信封的
`code`，看不了逐条结果。

`POST /trash` 的 `ids` 必须是非空数组，否则 `400 ids must be a non-empty array`：「删 0 个」不可能是用户的意思，
多半是勾选状态丢了。它也是真移动：会话目录离开 DSH 的 sessions 树，**并且**从 DSH 的工作区登记里解绑
（`workspace.json` 的 `sessionIds`，见 `src/host/registry.js`）——两件缺一不可。面板列的是磁盘，登记没解绑时
目录搬走了行就没，DSH 自己的侧栏却还画着它，开着的会话连标签页都留着；那正是「删了还在」的样子。
登记拒绝解绑时整条删除回滚（`registry-detach-failed`）：宁可没删，也不留一个删了一半的会话。
恢复反过来做同一件事：文件搬回去之后把 id 绑回原工作区，绑不回去只说明 DSH 侧栏少一行（header 的 `cwd`
已经指不回工作区目录），不影响恢复本身。

删一个 DSH 还开着的会话，是把它从宿主手里拿回来，顺序不能变（`src/host/live-session.js`）：
`cancel` → 等 `whenIdle` → 摘掉 agent 登记行 → 冲刷日志 → 关掉 persistence 那个写句柄，然后才搬目录。
最后一步是新的关键：只开不跑的会话在宿主的 tracker 里仍有一个 `access: "write"` 的句柄，
Windows 不允许改名一个里面还有打开文件的目录，光重试永远等不到——这就是「打开过一次，从此再也移不动」。
agent 的 fiber 却一次都不 dispose：`scope.dispose()` 会连带卸载宿主建 agent 的那个 Cordis scope，
之后每一次新建会话都撞 `cannot create effect on inactive context`，直到重启。
宿主**从没打开过**的冷会话（本进程里没有 Session 实例）删完还得自己补一条 `api-session/removed`：
DSH 只为活会话把 `session/disposed` 转发成这条事件，冷会话没人替它发，面板那一行就留到下次重启，点开即「无效」。
同样是逐条的：`trashed` 是搬走的，`skipped` 是本来就在回收站或没有日志的，`errors` 是搬失败
的（`session-active` 等），三者合起来正好是请求的 id 集合。并发删除同一会话时，先在文档锁里
认领条目（`pending: true`）再搬文件，后到者看见条目已存在就记 `skipped`，不会各写一个 trashId
再把对方的条目录掉。
恢复按 `original → workspace → ungrouped` 三级阶梯落地（见 [data-directory.md](data-directory.md)）。
`POST /restore` 是**逐条**的：某一条恢复不了（目标路径又被占了、payload 中途消失）不会取消整批，
失败的那条进 `errors: [{ sessionId, code, message }]` 并同时计入 `skipped`，其余照常恢复。

`GET /export` 的 `format` 只认 `md` 与 `jsonl`，其它值是 `400 unknown export format: …`，不会退回默认格式。
对回收站里的会话返回 `session/not-found`——payload 已经不在 DSH 的树里了，
回收站只留一份描述。导出**容忍正在写入的尾部**（`readArtifact(…, { tolerateTail: true })`）：
最后一个不完整的帧或半行被丢掉，前面的完整事件照常导出。读来重写的路径（move/trash）不能
容忍——它必须保留每一个字节的去向。

文件名按**码点**截断到 80（`Array.from(...).slice(0, 80)`），不是 `slice(0, 80)`：后者按 UTF-16
切，标题末尾是 emoji 时会切出孤立代理项，`encodeURIComponent` 随即抛 `URIError`，一次导出变成 500。

导出的是**说过的全部内容**：用户的消息、助手的回复、工具调用与它们的输出。三类东西被当成
"没人说过的话"去掉，并在文件头部逐类写出条数，方便读者对账：DSH 每轮注入的上下文（`user/message`
里 `data.source.kind` 不是 `user` 的那些：时间戳、运行上下文、技能目录、审批提示……）、系统提示、
`developer/message` 的工具清单变更。用户消息没有 `source` 字段时按老日志处理，算用户说的。

**surfaceOp 与压缩只报告，不过滤。** 真实日志里 `surfaceOp` 是字符串 `"append"` 或
`{op: "replace", startSeq, endSeq}`（含端点），DSH 压缩一次长会话会把整段——实测一次 4094 个、
一次 4638 个事件，其中 480/499 次工具调用——换成一个 `source.kind = "compact-checkpoint"` 的摘要
消息。若按掩码把这段丢掉，一次 26 条用户消息、1142 次工具调用的会话只导出 5 条消息与 163 次调用，
正是"导出不全"的来源。所以导出**保留**被替换的片段、在片段起点写一行 ⚠ 注记、把摘要按
`## 上下文压缩摘要`（标注"由 DSH 自动生成，不是用户原话"）单独成段，并在头部报出被替换与被剪
（`compaction/prune` 的 `shadowedSeqs`）的事件数。`maskedSeqs` 因此只用来打注记，不再当过滤器；
它的范围有上界（`MAX_MASKED_RANGE = 100_000`），日志里写 `to: 1000000000` 不会循环十亿次。

助手消息的内容在 `data.message.content` 里（不是 `data.content`），工具调用既有 block 又有独立的
`tool/call` 事件，按 `callId` 去重；时间戳读顶层 `time`（不是 `at`）。读错任何一条都会让整类
内容静默消失。

Markdown 默认带工具调用与输出，单条输出超过 `toolResultLimit`（4000 字符）时截断并注明"完整输出见
JSONL 导出"；JSONL 一条回合一行，参数与输出全量。思考过程（`reasoning`）两种格式都默认不写。

渲染时不认识的 block 类型不会让整条消息消失：它被写成一个可读的占位块，所以一条只含图片或
只含工具结果的助手消息仍然出现在 md 与 jsonl 里。

### 4.6 workspace

| 路由 | body | 返回 |
|---|---|---|
| `POST /workspaces/:id/rename` | `{ title }`（也收 `{ name }`） | `{ workspaceId, title }` |
| `POST /workspaces/:id/delete` | — | `{ workspaceId, deleted }` |
| `POST /workspaces/:id/path` | — | `{ path, name }` |
| `POST /workspaces/:id/reveal` | — | `{ path, opened }` |
| `POST /reveal-path` | `{ path }` | `{ path, opened }` |

删除 workspace 只删登记：目录和所有会话日志都在，会话回落到未分组（与 DSH 原生删除语义一致）。
`reveal` 在资源管理器里定位目录；workspace 没有记录路径时 `bad-request`。

`POST /workspaces/:id/path` 是"复制目录地址"：只解析路径、不碰操作系统，和
`POST /sessions/:id/log-path` 成对——一个给文件，一个给目录。面板因此可以把地址粘到编辑器、
终端或另一台机器的对话框里，而不必在宿主所在的那台机器上开窗。

`POST /reveal-path` 只接受**本插件已经列出的目录**：某个会话的 `cwd`，或某个 workspace 自己的
`path`（`src/index.js` 的 `knownDirectory`）。其他路径一律 `400 path is not a directory this plugin
knows about`——客户端只会送它正在显示的会话的 cwd，所以这条路由不该是一个"打开任意路径"的通用原语
（`\\host\share` 交给资源管理器是凭据泄露面，不是便利）。子目录不算：比对的是完整路径，不是前缀。

### 4.7 数据目录

| 路由 | body | 返回 |
|---|---|---|
| `GET /datadir` | — | `{ current, recorded, defaultDir, atDefault, restorable, fromEnv, exists, sizeBytes, contents }` |
| `POST /datadir/inspect` | `{ target }` | `{ target, current, defaultDir, isDefault, exists, writable, sameVolume, mode, sizeBytes, currentSizeBytes }` |
| `POST /datadir/migrate` | `{ target, mode? }` | `{ target, mode, steps, revision }` |

`inspect` 是预检，不碰任何东西：目标必须是绝对路径、不是文件系统根、不是当前目录、可写、
且不含另一套安装。盘符不存在（`Z:\\nope`）也是 `400 bad-request`，不是"不可写"——那台机器上根本没有那条路。
`mode` 由是否同卷决定（同卷 `move`，跨卷 `copy`），`move` 是唯一会删旧目录的模式。
`POST /datadir/migrate` 的 body 只带 `target`：`mode` 以预检算出来的计划为准，请求改不动它。
迁移开始先关闭正在运行或待预热的独立窗口 helper，等它退出后再复制；关闭失败返回 `400 bad-request`，不创建目标。迁移期间启动增强暂停，结束后重新核对预热。

`GET /datadir` 的 `restorable` 决定设置页要不要画「还原至默认位置」：已经在家（`atDefault`）
或位置被 `DSH_SE_DATA_DIR` 钉住（`fromEnv`）时为 `false`。`inspect` 的 `isDefault` 表示目标
就是默认目录——一次还原；只有这种目标允许它剩下的那个 `.location` 指针（详见 data-directory.md §6.1）。
详见 [data-directory.md](data-directory.md)。

### 4.8 Electron 组件

| 路由 | body | 返回 |
|---|---|---|
| `GET /component/status` | — | 见下 |
| `GET /component/scan` | — | `{ home, candidates, current }` |
| `POST /component/install` | `{ source?, borrowed? }` | 同 status |
| `POST /component/cancel` | — | 同 status |
| `POST /component/remove` | — | 同 status |
| `POST /component/retry` | — | 同 status（续传已有 `.part`） |

status 的形状（`src/component/manager.js` 的 `status()`，整个 state 加上算出来的几个字段）：

```jsonc
{
  "phase": "absent | downloading | verifying | extracting | ready | error",
  "source": "reuse | borrowed | null",
  "borrowed": "借来的运行时绝对路径（source=borrowed 时，否则 null）",
  "receivedBytes": 0, "sizeBytes": 0,
  "approxDownloadBytes": 157455369, "approxDiskBytes": 383650096,
  "canRemove": false, "pendingCleanup": 0,
  "error": "上一次失败的原因（phase=error 时）"
}
```

`POST /component/install` 只认两个键：`source`（`mirror` / `github`，缺省走镜像）与 `borrowed`（一份借来的
运行时路径，来自 `/component/scan`）。别的键一律 `400 unknown install option: …`——下载是 150 MB 的动作，
一个拼错的键不该换来一次下载。`POST /component/retry` 收同一个 body（续传）。

`GET /component/scan` 列的是**别的插件已经装好的** Electron（只 `readdir`，不写、不 `stat` `.asar`），
`candidates` 每项是 `{ root, binary, electronVersion, hasDefaultApp, hasApp }`，按版本降序；`current` 就是 status，
扫描不受下载影响（不走同一把锁）。`POST /component/install { borrowed }` 借用其中一份：写自己的
`helper-app` 和一条 `borrowed` 记录，**不往被借的树里写任何东西**；路径在数据目录内、或不是能启动的
Electron 时回 `400 component-borrow-invalid`（用户选错了，不是服务器坏了）。
`sizeBytes` 对借来的运行时恒为 0——体积是别人的，也不值得为它遍历几百 MB。细节见
[component.md §8](component.md)。

用轮询代替 SSE：唯一会变的数字是下载百分比，而看它的那个页面只开几秒。
`remove` 会先关掉独立窗口（`component-in-use` 的替代路径），并在删不掉时把路径记进
`pending-cleanup.v1.json`，下次启动 sweep。

### 4.9 桥与独立窗口

| 路由 | body / query | 返回 |
|---|---|---|
| `POST /bridge/commands` | `{ kind, payload? }` | `{ seq, kind, listeners }` |
| `GET /bridge/events` | `?since=<cursor>` | SSE 流 |
| `GET /bridge/poll` | `?since=<cursor>` | `{ cursor, commands }` |
| `GET /bridge/status` | — | `{ rows, at, cursor }` |
| `POST /detached/open` | — | `{ open: true, ... }` |
| `POST /detached/close` | — | `{ closed, wasOpen }` |

`kind ∈ {open-session, new-session, reveal, refresh, open-settings, lang-changed, session-status, status-request}`
（`src/host/bridge.js` 的 `WINDOW_COMMANDS`），payload 只接受 `sessionId` / `workspaceId` / `scope` 三个字符串字段，各自
截断到 200 字符（`lang-changed` 例外：它只带 `lang`，值先经 `normalizeLang` 归一，十种语言码
`zh` / `en` / `ja` / `ko` / `de` / `fr` / `es` / `ru` / `pt` / `zh-hant` 通过，`ja-JP` 归成 `ja`，`zh-TW` 归成
`zh-hant`，`it-IT` 丢掉）。其它 kind
一律 `bad-request`——桥是一根窄管子，不是插件的遥控器。

两个 `status` 相关的 kind 是会话状态的跨进程通道（窗口跑在 shim 上，`uiSession` 是空实现，
`BroadcastChannel` 又不出进程）：

```jsonc
// 页面 → host → 窗口：一次快照变化
{ "kind": "session-status", "payload": { "rows": [{ "id": "session-…", "running": true, "pending": "approval", "completed": false }] } }
// 问一句「现在的状态行是什么」：窗口挂载时与回到前台时各发一次，host 用状态板缓存直接答
{ "kind": "status-request", "payload": {} }
```

`rows` 由 `normalizeStatusRows()` 重建（`src/host/bridge.js`）：只认四个键，`id` 截 200、`pending`
只认 `approval` / `plan-review` / `question`、两个布尔只认 `true`，最多 500 行；缺 id 或三样信号
都没有的行被丢掉。原因是它决定另一侧画哪个徽章，把未知的等待类型猜成已知的，等于凭坏数据挂上
「等待审批」。`status-request` 带什么都会丢。窗口在挂载与回到前台时发它；页面若收到这条，
就用 `publishStatusSnapshot(undefined, true)` 立刻重播一遍手里的快照（`force` 跳过去重），
这样刚打开的窗口不必等下一个节拍，host 也会同时用下面那份缓存回答。

Host 自己也留一份：收到 `session-status` 时把 `rows` 连同到达时间存进状态板
（`src/host/status-board.js`），发布出去的那一帧带 `at`。于是

- `status-request` 由 Host 立刻用缓存回答，同时页面自己也重播一遍快照，问的人两条路都拿到；
- `GET /bridge/status` 把同一份缓存交出来，窗口每秒拉一次——它不等谁去发，也不依赖
  「页面这一侧还醒着」。

缓存只有一格、没有历史：快照就是全部现状，某条状态不在列表里，正是徽章该消失的方式。`at` 是
**快照自己的时间**（不是响应时间），窗口按它比较，晚到的旧快照不会把新的顶回去——推送与拉取会
互相超车，没有这个时间戳就会出现「明明刚显示等待审批，又被改回空闲」。页面这一侧另有一个
1 秒的自查定时器：投影一遍、和上次的 JSON 比一次，变了才发，用来兜住「观察源没有通知」这种
静默漏报。

`listeners` 是发布那一刻的订阅者数量；窗口自己也算一个，所以 `listeners <= 1` 等于「没有别人在听」
（窗口据此判断「已在 DSH 主窗口打开设置」这句话还成不成立）。

反过来，host 自己会发三种不需要窗口请求的命令：`window-open` / `window-closed`（窗口生命周期）、
`theme-changed`（调色板变了）、以及每次写请求成功后的 `changed { path, method }`。
`changed` 只发一次、不分接收方，两份 document 收到都只是重读一次 `/bootstrap`；`/bridge/`、
`/component/`、`/detached/`、`/datadir/`、`/search/`、`/summarize`、`/cache/`、`/theme`、
`/update`、`/about/`、`/release-notes` 这些前缀下的写入不发（理由见
[bridge-and-theme.md](bridge-and-theme.md) §2）。

`GET /bridge/events` 先发 `event: ready`（带当前 `cursor` 和允许的 kinds），再补发
`since` 之后的命令，之后是实时的 `event: command`；每 15 秒一条 `: keep-alive` 注释帧。
命令帧带 `id: <seq>`，重连时服务端先读 `Last-Event-ID` 头，URL 里的 `since` 排在它后面；订阅者
上限 32，满了回 `503`；`res.write()` 返回 `false` 时直接结束流，让客户端带 `Last-Event-ID`
重连，避免缓冲涨下去。细节见 [bridge-and-theme.md](bridge-and-theme.md)。

`GET /bridge/poll` 是同一根总线的第二个入口：流会静默死掉（文档被节流、连接一端以为还在、
宿主重启过），客户端每 4 秒按游标补问一次，`since` 缺省或非数字按 0 处理。两条路径并存，
`seq` 让重叠的那一帧只执行一次。总线**不再**因为「没有 SSE 订阅者」就不发布：轮询读的是
同一根总线，那扇门一关，兜底也就不起作用了。

`POST /detached/open` 在组件未 `ready` 时返回 404 `component-not-installed`。

### 4.9.1 壁纸选择与跟随本机 Wallpaper Engine

独立窗口底下的画面（见设置页「独立窗口」组）有两种来源：

- `mode: "engine"`（默认）：跟随本机 **Wallpaper Engine 桌面软件**的壁纸库。`engineId` 为空时跟随软件当前的桌面壁纸，设成某个 `we-…` id 时固定用那一张。
- `mode: "custom"`：用户在设置里上传本机图片或视频，由本插件托管并提供字节。

宿主直接读 Wallpaper Engine 自己的安装目录和 Steam 工坊目录，**不经过任何 DSH 壁纸插件、不调用其它插件路由，也不向正在运行的 Wallpaper Engine 进程发指令**；它只读文件，不修改软件的资料库或配置。检测方式：查注册表 `HKCU\Software\WallpaperEngine` 的 `installPath` 与 `Steam App 431960` 的卸载项定位安装根，要求里面有 `config.json` 或 `projects/`；随后读安装根所在 Steam 库的 `steamapps/workshop/content/431960`、`steamapps/libraryfolders.vdf` 里列出的其它库，以及 `projects/myprojects`、`projects/defaultprojects`。每个工程读 `project.json`，只收带可用 `preview` 图片的条目；`type` 为 `video` 且 `file` 是 mp4 / m4v / webm / mov / ogv 时，实际画面是该视频。网页与场景工程默认只显示预览图（不运行其程序，GIF 预览仍会播放）；只有用户已手动下载并校验安装 WebWallGL 运行时，且引擎壁纸总开关已启用，宿主才按需提供只读工程文件并用 WebWallGL 实时渲染；视频工程始终直接播放原视频。运行时默认不安装、不自动下载，打开设置页，只切换总开关、选择壁纸或保存任何其它设置都不会触发下载，只有显式调用 `POST /wallpaper/runtime/install` 才下载、校验并发布；`DELETE /wallpaper/runtime` 可手动卸载。整个壁纸功能沿用原仓库结构：宿主 `src/host/wallpaper-engine.js`、`src/host/webwallgl.js`，路由 `src/routes/wallpaper.js`、`src/routes/wallpaper-live.js`，独立窗口脚本与页面 `assets/detached/wallpaper.js`、`assets/detached/wallpaper-live.js`、`assets/detached/wallpaper-live.html`，样式 `assets/detached/window.css`，设置面板与词典 `src/client/19-settings-page.js`、`src/client/i18n.js`；仓库根没有单独的 `wallpaper/` 目录（数据目录里的 `wallpaper/` 只存用户上传图和可选手动安装的运行时）。`preview` / `file` 只接受工程目录里的纯文件名，带目录部分就忽略。

壁纸条目用工程目录绝对路径（Windows 下先小写）的 sha256 前 16 位加 `we-` 作不透明 id。软件当前选哪张来自安装根的 `config.json`：取 `selectedwallpapers` 中显示器名按数字序排第一的那台，其 `file` 所在目录映射到库条目。库列表扫描结果缓存 5 秒、安装位置缓存 30 秒，当前选择每次都重读，所以切换后独立窗口最迟下一次轮询就能看见。运行环境不是 Windows、找不到软件或没有可展示条目时 `available` 为 `false`。

| 路由 | body / query | 返回 |
|---|---|---|
| `GET /wallpaper` | — | `{ file: { file, name, bytes, type, modified } \| null, mode: "engine" \| "custom", engine: 条目 \| null }` |
| `GET /wallpaper/engine` | — | `{ available, items: [条目…], activeId }`；设置页选择栏用 |
| `GET /wallpaper/engine/thumb` | `?id=we-…&v=…`（`v` 只是换图用的版本戳） | 预览图本身；id 不在本机库里 404 `wallpaper-not-found` |
| `GET /wallpaper/engine/media` | 同上；`Range` 可选 | 视频工程是视频文件、其余是预览图；id 不在本机库里 404 `wallpaper-not-found` |
| `POST /wallpaper/custom` | **原始字节**，`?name=` 原始文件名 | `{ file, settings, revision }` |
| `GET /wallpaper/media` | `Range`（可选） | 上传文件本身；没有可用的自定义壁纸时 404 `wallpaper-not-found` |
| `DELETE /wallpaper/custom` | — | `{ settings, revision }` |
| `GET /wallpaper/runtime` | — | `{ version, installed, phase: "absent" \| "downloading" \| "verifying" \| "extracting" \| "installed" \| "failed" \| "unavailable", bytes?, received?, total?, megabytes?, error? }`；只读状态，不创建目录、不下载 |
| `POST /wallpaper/runtime/install` | — | 立即下载、校验并发布固定版本的 WebWallGL，返回同样形状的状态；已安装时不重复下载，下载中再次调用共享同一次安装 |
| `DELETE /wallpaper/runtime` | — | 卸载固定版本的 WebWallGL 并返回 `absent` 状态；不删用户上传壁纸或其它版本，卸载中重复调用也成功；正在下载时返回 `bad-request` |
| `GET /ui/webwallgl.js` | — | 已安装时是固定版本运行时脚本；未安装时是一段注释占位，仍是 `text/javascript`。每次都答 200，`Cache-Control: no-store`，不带 ETag 或 Last-Modified，也不做条件校验 |
| `GET /ui/wallpaper-live.html` | — | 独立窗口动态渲染用的透明承载页，加载 `/ui/webwallgl.js` 与同目录的 `wallpaper-live.js`；不运行工程本身 |
| `GET /ui/wallpaper-live.js` | — | 承载页的脚本：创建 WebWallGL 并预热渲染器，只在首帧 `onReady` 后告诉父页显示画布；加载失败时释放渲染器，让父页保留静态预览。独立窗口关闭待机或电池供电暂停时，都只暂停已预热的实例：前者由文档隐藏触发，后者由父页发消息触发；条件解除后恢复同一实例，不销毁 iframe 或重载工程。纹理烘焙是纯性能优化：脚本在创建渲染器前把页面的 `caches` 置为不可用，WebWallGL 只在当前渲染器实例的内存里保留烘焙纹理，不写 Cache Storage，随实例销毁释放。它不下载运行时，也不持久保存工程文件。查询参数 `fps` 是这张壁纸的帧率上限：缺失、空白或非数字按 20，有限数字四舍五入后夹到 5–60，再原样传给 WebWallGL 的 `createScene`；承载页每次加载只读取一次 |
| `GET /wallpaper/live/:id/project.json` | — | 经扫描器解析的工程文档，`type` 来自磁盘而非请求，`file` 归一成工程内相对路径；未知 id 或不可动态渲染的壁纸 404 `wallpaper-not-found` |
| `GET /wallpaper/live/:id/*` | `Range`（可选） | 工程内单个文件（页面入口、场景着色器、贴图或 `scene.pkg`）；拒绝绝对路径、`..`、盘符与越界符号链接。带 MIME，`Accept-Ranges: bytes`，每次都答 200 或 206；`Cache-Control: no-store`，不带 ETag 或 Last-Modified，也不做 304 校验，每次读取当前文件 |

库条目形状：`{ id, title, type: "video" \| "image", kind, source: "workshop" \| "local" \| "builtin", poster: "<API 前缀>/wallpaper/engine/thumb?id=…&v=<海报 mtime>", media: "<API 前缀>/wallpaper/engine/media?id=…&v=<画面 mtime>" }`。`kind` 是 `project.json` 的 `type`（缺省按 `scene`），`title` 去掉了控制字符并截到 180 字符。两个媒体路由都经 `sendMedia` 回答：`Content-Type` 取自文件扩展名、`Accept-Ranges: bytes`、`Cache-Control: no-store`，支持 `Range` 三种写法并答 206 + `Content-Range`，所以视频能播放和拖动；`GET /wallpaper/engine/thumb` 同样带这些响应头。`GET /wallpaper` 的 `engine` 仅在 `wallpaper.engineEnabled === true` 且 `mode: "engine"` 时非空：跟随模式下取 `activeId` 对应条目，固定模式下只找 `engineId`，软件正在显示别的也不会替换它。`engine` 仍带只读 `live` 地址的前提是当前条目的 `kind` 为 `web` 或 `scene`、且固定版本运行时已校验安装；`live` 指向 `<API 前缀>/ui/wallpaper-live.html?id=…&kind=…&v=<运行时版本>-<媒体版本>&fps=<帧率上限>`，其中上限取归一化后的 `wallpaper.fps`（5–60 的整数，默认 20）；它随轮询变化，设置页保存新的帧率后下一次轮询会换成带新 `fps` 的地址并重建实时帧。视频条目不提供 `live`；网页与场景在运行时缺失时也不提供，窗口自动退回静态预览。`file` 仍是自定义文件的实时状态（文件被外部删掉就是 `null`），与模式无关，但引擎模式下窗口不画它。

切换「跟随 / 固定某张 / 上传自定义」都写设置文档；引擎壁纸不再有逐张的渲染开关，只有一个默认关闭的总开关 `wallpaper.engineEnabled`。它只表示用户的引擎壁纸开关偏好，与运行时是否安装相互独立：可在运行时已安装时打开或关闭；运行时缺失（未安装、下载中、校验中、解包中、失败或不可用）时开关禁用并置灰，若之前存过 `engineEnabled: true` 就仍按灰置的开启态绘制。

设置面板的客户端是 `src/client/19-settings-page.js` 里的 `WallpaperGroup`，不另设 `wallpaper/client/` 目录。它打开时只读 `GET /wallpaper/runtime`，运行时行是状态文字加按钮：未安装时初始只有「下载」，用户点击才调用 `POST /wallpaper/runtime/install`；进行中轮询同一 GET 画进度条与已收字节；失败时显示原因并给出「重试」，仍然只在点击时显式 POST；安装后显示已安装并提供手动「卸载」按钮调用 DELETE。安装、重试、卸载都不改 `wallpaper` 设置，也不会自动打开总开关；打开设置页、切换总开关、选择壁纸都不触发下载。这些选项都归壁纸开关 `wallpaper.enabled` 管：它关闭时，启动增强、运行时下载/重试/卸载、刷新、引擎壁纸总开关、三根外观滑杆与帧率滑杆、自定义壁纸的上传/替换/清除全部保留已保存的值或状态文字，但按钮与输入一律禁用并置灰，只有壁纸开关本身仍可操作；窗口的 GPU 加速开关不属于壁纸设置，保持可用。

总开关是设置栏头部的 `SetSwitch`，不是卡片上的开关：仅在壁纸开关打开、运行时已校验安装且壁纸库可用、当前没有保存请求时允许切换；打开或关闭提交 `wallpaper.engineEnabled`，其余偏好不变。只有 `wallpaper.enabled` 为真、`engineEnabled === true`、运行时已安装且库可用四者同时成立，才画出引擎壁纸选择栏；壁纸开关关闭时选择栏整个不挂载（跟随、卡片、分页与滚轮翻页一起关闭），总开关本身和刷新仍留在行内但置灰。总开关关闭、运行时未安装或下载中/失败/不可用、壁纸库加载中/扫描失败/为空时也都不画选择栏，已保存的 `engineId` 保留。手动安装成功只解锁总开关，不会替用户把它打开；如果它本来就关闭，装完后仍保持关闭。壁纸开关打开时，上传自定义壁纸与引擎壁纸总开关互不影响，仍可单独选择、保存和显示。

选择栏调 `GET /wallpaper/engine` 画卡片：缩略图走 `poster`，当前卡片高亮按跟随时的 `activeId` 或固定时的 `engineId`；卡片只显示海报、类型胶囊和标题，没有逐张开关，也没有 `liveIds`。点击某张卡片提交 `wallpaper.mode: "engine"` 与 `wallpaper.engineId: 该条目的 id`，点「跟随本机」提交同一个 mode 和空 `engineId`，保存成功后由下一次轮询把新画面送到窗口；固定模式不会因为软件当前正在显示的壁纸不匹配就回落到跟随。选择栏按四列三行分页，每页 12 张，客户端只渲染当前页的条目；库不超过 12 张时不画翻页箭头。上下两个按钮（`aria-label` 为 `setWallpaperPrevPage` / `setWallpaperNextPage`）或鼠标滚轮在卡片区上滚动都能整页翻动，滚轮在首页向上、末页向下时不拦截，交还给设置页自身滚动。每张海报右上角的文字胶囊标注工程类型：取条目的 `kind`，`web` 显示「网页」、`video` 显示「视频」、`scene` 显示「场景」，其余未知类型不臆造标签；即使同属 `image` 媒体类型的场景与网页也能一眼区分。

独立窗口的 `assets/detached/wallpaper.js` 每四秒轮询，先读设置里的 `enabled`，再看 `mode` 与主机返回的 `engine` / `file` 决定画哪一层。`mode: "custom"` 画托管的上传文件，不依赖 `engineEnabled`；`mode: "engine"` 且 `engineEnabled !== true` 时直接清空壁纸层、恢复素面，也不请求 `GET /wallpaper`。只有 `engineEnabled` 为真且仍在引擎模式时才请求并绘制 `engine` 条目；软件退出、壁纸被删或库为空时条目为空，窗口清空恢复素面。条目带 `live` 时（只有网页 / 场景且运行时已安装才有），底层保留静态预览，上面放一层全尺寸的 `iframe.se-wallpaper-live` 预热 WebWallGL，由同源的 `wallpaper-live.html` 与 `wallpaper-live.js` 运行。iframe 在预热期用 `data-state="warming"` 保持透明（仍占全尺寸并实际加载，不能隐藏渲染器），只有当前 iframe 确认同源、同壁纸 id 且来源窗口一致的 `ready` 消息才切到 `data-state="ready"` 显示画布；`load()` 返回不代表首帧已好。渲染器报告错误时父页只移除该 iframe、继续显示底下的静态预览，不在下一次轮询为同一个失败地址重建；换成另一张壁纸会以新的 iframe 和 id 正常预热，迟到或伪造的 `ready` / `error` 消息都不生效。切到另一张、关闭壁纸开关或退出引擎模式时整个图层连 iframe 一起移除并释放渲染器。条目没有 `live` 时走静态路径：视频工程由宿主提供原视频并播放，网页与场景只显示预览图；因此运行时缺失、下载中或失败时即使偏好里存着 `engineEnabled: true`，宿主也不下发 `live`，窗口退回静态预览而不会运行工程文件。机器改用电池供电且 `pauseOnBattery` 开启时，动态壁纸暂停：网页与场景保留同一个 `iframe.se-wallpaper-live` 与 WebWallGL 实例，父页向当前帧发送同源、带壁纸 id 的 `{ source: "se-wallpaper-host", status: "pause" | "resume", id }` 消息；子页只接受来自 `window.parent`、同源且 id 匹配的命令，预热未完成时先记下暂停，首帧就绪后立即暂停，插电后恢复同一实例，不销毁 iframe、不重新请求工程或重建渲染器。视频停在最后绘制的帧（原生 `<video>` 路径直接暂停），恢复供电后继续同一个视频与画布。静态图片不受影响；关掉开关后电池供电也照常播放。helper 主进程通过 `powerMonitor` 把当前供电状态经 preload 的 `window.se.power(listener)` 推给脚本，脚本启动时与每次插拔都会收到通知。

用户点独立窗口的关闭按钮后，helper 只隐藏窗口并保留同一个渲染进程，不触发上面的图层移除或重新加载。窗口隐藏时恢复 Chromium 的可见性报告，预热完成的动态壁纸实例随即暂停；再次打开时恢复常规后台计时并把同一窗口带到前台，文档回到可见且未处于电池暂停时恢复渲染；隐藏与电池暂停是两个独立原因，任一未解除都保持暂停。保留没有固定时长：它跟随默认开启的「启动增强」生效条件——存在已应用的壁纸（自定义模式的上传文件可用，或引擎模式打开了引擎壁纸且当前条目有效），并且壁纸开关、启动增强与引擎壁纸总开关（引擎模式）都允许绘制。满足条件时宿主在插件启动时调用预热，此后每次设置或壁纸变化都会重新核对；条件不再成立时，只有隐藏的后台窗口会被要求退出，用户正在看的可见窗口不会被打断，但它下次关闭时按普通退出处理。卸载插件、退出 DSH、宿主主动关闭与 Windows 会话结束同样直接退出，不进入保留。保留只存于进程内存，不把工程文件、渲染结果或窗口快照写入磁盘。

WebWallGL 自己负责纹理与烘焙缓存，本插件不为原始工程另存一份。它默认会把预缩放后的烘焙纹理写进 Cache Storage；`wallpaper-live.js` 在创建渲染器前把页面的 `caches` 置为不可用，WebWallGL 于是只用当前渲染器实例的内存 Map 存放烘焙纹理，不落盘，随渲染器销毁释放；每次新建渲染器会重新烘焙，换取纹理不占磁盘。`project.json`、网页入口及资源、场景的 `scene.pkg`、松散场景的清单与贴图都由 `wallpaper-live.js` 用 `fetch(..., { cache: "no-store" })` 每次向宿主重新读取；宿主对实时工程文件与运行时脚本同样答 `Cache-Control: no-store` 且不提供验证器或 304。运行时脚本每次重新加载，以保证预热的确实是当前安装的那份。松散场景仅在同一个 `sceneDir()` 返回值的内存里复用本次已经取到的清单与贴图，供 WebWallGL 的同一次加载读取；404 不缓存，每次调用返回新对象，不跨渲染器加载保存，也不写 Cache Storage、IndexedDB 或插件数据目录，渲染器销毁后这份临时字节随之释放。本插件的启动、轮询与渲染脚本都不读取 Cache Storage；脚本只在创建渲染器前把它从页面隐藏。

上传体**不是** JSON：一个 200 MB 的视频 base64 之后是 270 MB，而 `readJsonBody` 的上限是
8 MB。所以这条路由登记在 `src/index.js` 的 `RAW_BODY_ROUTES` 里，分发器不为它读 body，
handler 自己 `createWriteStream` 落盘。**上传没有固定上限，边界是磁盘本身**：
`RESERVE_BYTES`（256 MB）是写完之后必须留下的余量，不是能吃多少。`content-length`
先预检一次，流式写入中每 32 MB 用 `statfs` 再看一眼，余量不够就抛 `disk-full`（507）
并删掉半成品；空体是 `bad-request`。同源校验照旧在写盘之前。
浏览器读不到剩余空间，所以设置页只按 `file.size` 记账，拦不拦由宿主说了算。

文件落在 `<数据目录>/wallpaper/wallpaper.<ext>`，扩展名由 `Content-Type` 与文件名一起定，
只收 png / jpg / webp / gif / avif / bmp 与 mp4 / m4v / webm / mov / ogv。换一张会先清掉
目录里其它扩展名的旧文件，所以目录里永远最多一个文件。设置里只存 `wallpaper.custom`
（文件名）与 `wallpaper.customName`（给人看的名），`normalizeSettings` 只认
`wallpaper.<两到五位小写扩展名>` 这一种形状，路径一律丢成空串——媒体路由读哪个文件由
设置决定，不能让手改的文档指到别处。上传成功后 `mode` 置为 `custom`，删除自定义壁纸会把
`mode` 切回 `engine`（即恢复跟随本机软件）。

媒体路由支持 `Range`（`bytes=a-b` / `a-` / `-后缀` 三种写法，206 + `Content-Range`），
否则视频壁纸拖不动进度。全部 `no-store`：换了壁纸，窗口四秒内的下一次轮询就该看见。

设置里 `enabled` 为 `false` 时独立窗口不请求壁纸、不画任何壁纸层，恢复素面。否则 `mode: "custom"` 却没有可用上传文件（从未上传、文件已被移除或由设置指向的文件已不在）时恢复素面；`mode: "engine"` 时总开关 `engineEnabled` 不是 `true`、本机没有可用引擎壁纸（软件不可用、库为空、当前/固定条目已删除）也恢复素面。注意「运行时未安装」与「总开关未启用」是两件事：前者只让网页与场景退回静态预览，后者才让引擎壁纸图层完全不画；视频工程的播放不依赖运行时。

视频壁纸不直接交给合成器：`assets/detached/wallpaper.js` 把 `<video>` 放在离屏小窗里当源，
用 `drawImage` 画到 canvas。画布位图不超过窗口显示尺寸乘设备像素比（DPR 最多算 2），
4K 素材因此不会按 3840×2160 逐帧拷贝。有 `requestVideoFrameCallback` 时只在解码器真的出了
新帧才重绘，否则退回 rAF 或 `setInterval`，也按同一帧预算限制；隐藏窗口或视频暂停时停泵，回到前台再继续。
帧预算为 `1000 / wallpaper.fps` 毫秒：设置页与持久化只存 5–60 的整数、默认 20，旧文档没有这个键或值不是有限数字时，窗口按 20 fps 绘制；自定义上传的视频与引擎模式的原生视频共用这一上限。轮询读到新的 `fps` 后，定时器回退在下一次刻度换成新周期，rVFC / rAF 在下一帧按新预算取舍，视频、canvas 与图层都不重建。默认 20 fps 下，60/120 fps 的素材不会要求整窗按原帧率重绘。没有 2D canvas 的降级路径直接播放原生 `<video>`，不经过帧泵，因此不受此上限约束；电池暂停对两条视频路径都生效。只有模糊度真的离开默认值（0）时，
才给壁纸层加 `filter`；默认值是 `none`，因为即使 `blur(0px)` 也会让 Chromium 多开一层离屏滤镜、
在每一帧 canvas 更新后重新栅格化。

设置里公开的 `wallpaper` 有十二项（其中 `custom` / `customName` 由宿主维护）；窗口脚本 `assets/detached/wallpaper.js` 每轮轮询只读绘制所需的键，启动增强的预热判定由宿主负责；
`custom` 与 `customName` 由宿主在上传 / 删除时维护，窗口只读不写：

| 键 | 范围 | 含义 |
|---|---|---|
| `enabled` | 布尔 | 关掉后不再请求 `/wallpaper`，窗口清除壁纸层，恢复素面 |
| `startupEnhance` | 布尔 | 「启动增强」开关，默认 `true`；连同壁纸预加载与关闭后的预热进程保留一起开关。只有存在已应用的壁纸、`enabled` 为真且本键为真时才预热或保留；关掉时不再满足条件的后台预热进程直接退出；缺失时按 `true` 读入 |
| `pauseOnBattery` | 布尔 | 电池供电时暂停动态壁纸，默认 `true`；只暂停视频与实时网页 / 场景，静态图片照常显示，插电后自动恢复；关闭后电池供电也不暂停；缺失时按 `true` 读入 |
| `engineEnabled` | 布尔 | 引擎壁纸的单一总开关，默认 `false`；开启后宿主才会在引擎模式下给出当前壁纸条目并允许网页与场景使用 `live`。只保存偏好，不安装也不下载运行时；运行时缺失时设置页把开关禁用并置灰 |
| `mode` | `"engine"` / `"custom"` | 画本机 Wallpaper Engine 的壁纸，还是画上传的文件；默认 `engine` |
| `engineId` | `""` 或 `we-` 加 16 位十六进制 | 引擎模式下空串是跟随软件当前壁纸，非空是固定那一张；不合形状的值归一成空串 |
| `blur` | 0–100 | 图片模糊度：图片本身有多糊，`blur()` 半径 = 数值 × 0.4 px |
| `frost` | 0–100 | 面板磨砂度：面板留下多少 tint，0 是透明玻璃，100 与没有壁纸时一样 |
| `dim` | 0–100 | 壁纸暗度：压在图片上那层黑，0 不动，100 全黑 |
| `fps` | 5–60 的整数 | 动态壁纸帧率上限，默认 20；限制 canvas 重绘的视频和 WebWallGL 实时场景，缺失或非有限数字按 20，小数四舍五入，越界夹到 5 / 60 |
| `custom` | 文件名 | 托管在 `<数据目录>/wallpaper/` 的上传文件名，宿主维护；没有上传时为空串 |
| `customName` | 文件名 | 上传时的原始显示名，宿主维护；只保留文件名部分，最多 120 字符 |

三个百分比各管一层，互不代偿：`blur` 只动图片，`frost` 只动面板，`dim` 只动图片上那层黑蒙版。
默认 `blur: 0`、`frost: 40`、`dim: 0`——图片清晰、不额外压暗，面板只保留四成磨砂 tint。
这三个数就是三根外观滑杆上「回退」写回去的值；已保存的有效值原样读取。设置页还有第四根滑杆控制 `fps`，范围 5–60、步长 1、默认 20，读数带 `fps` 单位；壁纸开关关闭时它与三根外观滑杆一样连同数字框和回退键置灰，仍显示已保存的值，重新打开壁纸开关后恢复可操作。

窗口脚本把 `frost` 写进 `documentElement` 的 `--se-wallpaper-alpha`，`assets/detached/window.css`
里 `[data-material="auto"]` 的 `--panel-alpha` 读它，底栏与右侧工具簇的 tint 也按它的三分之一
取值，所以拉到 0 时它们一起消失；`dim` 写进 `--se-wallpaper-dim`，由 `#se-wallpaper::after`
那层黑蒙版读取。显式选了 strong / weak / solid 的预设不受影响：那是用户自己挑的厚度（`frost`
只对 auto 生效）。

### 4.10 静态资源

| 路由 | 文件 | Content-Type |
|---|---|---|
| `GET /ui` | `assets/detached/index.html` | `text/html` |
| `GET /ui/window.css` | `assets/detached/window.css` | `text/css` |
| `GET /ui/shim.js` | `assets/detached/shim.js` | `text/javascript` |
| `GET /ui/wallpaper.js` | `assets/detached/wallpaper.js` | `text/javascript` |
| `GET /ui/client.js` | `lib/client.js` | `text/javascript` |
| `GET /ui/react.js` | `assets/vendor/react.production.min.js` | `text/javascript` |
| `GET /ui/react-dom.js` | `assets/vendor/react-dom.production.min.js` | `text/javascript` |
| `GET /ui/icon.png` | `assets/icon.png` | `image/png` |
| `GET /ui/ball-folder.png` | `assets/ball/folder.png` | `image/png` |
| `GET /ui/ball-deepseek.png` | `assets/ball/deepseek.png` | `image/png` |
| `GET /ui/ball-chatgpt.png` | `assets/ball/chatgpt.png` | `image/png` |
| `GET /ui/ball-claude.png` | `assets/ball/claude.png` | `image/png` |
| `GET /ui/ball-grok.png` | `assets/ball/grok.png` | `image/png` |

路径是**常量**，不由请求决定读哪个文件，因此没有穿越面（`src/index.js` 的 `UI_ASSETS`）。
全部 `no-store`：面板和窗口必须跑同一份代码，缓存一份旧的正是这套安排要消除的漂移。
文件缺失时 `ui-asset-missing`（500）。

### 4.11 关于：更新检查、缓存清理、链接

设置页「关于」组的三条后端（它后面还有一组「危险操作」，另记在 §4.12）。

| 路由 | body / query | 返回 |
|---|---|---|
| `GET /update` | `?force=1` 跳过 5 分钟缓存 | `{ current, latest, hasUpdate, checkedAt }` |
| `GET /version` | — | `{ build, version }` |
| `POST /about/open` | `{ target }` | `{ target, url, opened: true }` |
| `POST /cache/clear` | — | `{ freedBytes, caches, tmp, downloads, staging, manifest, profile, skipped, tookMs }` |
| `GET /release-notes` | `?lang=<code>` 指名要读哪一种语言 | `{ title, blocks, bytes, updatedAt, version, seen }` |
| `POST /release-notes/seen` | `{ version }` | `{ version }`（写进去的记录；空版本是 no-op） |

`GET /version` 是客户端模块的构建戳：`build` 是 `lib/client.js` 的 hash，`version` 是 `package.json` 的版本号。
面板把自己那份和它对一下，不一致就提示刷新——插件更新后没刷新的面板还在跑旧模块，看着就像坏了。

`GET /update` 在 host 侧询问 npm registry 的 `latest` 标签（`src/host/update.js`）：客户端只读
自己的 host，出站请求由 host 发出，不依赖页面的网络环境。请求
`https://registry.npmjs.org/<package>/latest`，只取 JSON 里的 `version`，不下载安装包；
包名和当前版本都读自 `package.json`。结果缓存 5 分钟：设置页每开一次就问一次 npm 的话，
既慢也多余。

`latest` 为 `null` 不是错误——registry 回答 404，表示这个包还没有发布任何版本；
和"连不上"是两回事（后者是 `502 update-unreachable`）。非 2xx、正文不是 JSON 或没有可用的
`version` 同样报 `502`。版本比较只按数字段走：`v1.10.0 > v1.9.0`，`1.0` 与 `1.0.0`
相等，预发布版低于同号正式版。`current` 读的是 `package.json`，不是第二份写死的数字。

`POST /about/open` 收的是**名字**不是 URL，白名单 `{ repo, star, issues, releases }`
（`src/host/open-link.js` 的 `LINK_TARGETS`）。这条 API 没有 token，任何页面都能调；
如果它接受任意 URL，就等于给每个网页一个"用系统浏览器打开这个地址"的按钮。所以只认
这四个键，别的（包括 `"https://…"`、`"STAR"`）一律 `bad-request`，且什么都不拉。

打开本身走一条降级链（同一个文件）：Windows 先 `rundll32 url.dll,FileProtocolHandler`，这是
一次裸 `ShellExecute`，没有控制台宿主、不继承调用方的窗口状态；失败再退回
`powershell -Command Start-Process`；macOS `open`，Linux `xdg-open` → `gio open`。
判据是子进程的**退出码**，不是"起来了吗"：只报 spawn 成功的话，一个起得来却打不开任何东西的
壳子也会被当成成功，用户看到的就是"点了没反应"。全链失败才是 `502 open-failed`，且消息里
带上那个 URL，面板把它原样显示出来，至少还能复制。

`POST /cache/clear` 只清插件自己的缓存（`src/host/maintenance.js`）：

- 内存：`reader.invalidate()`、`clearLogFacts()`、各侧车的 `invalidate()`。
- 磁盘：数据目录的 `.tmp`（`cleanTmp`，被中断的写会被**搬进** `quarantine/` 而不是删掉）、
  组件的 `download/`（含续传用的 `.part`）与 `.component-staging/`。
- 独立窗口那台 Chromium 的 profile：`detached/chromium/<hash>/`（`<hash>` 是 profileKey 的 sha256 前 16 位，
  见 data-directory.md）。里面是可重建的 Cache / GPUCache / Code Cache 等派生数据，几 MB 到几十 MB，
  下次开窗口重建一份空的；窗口的几何在 `detached/window.json`，会话、设置、壁纸都不在这一棵里。
  `caches` 报 `detached-profile`，`profile` 是它的 `{ removed, bytes }`。
- 派生文件：`cache/sessions-manifest.v1.json`（§1 目录内容里那条，会话头与 projection facts 的上次答案）。
  它是"读过一遍就知道"的答案，删掉只让下一次启动重扫一遍会话（还会让本次
  进程的下一次列表从日志重新读，这正是内存缓存一起清掉的意义）；
  `caches` 里报 `sessions-manifest`，`manifest` 是它的 `{ removed, bytes }`。
  官方正文索引不归插件管理，清缓存不触碰它。

清单那一项要分两步看：文件删得掉，**内存里的镜像**也必须放手。否则安静窗口里已经排好的
那次写、以及进程退出时的 `flushManifest()`，都会把文件原样写回去，用户刚看到释放的字节
又长回来。所以 `clearCaches` 在 `rm` 之前调 `reader.forgetManifest()`：清空 logs/facts、
取消定时器，并让 `flushManifest()` 返回 `false`（下一次 `snapshot()` 重新填满镜像之后，
写回才恢复正常）。`invalidate()` **不**做这件事——它挂在每次 storage 事件上，在那儿丢掉
镜像等于每次事件后重扫。删不掉（被扫描器占着）时 `skipped` 报 `manifest-in-use`。

组件正在 `downloading / verifying / extracting`，或状态文件读不出来时，后两项跳过，
`skipped` 里报 `component-busy`——那正是它在用的目录，删一半等于让它下次从断点装坏。
独立窗口**开着**，或预热正在启动、已经占着 profile 时，这一项整棵跳过，`skipped` 报 `window-open`：活着的 Chromium 占着自己那份
profile，删一半留下的是一份谁都用不了的目录，等下一次比删一半正确。这个判断读的是
`api.detachedOpen` 与 `api.detachedPending`（纯布尔），不是 `api.detached`：后者懒创建控制器，为一个判断把它建起来
会顺带绑上控制口，用户只是清理缓存却收到一个 helper 控制器。请求体带 `{"closeWindow": true}` 时，用户确认结束
Electron 后先调 `detached.close()`，等 helper 真正退出再删 profile；关不掉仍按 `window-open` 跳过。

`quarantine/`（用户自己的坏数据）、DSH 的 `storages/session_projcache` 和会话本身
**从不**在这里被碰。DSH 渲染进程自己的页面缓存不在插件手里，面板的 `/ui/*` 一律
`no-store`（§4.10）；独立窗口那份在插件手里，就是上面那一条。

`GET /release-notes` 是「更新说明」弹窗的正文，而正文是**文档**，不是代码里的字符串
（`src/domain/notes.js` + `src/host/changelog.js`）。改一次文案就是改一个 markdown 文件，
不用动这个插件的源码，更不用等它被重新构建。

正文在 `docs/changelog/` 下，一种界面语言一份：`<language>.md`，语言码取自 `src/lang.js`
（`zh`、`zh-hant`、`en`、`ja`、`ko`、`de`、`fr`、`es`、`ru`、`pt`）。语言由页面在请求里
带上：`GET /release-notes?lang=<code>` 的那个 `code` 就是面板此刻正在画的语言（保存的
界面语言优先，其次 DSH 的），因为 host 只跑路由、看不到 DSH 的语言。请求没带 `lang` 时
才看设置里的界面语言；这份语言没有正文时按 `noteFiles()` 的顺序退到英文、再退到中文，
所以新加一份词典不会让弹窗空着，`fr-CA` 这样的地区码归到它的基础语言，插件画不出来的
语言码（`tlh`）同样落到这两份上。

目录随包发布（`package.json` 的 `files` 里有 `docs/changelog/`），装好的副本读的就是仓库
里那几个文件，没有第二份要同步，也没有一步"发版前记得复制"。十份必须一起改：条目数由
`test/notes.test.mjs` 对齐，某一版漏写一条会在测试里失败，而不是让看那种语言的用户
少读一条。标题行自己带版本号（`更新说明：V1.2.3` 这样），但路由返回的
`version` 来自 `package.json`——标题是给人读的，判断"这版看过没有"不能靠解析文档。

解析只认一个很小的子集：标题、无序/有序列表、分隔线、`**粗体**`、`\`代码\``；认不出的行
原样当段落显示，不会从弹窗里消失。标题必须以本地语言的"更新说明"加上冒号开头，否则整份
文档会被当成正文、没有标题。十份文件都按同一个骨架写：标题、主要改动（一屏能读完的清单）、
详细改动（新增 / 改进 / 修复，改动少时可以整节不写）：先给结论，再给清单。文件超过 200 KB 直接 `too-large`——那不是一份更新说明；
整条候选链都没有文件是 `not-found`，消息带上第一个候选路径，弹窗照样打开并把原因写在
正文位置，不留一张空卡片。

按 `大小 + mtime` 记住上一次的解析结果：文件几 KB，重新解析一次也不贵，但"改了文案弹窗还是旧的"
正是这套安排要避免的事，所以键里必须带 mtime。

读这份文档的有两个入口，读的是同一条路由：

- **设置 › 关于 › 更新说明**：随时可看，每次打开都重新读（上面那条缓存只省解析，不省文件读取）。
- **启动时自己弹一次**：挂在侧栏入口上（`NotesGate`，与面板一起卸载不了），DSH 起来约 3 秒后问一次
  `/release-notes`，把响应里的 `version` 与同一个响应里的 `seen` 比对（`notesDecision`）：版本不同、或这台机器从没记过版本，
  就打开；相同就什么也不做。**第一次装也弹**——第一次启动正是这个版本唯一一次"新"的时候，
  更新说明说的就是它；选在启动时弹，是因为"用户可能根本不打开面板，但插件已经更新了"。
  `version` 随这份响应一起回来，所以判断要不要弹不需要第二次请求，也不需要 `/bootstrap` 去扫会话。
  "已读"记在**宿主**的 `<dataDir>/userdata/notes-seen.v1.json`（`src/host/notes-seen.js`），不是 localStorage：
  DSH web GUI 每次启动换一个端口，而浏览器存储按 origin（含端口）隔离，换端口就是空存储——
  记在那里等于"每次启动都弹"。写回走 `POST /release-notes/seen`（最新的一次覆盖旧的，不需要 revision）；
  也没写进设置文档，因为"哪个版本看过"不需要一次合并和一条冲突规则。
  关闭时才算送达（`close` 里写版本）；读失败（`not-found` / `too-large`）在启动路径上**静默**且**不写**记录——
  启动时弹一张"你的文件坏了"的卡片比沉默更糟——下次启动再试一次。一次页面加载只尝试一次
  （`notesLayer.asked`），免得侧栏重挂载就再弹一次。

### 4.12 清除数据

| 路由 | body | 返回 |
|---|---|---|
| `POST /data/reset` | `{ confirm: "DELETE" }` | `{ freedBytes, documents, trash, quarantine, tmp, keptLocation, dataDir, tookMs }` |

插件里唯一一个**不可逆**的操作（`src/host/reset.js`），因此有两道门，且都在 host 侧：

1. `confirm` 去掉首尾空白后必须**恰好**是 `DELETE`（`RESET_CONFIRMATION`），否则
   `400 confirm-required`——在读到任何文件之前就返回，一个字节都不动。门装在 host 这一侧，
   只装在页面上不够，因为这条路由没有 token：只靠一颗红按钮拦的话，一次 `fetch` 就绕过去了。
2. `api.dataDir` 必须过 `isUsableDataDir()`（不是文件系统根，不是 `~/.dsh` 也不是它的祖先），
   否则 `409 reset-refused`。越是要清空一个目录，越要先确认那是它自己的目录。

过了门，它删的是插件自己的记录：

- 五份侧车文档 `userdata/tree.v1.json` / `userdata/annotations.v1.json` / `userdata/settings.v1.json` /
  `userdata/summaries.v1.json` / `trash/index.v1.json`：**虚拟树**（文件夹、工作区摆放与顺序）、标签、备注、设置、AI 字段与用量、回收站索引（`userdata/notes-seen.v1.json` 单独清理）；
- `trash/` 里的**净内容**。回收站是 move 不是 copy（`src/host/trash.js`），里面的目录
  曾经就是 DSH 的会话目录，删掉它们等于把这些会话永久删掉——这就是它必须被 `DELETE` 拦住的原因；
- `quarantine/`（解析不了的文档，是用户自己的字节）与 `.tmp/`（写了一半的原子写残留）；
- `wallpaper/`：上传的壁纸，返回里的 `wallpaper` 那一项就是它 emptied 的结果。

它**不动**的东西：

- 数据目录本身和它下面这些子目录——清空而不删除，否则插件下次没地方写；
- DSH 自己的会话库：插件只搬过它们，没造过它们；
- Electron 组件（`component/`、`.component-staging/`）：那是一次安装，不是用户数据。
  要清它按 `POST /cache/clear`（§4.11）。

迁移过的安装（`settings.dataDir.current` 有记录）会在删之前先记下这个路径，删完立刻用一份
新文档写回去（新文档 revision 从 1 开始），否则下次启动会退回默认目录，面板就指向一个空位置。
`keptLocation` 是写回去的那个值，没记录时为 `null`。写不回去也不报错：退回默认目录比
拒绝执行好，那本来就是没迁移过的安装的位置。

清完必须 `invalidateMemory(api)`：面板上每张列表都是 memo 过的，只删文件的话，被删掉的
文件夹和标签还会从内存里一直答到进程重启为止。

`documents` 每项是 `{ removed, bytes }`，`notesSeen` 是单独的一份。文件被扫描器占着删不掉时 `removed: false`
而不是抛错——摘要要描述真实发生的事，`freedBytes` 也只累加真的回来了的字节。

### 4.13 全文检索（DSH 官方索引）

正文检索复用 DSH 0.4.0-rc.1 起提供的 `ctx.sessionSearch`（`SessionSearchService`）。插件只负责从当前可见的快照取会话 ID 并转换查询与结果，不再建立、保存、重建或清理正文索引。兼容基线（`engines.dsh >=0.4.0-rc.1`）由此而来。

| 路由 | query | 返回 |
|---|---|---|
| `GET /search/content` | `q=<needle>`，可选 `limit=<n>`、`continuation=1` | `{ items, hasMore, complete, progress }` |

- `q` 必须是包含非空白字符、且不含 NUL 的字符串（两端空白由服务忽略）；`limit` 是正整数且不能超过官方 `capabilities().maxLimit`。插件默认取 `min(200, maxLimit)`，显式传入非法值时拒绝请求而不是夹取。
- 每次查询固定向官方请求 `fields: ['prompt', 'response']`，并使用 `preferContentExcerpt: true`。官方定义 `prompt` 为用户消息正文、`response` 为助手消息正文；工具调用的参数与输出默认不索引。`signal` 与 `continuation` 会透传给官方流。
- 插件先 `api.reader.snapshot({})` 取可见会话 ID，作为 `includeSessionIds` 交给官方服务；所以这里只返回本插件列表中存在的会话。
- `items` 是官方 `SessionSearch` 命中：`{ sessionId, title?, cwd?, createdAt, parentSession?, match: { field, seq, time, snippet, highlights } }`，其中 `highlights` 是 `{ start, end }` 偏移。每个会话最多一条命中，没有命中次数，也没有总命中数。`hasMore` 表示当前 `limit` 之外还有命中；结果按官方相关度跨批排序。
- `complete: false` 且 `progress.state === 'indexing'` 只说明官方索引仍在预热，返回的是已索引部分；此时 `progress.counts`（若提供）为 `{ indexed, total }`。客户端初始防抖 240ms，未补齐时每 700ms 带 `continuation=1` 续查。官方 `warmup` 在后台建立并持久化自己的索引，本插件不触发也不等待它建完。
- `complete: true` 表示本轮已查完当前索引。没有 `done` 帧、`progress.state === 'failed'`，或未完成却没有 indexing 解释，都转成 `SESSION_SEARCH_INDEX_FAILED`；只有 indexing 可以续查。

| 错误码 | HTTP | 含义 |
|---|---|---|
| `SESSION_SEARCH_INVALID_QUERY` | 400 | 查询为空、类型错误或含 NUL |
| `SESSION_SEARCH_INVALID_LIMIT` | 400 | `limit` 非正整数或超出官方上限 |
| `SESSION_SEARCH_INVALID_FILTER` | 400 | 官方拒绝筛选条件 |
| `SESSION_SEARCH_SESSION_NOT_FOUND` | 404 | 官方找不到指定会话 |
| `SESSION_SEARCH_ABORTED` | 408 | 请求被取消 |
| `SESSION_SEARCH_DISABLED` | 503 | 当前服务未启用，或能力不足（必须启用并索引 `prompt`、`response`） |
| `SESSION_SEARCH_CLOSED` | 503 | 官方服务已关闭 |
| `SESSION_SEARCH_INDEX_FAILED` | 503 | 官方索引失败或流未正常完成 |
| `SESSION_SEARCH_SOURCE_UNAVAILABLE` | 503 | 官方数据源不可用 |
| `SESSION_SEARCH_INVALID_CONFIG` | 500 | 官方服务配置错误 |

表格只列正文检索经手的错误；官方带非空字符串 `code` 的其他错误原样透传，普通异常归为 `SESSION_SEARCH_INDEX_FAILED`。HTTP 状态映射见 `src/errors.js`。

**索引由 DSH 管理。** 官方实现把它放在 DSH 自己的 `cache/session-search`（独立 FTS5），持久化、预热、重建与淘汰都由 `sessionSearch` 服务决定。插件没有搜索索引设置组、没有启停开关，也没有 `/search/index` 或重建、清除缓存的路由；旧文档里的 `search.indexIdle`、`search.indexCache` 等键在 `normalizeSettings` / `mergeSettings` 中丢弃，`PUT /settings` 保存时也会从已落盘的旧设置里移除整个退休的 `search` 组。插件不读写或清理官方索引文件。

搜索的**位置**与字段仍由插件在客户端过滤，两者都在「搜索范围」弹窗里选：**位置**是「所有位置」（缺省）或「当前目录」，**字段**是会话名 / 标签 / 备注 / 会话内容。会话名、标签、备注仍从插件本地状态查到；虚拟目录、工作区、快捷方式和回收站也仍是插件自己的浏览与本地过滤，不交给官方正文索引。官方结果只补充勾选「会话内容」时的正文命中集合。缺省搜整个库，只有明确选了「当前目录」才收窄到当前层（文件夹列表一起收窄）；回收站按自己的行回答，不受位置影响。

### 4.14 AI 字段

产物是**标题、描述、标签**三个字段，不是一段摘要文字——摘要不是产物。三个字段各自独立，
`settings.summary.fields` 决定要哪几个。

| 路由 | body / query | 返回 |
|---|---|---|
| `GET /summaries` | — | `{ sessions, spend, pending, revision, choice }` |
| `GET /summarize/catalog` | `?refresh=1` 跳过 60 秒的目录缓存 | `{ providers, failures, at }` |
| `GET /summarize/state` | — | 队列状态，见下 |
| `POST /summarize` | `{ ids, titles, lang }` | 队列状态 |
| `POST /summarize/pending` | `{ lang }` | 队列状态 + `{ candidates, skipped }`；没活干时 `409 nothing-pending` |
| `POST /summarize/cancel` | — | 队列状态（已完成的保留） |
| `POST /summaries/:id/apply` | `{ field: "title" \| "description" \| "tags", tags?: string[] }` | `{ revision }` |
| `DELETE /summaries/:id` | — | `{ revision }` |

`state`（`src/host/summarize.js` 的 `state()`）是客户端唯一要知道的东西：

```jsonc
{
  "running": true, "total": 12, "done": 3, "failed": 0, "summarized": 41,
  "current": { "id": "session-…", "title": "重构导出", "startedAt": 1793000000000 },
  "lastError": "", "lastFailureId": null, "startedAt": 1793000000000, "finishedAt": null,
  "spend": { /* 同 summaries.v1.json 的 spend */ }
}
```

- 模型目录来自**宿主自己那一套**：`catalogFromController()` 读 `sessionController.modelCatalog()`
  （与 dsh-orb 同一个来源、同一份 `groups` 形状），profile 没有这个服务时回退到直连
  `llm.listProviders()` / `listModels()` / `resolveModelInfo()`。单条 provider 失败只进 `failures`，
  不整体失败；缓存 60 秒，`?refresh=1` 跳过。
- `POST /summarize` 在**入队之前**先解析模型路由（`pickRoute`）：profile 里没有 `llm` 服务、或选中的
  模型已经不在目录里而目录又空着，一律 `501 llm-unavailable`，不会先答应再一个个失败。已经在队列里
  或正在写的 id 被跳过，所以重复点不会重复计费。
- 队列是单飞的：一次只发一个请求（`pump()` 里的 `while`），失败的会话记进 `lastError` 后继续下一个，
  一条失败不拖垮整批。`cancel` 清掉未开始的部分并 abort 手上那一个，**已经写好的字段保留**。
- 每次尝试都落账（`recordSpend`），包括没有 `usage` 的失败：它在 `runs` 里而不在 `totalTokens` 里，
  但少了它，累计数就成了伪装成总数的下限。
- 一次生成最多两次尝试：第一次的回答解析成 JSON 后若缺少要的字段（或根本不是 JSON 对象），重来一次，
  **两次都记账**；两次都失败则 `422 ai/bad-answer`，一个半成品都不写（半成品会让这个会话永远不再重试）。
- 送进模型的是 `transcriptOf()` 拼的对话正文——只有用户与助手的发言，思考过程（`turn.reasoning`）与
  工具调用/输出（`turn.tools`）从不读；超出 `PROMPT_BUDGET_CHARS = 12000` 时保留头 55% 与尾 45%，
  中间插一行省略说明。会话标题、备注、标签**不再**喂回模型（那是它要写的东西，喂回去只会让旧名字活下去）。
- 请求本身**不带任何工具**（`tools: []`）、不设 `maxTokens`、只带本插件自己的 `system`：DSH 的 agent
  提示词不会混进来（pi-ai 适配器的 `splitSystemPrompt()` 只拼 `options.system` 和请求里的 system 消息），
  而推理模型的第一块是 `reasoning` 块——那是正常输出，照样继续等 `text-delta`。不设输出上限
  是因为思考也算进同一个预算，小上限买到的是空正文（`dsh-pet` 的 `whisper.ts` 记了同一个坑）。
  调用带 `sessionId: "session-navigator"` 这个固定身份（有的 provider 按身份路由，缺了会 400），
  它不是真实会话 id，检查点中间件查不到这个会话就直接放行，不会往任何历史里写东西。
- `POST /summaries/:id/apply` 是唯一会改动别的文档的路由，三个字段三种语义，都只走一次点击：
  `title` 走 `renameSession()` 改名；`description` 用 `mergeNote()` **追加**到用户自己的备注后面
  （备注是用户的话，模型的句子只能是补充，重复提交不会贴两遍）；`tags` 只并入 `body.tags` 里勾选的
  那几个（`pickTags()` 与记录取交集，勾选的是过期值时回 `409 nothing-to-apply`，绝不退化成"全并"），
  并把它们写进标签库——下次生成时它们就成了"已有标签"。
  生成从不自动应用：名字改成什么由用户决定，标签库也不该被模型自己塞满。
- 模型被要求优先使用已有标签：`existingTags` 读 `tagVocabulary()`，最多 40 个进系统提示词；
  回答里的标签再由 `alignTags()` 按现有写法归一（"导出 " → "导出"），库里有词就不再造同义词。
- `DELETE /summaries/:id` 只删记录，不动花费账本：钱已经花掉了，账本记的是事实。
- 两个地方都按会话 id 的语法（`domain/annotations.js` 的 `isAnnotationId`）过滤：`start()` 丢掉不是
  会话 id 的入队项，`DELETE` 对不是会话 id 的路径参数回 `400`。记录是以会话 id 为键的普通对象，键写成
  `__proto__` 会让之后每一次 `sessions[id]` 查询都命中，整库看起来都"已经写完"；`normalizeSummaries()`
  在读盘时也按同一条规则丢掉这类键。
- `GET /summaries` 的 `revision` 是 `summaries.v1.json` 自己的修订号，与 `tree` / `settings` 无关；
  客户端 `storeOf()` 对 `/summar…` 前缀返回 `null`，所以这些请求不带任何 `If-Match`。

## 5. 客户端怎么用

`lib/client.js` 里 `storeOf(path)` / `revisionOf(path)` 负责把响应塞进订阅式 store，
写请求默认都带 `If-Match`。例外是壁纸的上传与删除（`POST` / `DELETE /wallpaper/custom`）：
路由只 merge `wallpaper.custom`、`wallpaper.customName` 与 `wallpaper.mode`，不碰其它设置，
所以两端都不发修订号，避免另一个窗口写过设置后这里拿着陈旧 revision 一直 409；
返回里的 revision 仍会刷新本地缓存。客户端不解析 `error` 文案，只按 `code` 分支；
`revision-conflict` 的处理是重新 `GET /bootstrap?refresh=1` 再让用户重试，
设置页同理——它重读 `GET /settings` 并采用新的 `revision`，否则每个控件都会带着
同一个陈旧的 `If-Match` 一直 409（`lib/client.js` `SettingsSection.save`）。

### 5.1 列表里的状态

每一行只有一颗点加一句字，档位与 DSH 自己的侧栏完全一致，不额外发明任何一档
（DSH 的实现：`packages/client/ui-workspace/src/client/rows/Rows.tsx` `sessionStatuses`）：

| 顺序 | 文案 | 点 | 什么条件 |
|---|---|---|---|
| 1 | 已删除 | 无 | 在插件的回收站里。它回答"这个载荷为什么打不开"，与存活无关 |
| 2 | 等待审批 / 计划待审 / 等待回答 | 黄 | DSH 的 `pendingInteraction.kind`，只认这三个值，最高优先级 |
| 3 | 进行中 | 蓝 | DSH 的 `running`；服务不在时回落到插件从宿主读到的同一个 `running` |
| 4 | {n} 个子智能体运行中 | 蓝 | 本行下面还有正在跑的子会话（子行是 `isSubagent` 且 `parentSession` 指向本行） |
| 5 | 已完成 | 绿 | DSH 的 `completionUnread`：那一轮结束在别的视图里，本视图还没看过 |
| 6 | 空闲 | 无 | 以上都不是 |

2、3、4 可以同时成立，DSH 就把它们并成两颗点；插件只画一颗，所以按上表取最靠前的一条。

状态的来源是客户端服务 `uiSession.sessionStatus`（`HostObservable<ReadonlyMap<SessionId, SessionStatus>>`，
`packages/client/ui-session/src/client/index.ts`），插件用 `useSyncExternalStore` 订阅它，
所以 DSH 的侧栏变了，面板跟着变，不需要等下一次 `/bootstrap`。宿主没提供这个服务时整张表退化成
"只看 `running`"，不会报错。

已被删掉的两档不再回来：**已中断**（从日志尾部推断"一轮没关"——一次崩溃和一条收尾事件从外面看
一模一样，DSH 又在内存里判断存活，结果把正常结束的会话标成了中断）与**异常**
（`formatVersion !== 4`——DSH 认为那是需要迁移的旧载荷，不是故障）。
