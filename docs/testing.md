# 测试

没有打包器，没有类型检查：唯一的构建步骤是 `scripts/build-client.mjs` 把分片拼成
`lib/client.js`（`npm test` 会先跑它，CI 也先跑它）。所以测试是唯一的安全网，
它的形状也就跟着这个事实长：**纯规则用断言钉死，UI 用真实渲染跑一遍**。

```bash
npm test                 # node --test test/*.test.mjs
npm run test:render      # node test/render-smoke.mjs
```

单个文件：`node --test test/tree.test.mjs`。

测试全部用 `node:test` + `node:assert`，没有第三方测试框架、没有 DOM 实现依赖——
`render-smoke` 自带一个极小的假 document。

## 1. 132个测试文件，各自钉住什么

| 文件 | 行数 | 钉住的东西 |
|---|---|---|
| `test/tree.test.mjs` | 680 | 树投影的规则 R1–R5：嵌套、计数、降级、环、`sessionHome`、每个节点都带 `homeWorkspaceId`（它属于哪个工作区，与 `workspaceId` 不是一回事） |
| `test/new-session-workspace.test.mjs` | 130 | 新建会话的工作区解析：树节点 id、窗口传来的裸 uuid、当前目录三个 id 空间落到同一个答案；已知但没有归属的节点回 `null`，不回退当前目录——这个 `null` 就是入口的开关。`canStartDraft` 只认有 `homeWorkspaceId` 的地方（工作区、工作区里的文件夹），根目录 / 未分组 / 工作区外的文件夹全关；`draftFolderOf` 只在「要求的那一行确实是这个工作区里的文件夹」时才给落点：工作区行、固定视图、别的工作区里的文件夹、树里没有的 id 都不给 |
| `test/default-workspace.test.mjs` | 138 | 「默认工作区」只是一个 id，不是位置：DSH 私有 state 里还留着的那个 id 一旦没有对应的工作区，面板就报「没有默认」而不是把第一个工作区顶上去；只有那个 id 真的还注册着，那一行才带 `default` 标记，别的行显式 `false` |
| `test/tree-mirror.test.mjs` | 178 | 客户端只持有**遍历**、不持有**规则**——同一问题在两处必须同答案 |
| `test/sessions.test.mjs` | 229 | 合并视图：一个会话"是什么"的唯一判定处 |
| `test/store.test.mjs` | 432 | 侧车存储、原子写、revision、损坏隔离，以及改它的两个规则模块 |
| `test/revision.test.mjs` | 183 | 乐观锁的两端：侧车拒绝过期写，HTTP 层把 409 送到客户端 |
| `test/shortcuts.test.mjs` | 159 | 快捷方式永不移动目标；主题 store 的往返 |
| `test/flags.test.mjs` | 184 | 收藏/待办标记 → 快捷方式的一次性迁移：幂等、写失败先留旧标记、过期标记不中断启动 |
| `test/favorites-list.test.mjs` | 71 | `favorites` / `todos` 是成员表，不是行表：两条快捷方式指同一个会话只算一次；别的容器、别的 kind、空树都答空表 |
| `test/theme.test.mjs` | 104 | 主题 store 只交出窗口用的 token，且拒绝注入 |
| `test/theme-report.test.mjs` | 132 | 面板**上报**的那一半：DSH 把调色板声明在 `body` 上、值是 `var()` 引用 |
| `test/bridge.test.mjs` | 143 | 总线的边界：容量、30 秒时效、游标、坏订阅者 |
| `test/keymap.test.mjs` | 167 | 快捷键的规则层：命令 id 唯一、每条缺省和弦都是规范写法且可绑定、组序固定、「在独立窗口中打开」在面板组、新建文件夹在操作组；和弦语法的别名与拒绝；`mod` 与 `ctrl` 在 Mac 上是两个键、在 Windows 上是同一个键；冲突按表序裁决，输家报 `{ id, chord, resolved, owner }`；覆盖、`null` 解绑与坏值回退；`normalizeKeyBindings` 丢掉未知 id、写不成和弦的值和重复缺省的覆盖；录制语义（裸 Delete 解绑、只按修饰键不算、Esc 本身可录）与显示（`Ctrl+Shift+K` / `⌘⇧K` / `⇧D` / `Esc` / `↑`） |
| `test/keymap-client.test.mjs` | 146 | bundle 里那份同构拷贝与 `src/domain/keymap.js` 逐条对得上：命令表、和弦语法（17 个样本 × 两个平台）、`keymapBindings` 与 `resolveBindings`（7 张覆盖表 × 两个平台）、`keymapHit` 只认自己那张表的 id、`keymapRecord` 的三种结局（解绑 / 忽略 / 和弦，Esc 落在和弦里） |
| `test/free-resize.test.mjs` | 280 | 浮窗自由落位的矩形算术：拉边只动被拉的那一对边、对边钉着不动，所以往里拉到 560×360 是那一对停在原地，而不是整块跟着指针滑走；视口减去 8px 阴影留白收口，视口为 0（单测、SSR）时只认下限；`clampedFree` 把拖出屏幕的卡片推回来；八只把手（四边 5px 条、四角 12px）的类名与 `assets/panel.css` 里的光标逐条对得上，边框上一笔都不画、z-index 高过底部 28px 状态栏，八只把手各有一条光标规则；矩形存成窗口的比例（`left`/`top` 恒为比例，`width`/`height` 在 `fixed` 下是像素、在 `percent` 下是比例），`rectPx` 按当前窗口读回来、窗口变大卡片跟着走，`adaptRect` 换读法时像素不变，装不下的矩形收进视口，没有窗口时 percent 矩形不落位；最大化整个落在样式表里：`[data-maximized="true"]` 从共用安全顶 `--se-safe-top` 起，左、右、下贴边，放开拖出来的 8px 阴影留白、不加圆角，客户端不算像素框也不另存矩形；标题栏里「独立窗口」排在「最大化」前面；默认居中盒子、自由拖放与拉边和最大化共用安全顶 `var(--dsh-frame-top-clearance, max(24px, var(--dsh-frame-overlay-top, 24px)))`，优先取最大化起步的 chrome clearance，宿主未公布时才退回 overlay-top / 24px，拖动、北边与矩形换算都把卡片限制在该上沿以下，隐藏探针用同一表达式把 CSS 长度解析为像素 |
| `test/sidebar-time.test.mjs` | 167 | 侧边栏文件夹 / 工作区行最右侧画出最后会话时间（issue #7）：每个会话的 `at` 沿 home 向祖辈折叠，工作区取它底下最新的那一条、空容器没有时间；父链成环只走一遍；快捷方式行读它指向的目标（会话读活动时间，文件夹 / 工作区读目标的最新时间），死指针没有时间；`activityAtOf` 与 `timeLabelOf` 是同一条规则；行里画出的 `.se-sbtree-time` 文本与空容器不画时间；数量带圆括号，尾部按钮条只对悬停与键盘焦点（:focus-visible / :has）展开、不对鼠标点过的行 :focus-within 常驻；面板主列表的 `ContainerRow` 把时间写进 `.col-date`、带 `has-date` 才显示日期列，左侧树行不画日期 |
| `test/sidebar-search.test.mjs` | 156 | 侧边栏搜索把文件夹 / 工作区本身算作结果：树与扁平列表共用一条谓词，按名字和路径命中、会话命中时祖先保留、all-sessions 与回收站不参与；扁平列表把命中的容器排在会话之前（快捷方式仍跳目标），容器的按下切回树；无查询时扁平列表仍只有会话 |
| `test/settings.test.mjs` | 675 | 设置文档的默认值、合并、归一化；日期格式与大小单位是封闭词表；退休的 `search` 组（旧 `indexIdle` / `indexCache` / `officialIndex`）不再出现在默认文档，归一化与合并丢弃它，陈旧补丁也不能带回；入口位置、物理效果与悬浮球样式的候选各自独立；壁纸总开关是单个布尔 `engineEnabled`（默认关），旧的逐张 `liveIds` 即使合法也被丢弃，模糊、磨砂、暗度是限幅百分比，自定义名只收文件名；补丁只改自己那一组，不扰动相邻设置；壁纸磨砂 / 暗度默认 40 / 0，启动增强默认开、旧文档缺键按开补齐；`wallpaper.fps` 默认 20，只收 5–60 的有限数字并四舍五入、越界夹边，旧文档缺键或给字符串等非法值仍按 20，部分保存帧率不扰动其余壁纸设置；电池模式下暂停播放默认开，只收布尔，显式 false 经合并保留，非法值回默认 |
| `test/settings-page.test.mjs` | 875 | 设置页真实渲染：打开方式（默认打开方式与入口位置的四选一（含全部关闭）、物理效果开关只写自己的键、悬浮球样式五选一）、没有自管搜索索引组（不渲染旧索引开关、从不请求 `/search/index`，AI 摘要等其他组仍正常加载）、AI 字段组（模型与强度都是从宿主目录画出来的 `<select>`、换模型要清掉强度、三个「生成哪几项」开关各自保存、一键补齐的三种答案：入队 / 没活干 / 被拒、累计花费是 token 不是钱）、「关于」组（只剩检查更新、说明与两处链接）、数据目录组（清理缓存在这一组）、危险操作组（DELETE 才亮红按钮）、十二组的先后顺序（功能入口排第三、快捷键组紧跟列表）、显示格式、写请求的 body；Electron 组件的借用：扫描 chip 排在 install 后面、扫出来的候选行、借用走 POST，不用 PUT（借用不是设置）、借用态显示路径，不显示体积、点「断开借用」只发一次 remove；保存下来的设置经 `settingsStore` 交给还挂着的面板（这一组现在是窗口缩放两档 + 遮罩 + 点遮罩关闭，拨一下开关，面板那边读到的就是宿主归一化后的整份文档） |
| `test/keymap-settings.test.mjs` | 107 | 快捷键组真实渲染：两个分组默认折起来，展开后 12 个 chip（四条面板命令 + 八条操作命令；首条是 panel.open 的 Ctrl+Shift+E、次条 Esc、第四条是 session.detach 的 Shift+D、第五条是 folder.new 的 Ctrl+Shift+N），只展开「面板功能」时 4 个、改过的和弦替换缺省标签、输掉冲突的那条标成未绑定并在 title 里点名赢家、没有覆盖时「恢复默认」置灰、按下它 PUT 的 body 恰好是 `{ keys: { bindings: {} } }` 且页面重新画出 Ctrl+C |
| `test/feature-entries.test.mjs` | 74 | 功能入口组真实渲染：三档样式 chip 与七个入口开关默认全开，两张卡各自点名（会话顶部按钮 / 会话右键菜单）；点「仅显示图标」PUT 的 body 是 `{ shell: { header: { style: "icon", hidden: [] } } }`，点「关闭」同理，页面随后画出对应档位；关掉归档只写 `hidden: ["archive"]`，关掉菜单里的显示只写 `shell.menu.hidden: ["reveal"]` |
| `test/settings-sliders.test.mjs` | 409 | 四根滑杆：模糊度 / 磨砂度 / 壁纸暗度各读自己的键，都是 0–100 的百分比；帧率滑杆是 5–60 fps 的整数、默认 20、读数按范围定位填充，只写 `wallpaper.fps`，旧文档缺键显示 20，数字框越过 5–60 会夹到边界，壁纸总开关关闭时整个控件连同回退置灰。外观滑杆拖动只改读数、松手才 PUT 那一个键；拖动途中的停顿不是松手（按住时不写，否则松手那次会和中间值抢同一个 If-Match）；上一次写还没回答时下一次松手排队等它，第二次 PUT 引用的计数是第一次写回的那个（If-Match 4 → 5），迟到的回答不会把手指下的数字顶回去；滑杆旁的数值本身是输入框（键入不写、回车才发、Esc 撤回、超过上限夹到边界、清空不等于 0）；回退按钮常驻四根滑杆（默认值 0 / 40 / 0 / 20，数值已是默认时置灰，按下写的是默认值不是「减一步」）；轨道读 `assets/panel.css` 自证是固定 150 px、不用 vw、不随行拉伸；遮罩黑度用同一个控件，文档里存 0–0.8、屏上读 0–80 %，键入 25 存回 0.25；宿主给所有元素加的 corner-shape:superellipse 会把 50% 圆角画成圆角方形，所以状态点、进度条、滑杆轨道与滑块、开关、悬浮球球面与设置页样式缩略图都显式 corner-shape:round；球默认停在视口右侧中间（right:22px、top:calc(50% - 32px)）；「独立窗口」组顶部的 GPU 开关默认开，只写 `shell.window.gpu` 这一个键；壁纸组的启动增强开关默认开，点击只写 `wallpaper.startupEnhance` 这一个键，重开设置页与已存配置都按真实状态渲染；电池模式下暂停播放默认开、没有已启用壁纸时禁用，点击只写 `wallpaper.pauseOnBattery` 这一个键 |
| `test/settings-datadir.test.mjs` | 207 | 数据目录组：还原至默认位置只在「有默认目录、且不是环境变量钉住」时出现、点它走 inspect→migrate（不是「更改位置」）且完成文案是「已还原至默认位置」、清理缓存的按钮就在这一组、占用大小在清理缓存与安装/卸载组件之后会重新读一次（harness 的 useEffect 现在认 deps） |
| `test/display-format.test.mjs` | 98 | 两种日期格式与两种大小单位真正打印出来的样子：距今时间只走分钟 / 小时 / 天三档（不出现月、年、「昨天」），固定 KB 不换单位 |
| `test/session-state.test.mjs` | 117 | DSH 自己的界面读的那一个布尔集合 |
| `test/live-state.test.mjs` | 124 | 「进行中」只在核说自己拿着的时候才亮：假「进行中」比漏标更糟（它锁住一行、挡住归档与删除），所以出处看核给的持有序，`ctx.sessions` 不算 |
| `test/session-sync.test.mjs` | 317 | DSH 自己的变更推给面板的代价：一次回复不许变成四次重绘、翻个徽标不许变成一次文件系统遍历；**没有订阅者也照发**（轮询读同一根总线，静默等于让兜底也聋掉）；三档代价分开——structural 才重扫文件系统、content 读缓存但会重画、cosmetic 只改运行集所以客户端连画都不重 |
| `test/storage-watch.test.mjs` | 214 | 存储目录的轮询：第一次读只是基线不是通知、`storages/workspace.json` 被改写只报一次（带 `refresh`、`structural`、在跑的会话 id）、没变就继续安静、**没有订阅者也照样发布**（否则 `/bridge/poll` 永远问不到东西）；`sessions/` 下多一个或少一个会话目录也算结构变化（`reason: "sessions"`、`structural: true`），而在会话目录里追加日志不算 |
| `test/subagents.test.mjs` | 80 | 子智能体绑定四问；fork 带 `parentSession` 但是独立会话 |
| `test/trash.test.mjs` | 802 | 回收站：删除、恢复阶梯、清空、对账，以及 DSH 工作区登记——删除即解绑（拒绝解绑就搬回并撤销条目）、恢复即绑回（绑不回去不算失败）、没有 registry 的宿主照常工作，以及启动时把旧版本留下的幽灵条目从登记里清掉；DSH 投影缓存的那一行跟着 payload 一起删（兄弟会话的那行不动），否则被删掉的空会话在下次重启前一直以「无效」的样子回来；开着的会话先停（cancel → whenIdle → 摘登记行 → 冲刷 → 关写句柄）再搬，且**绝不 dispose 它的 fiber**；宿主从没打开过的冷会话删完自己补一条 `api-session/removed` |
| `test/trash-subagent.test.mjs` | 182 | 子智能体自己进回收站：只搬它自己的 payload、父会话的日志留着、`parentSession` 记在条目上；删父会话时整条链（父 + 子 + 孙）一起走；正在跑的那一条被跳进 `skipped`，整批不因此失败 |
| `test/move.test.mjs` | 842 | 跨 workspace 移动以及复制到目标工作区的落盘在一个事务里完成；开着的空会话要先 cancel → whenIdle → 摘登记行 → 冲刷 → 关写句柄再搬（Windows 不许改名一个里面还有打开文件的目录），fiber 一次都不 dispose（dispose 会卸载宿主建 agent 的那个 Cordis scope，下一次新建会话报 `cannot create effect on inactive context`），目录忙时退避重试 |
| `test/move-copy.test.mjs` | 129 | 跨 workspace 复制出的会话拿新 id 并保留原事件与标题；副本的 delivery marker 重定向到新 id；纯重定向保留 inherited marker、无关日志行和末尾换行 |
| `test/live-session.test.mjs` | 152 | 「把会话从宿主手里拿回来」的三个约定：`stopSession` 只 cancel + 等 idle + 摘登记行，`scope.dispose` 一次都不调（有断言钉住）；`releaseWriters` 只关这个会话的写句柄、等 retirement、同一个句柄只关一次、关不动就如实报 `stillOwned` 而**不抛**；`detachSession` 优先走 carrier entry 的 `detach` 并回报有没有解绑，`announceSessionRemoved` 只在有事件总线时发 `api-session/removed`（DSH 只为活会话转发这条，冷会话没人替它发） |
| `test/placement-move.test.mjs` | 276 | 往工作区行或工作区里的文件夹放会话：同工作区只写 placement、日志不动；跨工作区不带 `move:true` 直接 400「这个文件夹只接受它所在工作区里的会话」且一个字没写；带了就先按 /move 把 payload 搬进目标工作区再写 placement（header 的 cwd 跟着改；工作区行与文件夹都一样）；一批里有一条正在跑，那条进 `failed`、其余照摆；整批都搬不动就抛 `session-active`，revision 不动 |
| `test/placement-pending.test.mjs` | 108 | 文件夹里新建会话的**意图**路由：工作区里的文件夹与工作区行都能 arm，带上此刻已有的会话 id 当基线；没给 parent、树里没有的节点、装不下会话的容器（根目录、工作区外的文件夹）都在 arm 之前就 400，未分组能装会话但装不进草稿，单独一句 400 |
| `test/pending-drafts.test.mjs` | 247 | 意图落地的判据（全部是"不是它"的理由）：点击之后出现的那一条才进文件夹；已在基线里、早于意图 3 秒以上、别的工作区、子智能体、回收站、已归档、已经带 placement 的都不碰；没有 `createdAt` 时只靠基线；过了 120 秒作废、父节点在此期间消失就丢弃、同一文件夹只留最新一条、两个文件夹各等各的、host 拒绝一次就放弃（同一个请求会被同样拒绝）、arm 缺参数抛错、cancel / dispose 之后什么都不剩、轮询真的会在没人调 `settle()` 时把会话摆进去 |
| `test/datadir.test.mjs` | 702 | 数据目录迁移：预检、七步、回滚、`.location`；迁移先退出运行中或待预热的 helper，退出失败则中止且不复制，无 helper 时不构造控制器 |
| `test/data-layout.test.mjs` | 126 | 文档搬家：七份文档进 `userdata/` 与 `cache/`、其余路径原地不动、重复运行不覆盖目标、根上旧 `settings.v1.json` 仍被读到 |
| `test/component.test.mjs` | 607 | 组件状态机：单飞锁、复用、校验、pending 清扫；以及借用——`inspectBorrowed` 的三种否决（空目录、只有二进制、没有版本号）、有界扫描（命中即停、跳过 `node_modules` 与超深目录）、借用后 `phase` / `source` / `borrowed`、被借的树逐字未变、树被删后自动降级 `absent`、卸载只删自己的 `helper-app`、数据目录内路径一律 `component-borrow-invalid` |
| `test/component-install.test.mjs` | 87 | 安装入参的守卫：只认 `source`（mirror / github）与 `borrowed`，别的键一律 400 `unknown install option`；设置页「扫描其它插件 → 借用」发的那一份 body 有回归用例（它一度被这道校验挡掉）；`retry` 走同一套校验 |
| `test/export.test.mjs` | 296 | 会话日志 → Markdown / JSONL：真实形状（`time`、`data.message.content`、独立 `tool/call` 事件、`source.kind`）才算数——助手回复与工具调用曾经因为读错字段整类消失；注入上下文与系统提示不进正文；压缩摘要与被替换片段**只报告、不丢弃** |
| `test/summary-apply.test.mjs` | 103 | 直接驱动 `POST /summaries/:id/apply` 这个真实路由（用内存侧车代替磁盘）：描述**追加**在用户备注后面，不覆盖、重复点两次不会贴两遍、标签只并勾选的那几个并写进标签库、不勾等于全并、过期勾选回 `nothing-to-apply`、字段名不认识回 `bad-request`、记录里没有的字段不能应用 |
| `test/summaries.test.mjs` | 921 | AI 字段而不联网：stub 掉 `llm` 服务，断言送进模型的**正文**（只有双方发言，思考过程与工具输出从不出现，超长时头 55% 尾 45%）、提示词只列被要的字段（关掉的字段不在契约里）、回答的解析与校验（围栏与前后废话都读得出来、缺字段算缺失、`reasoning` 块不影响正文、工具调用块旁边的文字照收、只有工具调用则重试后报 `llm/tool-only`）、“乱答重试一次且两次都记账、两次都败不落盘”、待补清单只看**描述与标签**（备注抵描述、手写标签抵标签、手改标题不算）、标签先裁到 8 字再去重、生成时先看已有标签库并把它写进提示词、`alignTags()` 把同义词归到库里已有的写法、`mergeNote()` 只追加，不覆盖、`pickTags()` 只并勾选的且过期勾选算拒绝、队列单飞与取消（已写好的保留、一条失败不拖垮整批）、重复入队只算一次、token 账本（失败的尝试也记 `runs`）、模型目录 TTL 与单 provider 失败隔离、`effort` 是适配器自己的词所以换模型就丢；每个拒绝码映射到的 HTTP 状态（401 / 409 / 413 / 422 / 429 / 501 / 未知 500） |
| `test/detached-window.test.mjs` | 841 | 独立窗口的页面、路由、冒充 DSH 的 shim，以及 `?lang=` 决定的那一半文案；借用那条路的三个接口：launcher 把 `appDir` 当第一个参数、Host 的 runtime thunk 带上 `appDir`、`GET /component/scan` 与 `component-borrow-invalid` → 400；旧 key 的 Chromium profile 在启动前被扫掉；五条 /ui/ball-*.png 与五张 assets/ball/*.png 都在；浮窗几何：默认盒子与最大化共用安全顶，优先取 `--dsh-frame-top-clearance`，未公布时退回 `--dsh-frame-overlay-top` / 24px（百分比那条路已随预设删掉）；默认开硬件加速，`DSH_SE_DISABLE_GPU=1` 才退回软件渲染；设置里的 GPU 开关在 spawn 前读，查不到可用 GPU 时 Host 把 `shell.window.gpu` 写成 false，下次启动不再重试 |
| `test/detached-standby.test.mjs` | 514 | 用最小 Electron 替身驱动真实的独立窗口主脚本：启动增强的预热参数可隐藏启动，隐藏预热有超时回退但不自行退出；用户关闭时只隐藏窗口并恢复 Chromium 的可见性报告，让动态壁纸能暂停，首次绘制后的 `warm` 信号被记录；再次聚焦恢复报告、显示并复用唯一窗口同一实例；只有 `retain(false)` 才释放隐藏待机，可见窗口不被宿主打断而是在下一次关闭时正常退出；保留没有定时到期，15 秒首帧兜底只降低渲染频率、不退出窗口；应用退出路径不被拦截；helper 在页面加载完成与 `powerMonitor` 的 `on-battery` / `on-ac` 时经 `se:power` 推送布尔供电状态，销毁的窗口不再发送；preload 缓存并向 `se.power` 监听者回放最新状态，替换监听后旧回调不再收到，非布尔按 false |
| `test/admission.test.mjs` | 166 | API 路由保持宿主默认的 required 准入：只对 /session-navigator/api 前缀内、且携带唯一 dsh-se-session cookie（重复即无效）的请求，按常量时间比较匹配每插件实例的随机 token 并以 owner Peer 准入；Connection 或认证子服务缺失时只记 warn 不注册，helper 只在有 token 时写入 HttpOnly SameSite=Strict、路径限定 /session-navigator/api 的 cookie，路由源码不再写 auth: anonymous |
| `test/detached-wallpaper.test.mjs` | 890 | 独立窗口壁纸脚本与外观：只从本插件的 `/settings` 与 `/wallpaper` 取设置和宿主解析后的媒体地址，路由表只登记本插件自己的壁纸路由；每次轮询先读 `/settings`，`enabled` 关掉后清层且不再请求 `/wallpaper`，引擎模式下 `engineEnabled` 关掉时即使宿主给出条目也不画、后来关掉会移除已有层；引擎模式按宿主解析的 `engine.media`（带版本戳）画，下一次轮询跟随软件当前壁纸变化，没有条目时恢复素面，固定选择不回落；自定义上传的图片成为 `<img>` 层、不依赖引擎总开关，视频以静音循环的离屏 `<video>` 作源经 canvas 重画（位图按窗口封顶、DPR 上限 2，`requestVideoFrameCallback` 只在解码器出新帧才重绘，并丢弃预算内的回调；没有它时 rAF / 定时器也按预算限制）；帧率上限只收 5–60 的整数、缺省或非法按 20；默认每帧 50 ms，表驱动验证 5 / 20 / 45 / 60 与舍入、夹边，自定义上传视频与引擎视频在轮询改帧率后保持同一个 video / canvas 而定时器换到新周期，`requestVideoFrameCallback` 路径动态改用新预算；文件未变就地更新外观，清空、文件丢失、美化关闭、宿主失败或关闭开关都移除壁纸层与 CSS 变量，`?wallpaper=0` 不发请求；模糊度只动图片、磨砂度只动面板、暗度只动黑蒙版，三套外观对视频同样生效；实时渲染先保留预览，iframe 在 `data-state="warming"` 时保持全尺寸但透明，真实子页预热不碰 Cache Storage，只有 WebWallGL 的 `ready` 才显示画布，伪造消息、关闭或换图后迟到的消息都不能唤回旧 iframe，失败则保持预览且不为同一失败地址在轮询中重生；样式表确认 warming 用透明度隐藏而非 `display` / `visibility`；电池供电且 `pauseOnBattery` 开启时视频停在最后画面并停泵，轮询不重建同一 video / canvas，插电继续播放；关闭开关后电池上照常播放；无 2D canvas 的原生视频同样暂停并恢复；实时网页 / 场景在电池暂停时保留同一 iframe 与预览，父页只向当前帧发带壁纸 id 的暂停 / 恢复消息，轮询不重建、不退回静态图，插电后继续同一帧，关闭开关则不发送暂停 |
| `test/startup-enhance.test.mjs` | 271 | 启动增强的宿主判定与生命周期：引擎模式要求壁纸总开关、启动增强、引擎壁纸开关、引擎模式及当前库条目同时成立；自定义模式检查上传文件真实存在且路径合法，不能用文件名冒充壁纸；缺组件不报错也不预热；符合条件才调用 `prewarm` 且重复核对不重复启动；启动时预热、任一生效条件关掉会释放隐藏预热，尚未生出子进程或等待崩溃重试的预热也算待释放；快速连续写入只以最后一份设置收敛；释放期间的异步预热不抢跑；数据目录迁移期间跳过在途与新判定，结束后恢复预热；卸载后不再触发宿主动作 |
| `test/client-launch.test.mjs` | 966 | 两个入口对着 stub 宿主跑；独立窗口只画侧栏按钮、不画悬浮球；入口位置的三种形态（左下角 / 悬浮球 / 全部，球浮在浮窗之上并且也能把浮窗关掉）；球有自己的 2147483000 穿透层、球身 inline pointer-events:auto；球面五种头像（folder / deepseek / chatgpt / claude / grok）按设置切换、非法值回落 folder；球可拖动：4px 内算点击、拖完的落点写进 localStorage、下一次挂载从落点长出来，且贴边时被 clamp 回来；`ballStep` 按 dsh-pet 0.3.8 的参数钉物理：1400 px/s² 重力、0.78 弹性、只有地面摩擦、落地后静止不抖；抛掷速度按最近 150ms 的手势采样、软上限钳到 3600 px/s（末尾 1px 修正不会吃掉抛掷，松手前停顿也不算抛）；只有超过 500 px/s 的抛掷才启动物理，轻轻放下时球停在原处、不启动帧循环；物理开关关闭时也松手即停；系统要求减少动态效果时抛掷仍然飞，只省略挤压动画；两条"线上才炸"的路径；`settingsStore` 只收对象、递增版本号、取消订阅后不再叫 |
| `test/dock-host.test.mjs` | 96 | 右侧栏这一个落点：宿主有 `sidebarRightTabs` 时注册一个 tab 类型（id 即插槽 key、`keepMounted`、标题是 thunk、正文经 `sidebar.right.pane.tab` 交出）；`openDockSurface()` 调到 `openTab`，`panelStore` 随之说"开着"；宿主没有服务、或 `openTab` 拒绝，都退回浮窗并把原因写进 hint；卸载时注销一次；`mountPanel` 要容器、返回的 `unmount` 幂等、`unmountPanel` 等价 |
| `test/recent-strip.test.mjs` | 149 | 最近会话标签条（issue #4）：注册在 `conversation.header.leading`，宿主没有这个插槽时丢的是标签条而不是插件；入选规则只留一级、非空、未归档的会话并按 `updatedAt` 倒序、上限 12，`retainedBy.mainView` 决定当前标签；开关关闭时整行不画；开时每个会话一个标签、标签间有分隔线、末尾是刷新按钮，无标题的会话用词典里的占位词；点标签走 `uiWorkspace.openSession` |
| `test/component-dialog.test.mjs` | 198 | 缺 Electron 组件时点开的是安装器而不是一句话：弹窗的 kind 是 panel、正文就是设置页那个 ComponentPanel（下载 chip、借用扫描都在），打开独立窗口先 settle 再收面板 |
| `test/row-rename.test.mjs` | 185 | 列表行必须打开自己的重命名编辑器，别行的编辑器不算 |
| `test/row-rail.test.mjs` | 169 | 子会话引导线的几何：必须落在上面那个折叠箭头的中心（深度 0 与非 0 是两条式子） |
| `test/live-refresh.test.mjs` | 101 | 一次 push 的代价（Host 与 Client 之间的那道接口）：cosmetic 连画都不重（运行集已经就地补上）、老 Host 用 `refresh: false` 说的是同一件事、content 重画但**不买**文件系统遍历、structural 才走日志 |
| `test/row-memo.test.mjs` | 200 | 行 memo 的比较器两个方向都钉住：同样的事实、全新的对象必须算同一行（列表每次渲染都换 dragSet / rename / 回调包装，浅比较永不命中），而会话对象、勾选、重命名中的字、剪切标记、拖动集合、搜索命中任何一处动了都必须重画——答"同"错了是静静地显示旧行，答"不同"错了只是多画一次 |
| `test/list-containers.test.mjs` | 211 | 列表里哪些容器行该出现：搜索放宽到整棵树，筛选变成「含命中」的结果视图；「会话名」关掉后文件夹只能靠装着命中进来；「当前目录」时放宽整棵树这件事也不做 |
| `test/list-density.test.mjs` | 93 | 拥挤的列表滚动而不压行：`.listbody` 是唯一滚动面（`overflow:auto`、没有自己的 `height`/`max-height`、`overscroll-behavior:contain`）、`.row` / `.trow` / `.grp` 都是 `flex:0 0 auto`（压力落在容器上，不落在行上）、链上两处 `min-height:0` 都不能掉——少一处滚动条就永远不出现 |
| `test/row-width.test.mjs` | 87 | 行宽裁剪的不变量（直接读 `panel.css`）：行宽的求和必须恰好是「画出来的那些列」——面板变窄时 `data-cw` 收起的列（mid 少「状态」、slim 再少「标签」「大小」）要各自减掉，多一个少一个都会让行在某一列中间断掉、或在自己肚子里留出一截空白；求和末尾那 12px 必须等于 `.row` 真正的右内边距（改了内边距不改求和，行就错位）；名称列用 `max(110px, var(--w-name))` 取画出来的宽度（CSS 与 JS 拖动共用 110px 下限）；行与占位行共用同一个宽度，图标视图不受影响（卡片自己定 232px） |
| `test/column-drag.test.mjs` | 71 | 列宽拖动的实际宽度：自动贴合只挤名字列且保留 110px 下限；拖动以画出来的宽度起算，并把当时的名字宽记在本次手势里，别的列增长不被自动挤压抵消；窗格缩到起点以下时冻宽按缩掉的像素让回，仍服从自动贴合与下限，回到原宽不跳；切换密度不继承旧手势；名字、大小与其余列各自的下限及 480px 上限 |
| `test/container-time-order.test.mjs` | 61 | 容器行按上次对话的时间排：文件夹与工作区用所显示的会话投影取到的最新时间，无会话的为无时间；降序从新到旧，升序从旧到新且无时间在最前；同时间保留树的顺序、候选数组不原地重排；快捷方式用目标显示的时间；按名称或大小时容器行保持树顺序 |
| `test/official-search.test.mjs` | 311 | 官方正文搜索适配（13 项）：能力必须启用且同时索引 `prompt` 与 `response`；查询先校验再调流、trim 后显式请求两个字段与原样官方命中（无 `count`）；默认与非法 `limit`；只有索引中的不完整结果允许续查；失败或无解释的不完整均报 `SESSION_SEARCH_INDEX_FAILED`；官方错误码透传与 HTTP 映射；运行时只走 `api.sessionSearch` 并传快照会话 ID、`limit`、`signal`、`continuation`；`GET /search/content` 是唯一搜索路由；`PUT /settings` 会从已落盘旧文档里删掉退休的 `search` 组 |
| `test/search-scope.test.mjs` | — | 搜索范围的**位置**（所有位置 / 当前目录）与四个字段：默认三项且位置为所有位置、会话内容只看 host 命中、搜索缺省是整库范围、选了当前目录才收窄、弹窗把位置放在字段之上、虚拟目录与工作区等本地过滤仍保留、面板确实把范围传给了列表 |
| `test/marquee.test.mjs` | 577 | 鼠标框选：矩形归一化（反向拖也成立）、任何重叠都算命中而仅相邻不算、零面积等于点击（什么都不选）、集合没变不重报、按在控件上不起框、**没选中的行是表面（起框）而已选中的行留给自己拖**（`rowDraggable`）、没有复选框的行不进集合、ctrl 是并集、靠近边缘自动滚动且到顶就停、右键不起框也不会被当成清空、被调用方中途停掉不算点击、**列表滚动后不靠 mousemove 也要重算命中**、**起始点钉在行上，不钉在屏幕上（滚一格框就跟着长高，滚两格不重复累加）**、**祖先把面板推走后框仍贴着指针**（每帧重读 pane 矩形）、**按在还不能拖的行上松手不算清空**（只有按在空白处的没动过才算，Ctrl+点未勾行不再先把整集清掉） |
| `test/selection.test.mjs` | 206 | 勾选与多选的手势只用一双手就说得清：普通点击**只选那一行**（多选被折叠成它，会话与容器同样对待）、右键保留整份多选（菜单要对整批生效）、右键点集合外的行仍然只选中它、Ctrl+点击把第二行**加进去**（而不是把第一行顶掉）、连加到三行、Ctrl+点已勾的行把它取消、Ctrl+点容器把容器并进会话集合、`altKey` 不算修饰键（浏览器会先吃掉它）、列头 `all` 补全可见集、再按一次清空、`checkRow("all", "on")` 幂等、空视图不改动勾选集、`checkRow` 的第三个参数就是面板真正画出来的那一集（会话 + 文件夹/工作区/引用，特殊文件夹不在内），不给时才退回可见会话 |
| `test/reorder.test.mjs` | 94 | 名次那条路由：workspace 的名次落在 `workspaceOrder`、快捷方式落在自己的 `order`；一个名字对不上任何节点的 id（例如多打一层 `w-`）回 `404 node-not-found`，不给没人画的行写名次；`order` 不是数字不进文档；过期 revision 仍由侧车挡 |
| `test/bridge-poll.test.mjs` | 201 | 桥的两条路径：独立窗口的刷新只能作为 `refresh` 命令走出进程（面板自己拉、窗口只发命令），而窗口挂载时先发一条 `status-request`、再发 `refresh`（两条命令走同一个 `POST /bridge/commands`，所以断言按 kind 数，不按条数）、轮询按游标追问且同一条 `seq` 不执行两次、**没收到 `ready` 时的第一次轮询只是取位置，不放历史**、`ready` 的游标比本地小就是宿主重启（当作一次 `host-restart` 重载，且不声称谁知道哪些会话在跑）、首次连接吸收游标（不重放挂载前的 `open-session`）；断开时流被关掉 |
| `test/bridge-events.test.mjs` | 203 | 两份 document 的对等通知：写请求落地后 host 自己发一条 `changed`（读请求不发，`/bridge/`、`/component/`、`/search/`、`/summarize` 这些自己会刷新或自己会重载页面的前缀也不发），发的是匹配到的路由，不是原始 URL；调色板**真的变了**才发 `theme-changed`（同一份重复上报不算，只换了 token 值也算变了）；`POST /bridge/commands` 回包带 `listeners`（窗口自己算一个，用它判断有没有人在听）；`lang-changed` 的 `lang` 走 `normalizeLang`，八种语言码全过、`ja-JP` 归成 `ja`、`pt-BR` 丢掉；`session-status` 的 `rows` 由路由重建——未知的 `pending` 猜成已知就等于凭坏数据挂上「等待审批」，所以那种值单独出现时整行丢掉、带着 `running` 时留下但 `pending` 归 `null`，`id` 截 200、最多 500 行 |
| `test/status-board.test.mjs` | 131 | 状态的"迟到"：总线只留 30 秒、页面不变就不重播，所以晚开的窗口问到的是一根空总线——host 状态板记住最新一格，`status-request` 立刻用缓存答，`GET /bridge/status` 交出同一份；窗口按 `at` 比较，晚到的旧快照不许把新的顶回去；等待类型变了算新快照 |
| `test/session-status.test.mjs` | 143 | 会话状态怎么跨进程：只投影有信号的三样（在跑 / 在等 / 未读完成），空投影也发一条消息，不是沉默（窗口要靠它擦掉上一份徽章）；同一份快照不重复发（总线只留 30 秒、64 个槽，重绘会把握手挤掉），但**被问就重播**：`publishStatusSnapshot(rows, true)` 跳过去重，给刚打开的窗口一份现成快照；发出的是 `POST /bridge/commands` 上的 `session-status`，窗口侧收到就走 `applyPeerStatus` |
| `test/dsh-refresh.test.mjs` | 67 | 谁有资格替 DSH 重读会话列表：面板拿得到 `sessions` 服务，独立窗口的 shim 也答应同一个 `refresh`（空函数），所以「有 refresh 就算」在窗口里会误判成能刷；判据改成 shim 那个 `hostBridge` 成员在就不算，写的一方据此才敢发 `needsDsh` |
| `test/double-press.test.mjs` | 48 | 双击时限：同一行两次按下都在 `DOUBLE_CLICK_MS` 内才算、慢一拍就是两次单击（而且那次慢按成为新的一对的开始）、换一行不配对、一次双击用掉这一对所以第三下重新开始、没有名字的目标永远不算 |
| `test/drag-set.test.mjs` | 67 | 多选拖动的那一次拆分：容器与会话按树和索引分流，不按 id 前缀、陌生 id 丢掉，不去猜、重复 id 只走一次、容器永远不会被当会话、没有索引时非容器都算会话、空集拆成空集 |
| `test/quick-access.test.mjs` | 93 | 快速访问是一条序列：只有真实容器能当书签、整份快照语义：没列出的书签会被删掉、陌生 id 进 `skipped`、不是容器的行一律清掉 |
| `test/filter-dialog.test.mjs` | 115 | 筛选对话框的两个出口：重置还要按应用，取消是一步；没东西可取消时它不存在 |
| `test/heads.test.mjs` | 158 | 会话 header 扫描：换过格式版本的日志仍找得到、同 id 只出一份、无日志目录跳过；以及按文件缓存——没动过的日志只解一次（第二次拿到同一个对象），而**同尺寸同 mtime 的覆写仍算改写**（只信 size + mtime 会读到旧 header，ctime 才拦得住） |
| `test/logfacts.test.mjs` | 253 | 日志只答一个问题：有没有过一轮对话，只读头时的窗口边界，以及「一轮没关」不再被当成状态；缓存按日志一份且容量跟着会话数走（比旧的 512 条窗口更大的一批日志也仍然命中），日志长出第一轮对话后要重读 |
| `test/reader.test.mjs` | 101 | 快照的两条边界：overlay 读的是**调用那一刻**的样子（侧车文档写入不 bump epoch，所以整份快照不能缓存），tree 在第一次读取时才建、也只建一次（`snapshot.tree === snapshot.tree`，序列化后再比对仍一致） |
| `test/manifest.test.mjs` | 392 | L0 的三条纪律：**命中时不开文件**（清单里的 header 与日志里的 cwd 故意不一致，谁被返回就说明谁被读了）、**改写过就不认**（同样长度的重写仍走解码）、**上次没找到的条目会被剔掉**；另外 manifest 的坏 JSON / 别的 schema 版本 / 单条损坏都当空，projection cache 用等长坏内容 + 还原 mtime 证明确实没读文件；写盘时机不再是「变化后 3 秒」——**安静 60 秒**才落盘，10 分钟的硬上限兜底，期间任何新变化都重置安静窗口（三条各钉一头：刚脏时文件必须不存在、凑不满安静期也要在上限时写出、第二次变化要把时钟拨回） |
| `test/annotations.test.mjs` | 32 | 注解 id 守卫：`__proto__` / `constructor` / `prototype` 不能变成幻影条目 |
| `test/reveal.test.mjs` | 237 | reveal 白名单：只开自己列出来的路径（UNC 路径是凭据泄漏，不是便利） |
| `test/panel-hooks.test.mjs` | 120 | 面板与 hook 的接缝：分片里每个 `useXxx()` 都有声明、hook 的 `return { … }` 覆盖调用方解构的每个名字、`onRename:` 交出去的符号确实来自某处；拆 hook 时漏一个 return 键会让面板一打开就落进 `.se-crash`（`renameEntity` 就是这么丢的） |
| `test/reveal-agent-lifecycle.test.mjs` | 77 | 常驻的 reveal agent 不许拖住父进程：真开一个子进程预热、不调用 `process.exit`，20 秒内必须自己退出；去掉 `unref()` 时这条会挂 20 秒后报「the warm-up held the process open」，它钉的就是干净 checkout 里整套测试停在 453 的那个 bug |
| `test/update.test.mjs` | 128 | 更新检查：数字段比较、npm registry 的 latest 响应、5 分钟缓存、失败码，不是假"已是最新" |
| `test/about.test.mjs` | 308 | 链接白名单与降级链，以及缓存清理只清自己的（quarantine 与会话不动，组件在装就跳过，独立窗口的 Chromium profile 要关着窗口才清） |
| `test/notes-gate.test.mjs` | 125 | 更新说明什么时候说、什么时候闭嘴：每个版本一次，没记过版本的机器首次也播；「已经说过」记在 host 的文件里，不是 localStorage（web GUI 每次启动换端口就是一个新的 origin，空存储会把公告变成每次开机都弹） |
| `test/notes.test.mjs` | 193 | 更新说明本身：changelog 解析成块、checkout 与安装副本两份候选文件谁说了算、两者必须逐字一致（不一致说明发版会带上旧说明）、十份文件的条目数与版本号互相齐平（可以写着 package.json 的下一号，但不许落后），以及读哪份文件由页面带上来的 `lang` 决定、没带才看设置里的界面语言 |
| `test/locale-parity.test.mjs` | 88 | `zh` 与 `en` 两份 `settings` 的键集合一致、占位符一致、英文标签放得下（另外六种语言由 `check-i18n.mjs` 校验）；设置页的 token 块必须自带 `--sm-danger` |
| `test/panel-copy.test.mjs` | 189 | 面板每一句中文都有英文对照：英文表覆盖全部 `T()`、没有裸中文残留（注释与样式表除外）、占位符不丢；固定目录与默认工作区也走字典；shim 同理（例外是 `L()`） |
| `test/lang-chain.test.mjs` | 93 | 一份语言清单四处一致：`assets/i18n/` 目录、`src/lang.js` 的 `LANGS`、helper 与 shim 各自抄的常量、产物从词典派生的清单；`LANGS.length` 为 10；`normalizeLang` 把区域码归到基语言、把没有词典的码归成空串；桥与 `/detached/open` 只放行这份清单 |
| `test/reset.test.mjs` | 213 | 清除数据：一个字都没动之前先验 `DELETE`、五份侧车与回收站本体一起删、组件与数据目录本身留下、迁移路径写回 |
| `test/projcache.test.mjs` | 178 | 投影缓存的复用键（size + mtime）：没动过的文件不读第二遍，而**任何**改动都得被发现——最硬的一条是第二次写入等长内容并把旧 mtime 放回去，只信键的读取器仍会答出旧标题；另有 reader 单飞与清缓存；40 条记录（超过一次读 8 条的窗口）两次读出来顺序一致、每条都穿着自己的事实 |
| `test/workspace-bands.test.mjs` | 107 | 「所有会话」按工作区切带：行落到哪个工作区（子会话跟父会话）、带序按树 DFS（含拖进用户文件夹的工作区仍留在文件夹位置）、树不认识的工作区排在已知之后、没有工作区的沉底、标题取工作区名字而视图过期时回落到 id |
| `test/routes-contract.test.mjs` | 567 | `ROUTES` 表的契约：表项与 `src/routes/` 的键一一对应、`statusFor` 的历史映射、没映射的码一律 500、`session-not-found` 与 `session/not-found` 两种拼写同答、`messageFor` 分语言回退、所有 4xx 信封同形、每条写路由对不能用的 body 给 4xx、抛出的码都能在表里找到、原始上传（`image/png`）通过真实分发器而不被 JSON 守卫拦下，跨站与表单体仍分别被 403/415 拒绝 |
| `test/wallpaper.test.mjs` | 393 | 独立窗口的壁纸路由（引擎读取用空桩隔离，不依赖本机安装）：初始 `GET /wallpaper` 是 `{ file: null, mode: engine, engine: null }`；上传把字节直接流进 `<数据目录>/wallpaper/wallpaper.<ext>` 并把模式写成 `custom`，不留临时文件，第二次上传清掉旧扩展名，媒体路由答 200 与 `Range: bytes=2-5` 的 206 + `Content-Range`；非图片视频扩展名与空体被拒且目录不动；删除后目录消失、设置清名并回到跟随引擎；文件被外部删掉时 `file` 为 `null` 而模式仍是 `custom`；上传只受磁盘余量约束（余量不够抛 `disk-full` 且一个字节都不落盘）；引擎总开关默认关时宿主不解析引擎壁纸也不探测运行时但仍列出整库；总开关开而运行时缺失时网页、场景、视频都保留静态或原生画面，视频从不探测运行时；已装运行时后所有网页和场景都得到 `live`，没有逐张名单，`live` 地址尾部带归一化后的 `fps`，默认 20，显式保存的整数保留、小数取整、越界夹到 5 / 60、缺失或非法回落 20，视频条目不提供 `live`；自定义上传在总开关打开时仍可独立选用并显示 |
| `test/wallpaper-engine.test.mjs` | 81 | 临时安装根里放三个壁纸工程：打包场景的 project.json 写的是创作源 `scene.json`，但目录只有 `scene.pkg`，`resolveLive` 必须交得出 `scene.pkg`；真的带 `scene.json` 的松散场景仍交 `scene.json`；网页工程交 `index.html` |
| `test/webwallgl.test.mjs` | 724 | 可选 WebWallGL 运行时与只读工程文件，全部用注入 fetch、本地 tar/gzip 样本和临时工程驱动、不联网：tar 只取出固定包成员；状态只读，运行时为空时不建档不下载；显式安装才取包、校验摘要与成员，失败留下可读错误且不发布半成品，后续手动重试可恢复；卸载只删这个固定版本的运行时目录、保留上传的其它壁纸资产且重复调用幂等，DELETE 路由把本插件数据目录交给注入的运行时；安装前脚本路由只答注释占位，脚本与实时工程文件都固定 `no-store`、不带验证器也不做条件校验；工程路由用扫描器的 type 与归一入口路径并拒绝越界；单文件路由带 MIME 与 Range；在真实脚本沙箱中注入 fetch/WebWallGL，证明脚本从不读取 Cache Storage，并在创建渲染器前把 `window.caches` 置为不可用；原始场景包每次都 `no-store` 重读、同一松散场景加载只在内存临时复用且下一次渲染读取新字节、没有可写入的 Cache Storage；承载页把查询参数 `fps` 传给 WebWallGL 的 `createScene`：缺省或非法按 20，5–60 的整数保留，小数四舍五入，越界夹边；渲染器预热到 `onReady` 才通知父页显示，`load` 被拒或首帧后报错都释放渲染器并只通告一次；已预热的实例在文档隐藏时暂停一次、恢复可见时继续同一场景且不重读资源；电池暂停命令在预热中先记下、首帧就绪后暂停，同一实例只 pause/resume 不销毁、不重建、不重读资源，隐藏与电池两个暂停原因需都解除才恢复，并拒绝伪造来源 / 原点 / id / 状态；错误后的可见事件不再恢复已释放的实例；越界符号链接用例在不支持创建符号链接的机器上跳过 |
| `test/wallpaper-pages.test.mjs` | 458 | 设置页壁纸主开关、选择栏与手动运行时真实渲染：68 张库海报按四列三行分页（样式表自证 `repeat(4,minmax(0,1fr))`），首页只画 12 张并显示 `1 / 6`、上翻键置灰；按下一页换成第 13–24 张、两键都可用，一路翻到第 6 页只剩 8 张（61–68）、下翻键置灰，再按上翻回到第 5 页的 49–60；库正好 12 张时不分页也不画箭头，翻页按钮标题与 `aria-label` 走十语键；每张海报按 `kind` 挂可见类型胶囊且没有逐张动态渲染开关；打开设置页只读运行时状态、不发 POST；运行时缺失时已存为开启的总开关灰显且选择栏隐藏；运行时装好但总开关默认仍关、选择栏仍隐藏，直到手动打开；库缺失或为空时总开关同样置灰、列表隐藏；点击下载只发一次安装请求、不写设置，成功后解锁总开关但不自动打开；失败显示原因并可重试，总开关继续禁用、列表继续隐藏；卸载只由手动点击，删运行时但不写设置，若总开关存为开则灰显且列表隐藏；十种语言都译出总开关、运行时与卸载文案并删掉旧逐张键；壁纸开关关闭时保存的启动增强、运行时按钮、刷新、引擎总开关、四根滑杆与数字框/回退、自定义替换与清除全部置灰且仍是原值，跟随、12 张海报、分页、选择区与滚轮翻页都随选择区卸载而关闭，GPU 开关不受影响；重新打开只写 `{wallpaper:{enabled:true}}` 并恢复全部控件、已存引擎选择与两页海报；以关闭态打开时缺少运行时的下载按钮也置灰，打开后才恢复为期自身的解锁 |
| `test/check-docs.test.mjs` | 68 | 计数门禁本身要能红：汉字与数字写法读成同一个数、过期计数在两种写法下都被抓到、与仓库一致的句子放行、子集计数（「九条路由不写信封」）不被误判、`--fix` 按原句的写法改写 |
| `test/client-bundle-drift.test.mjs` | 61 | 磁盘上的 `lib/client.js` 能从 `src/client/` 逐字节重建（改了分片忘了重建就会红）；产物仍以 `window.__ModuleLoader__.load({ id: "dsh-session-navigator"` 开头并导出 `apply`/`inject`；清单列出的分片与目录内文件一一对应；**没有分片超过 2 000 行** |
| `test/i18n-render.test.mjs` | 350 | 十种语言各挂载一次面板：`DICTS` 键集等于 `LANGS`、`assets/i18n` 文件名同集合、每张表 `langCode` 自等且只有中文两份 `aiLang: "zh"`、十张 settings 键集相同、十张 panel 键集等于 en 且键是 `区.名` 形式的语义化英文 ID（zh 的值是中文译文而非键本身）、占位符多重集不丢、**每种语言的固定标签都换成自己的译文**、反向查非 zh 窗口不残留成串汉字（繁中与简体同形的 36 条豁免）、`normalizeLang` 的 `zh-CN`/`en_GB`/`pt-BR`/`zh-TW` 边界 |
| `test/ui-lang.test.mjs` | 149 | 插件自己的界面语言：`ui.lang` 默认 `auto`、`UI_LANGS` 等于 `auto` + `LANGS`、合并与归一化只收画得出的码、`applyUiLang()` 的返回值、`T()` 与 `uiLang()`/`aiLang()` 是否跟着走、繁中归到 `zh-hant` 且 `aiLang` 为 `zh`、十种语言自称互不相同；设置页真实渲染出下拉（`跟随 DSH` + 十个自名）、选中即发 `PUT /settings { ui: { lang } }`、存过的码回显为选中项 |
| `test/quick-drop.test.mjs` | 144 | 拖进快速访问的裁决：只有文件夹与工作区可被收藏、固定视图拒绝并说出是哪个视图、工作区不能塞进工作区、文件夹不能放进自己、合法投放返回 `null` 且不给劝导语、复制与移动偏好各按来源的许可作答、浏览器读不到 `dataTransfer` 时仍答得出偏好 |
| `test/status-linger.test.mjs` | 85 | 问答状态在行上「留一会儿」的规则：已答的问题不在被页面称为 live 的行上继续压着、没说自己为什么安静的行也留、被页面整个丢掉的行同样留、留到那一轮有机会开口为止、留的期间那一轮停了就落「空闲」、邻居的提问不影响别的会话 |
| `test/status-merge.test.mjs` | 54 | 状态表合并：每次宣告都交出一张新表、表里带着徽章要的三个字段、同一个状态重播两次行内容不变 |
| `test/theme-tokens.test.mjs` | 50 | 样式表读的每个 `--sm-*` 变量都得由它自己定义；`<select>` 的选项列表用主题色画，不用深色字面量；token 桥接从主题推导 raised 表面 |
| `test/service-handle.test.mjs` | 68 | 0.3.0 起宿主会强制 `inject`：清单里只写 slots / locale / uiWorkspace / uiSession 四处硬需求，shortcuts / sessions / hostBridge / sidebarRightTabs / sidebarRight 这些可选服务一律不写（缺一个整个插件就停在 PENDING）；页面把每个 `ctx.get(name)` 换成「读属性即抛 `cannot get property "…" without inject`」的 Proxy 时 `apply()` 不许抛、`serviceProperty` 答 `null`，真给了服务时同一读取器照常返回 |
| `test/render-smoke.mjs` | 1700 | 每个组件真实渲染一次（不是 `node --test` 的一部分）；详情栏的「AI 字段」段必须紧跟在「备注」之后并带着那一枚按钮，存了字段之后要画出标题/描述/标签三行、每个标签都是**已勾选**的开关并写着「合并所选（2）」；框选那窗 `.selrect` 必须在树里、空白处按下才起框；没选中的会话/文件夹/工作区行 `draggable` 必须是 false，选中或勾选后仍是 true；真起一次拖动后，勾选集（会话与容器两个半边）必须原样交到落点，浏览器读不到 `DataTransfer` 时仍从载荷里答；双击打开落在**第二次按下**上（一次按下只能选中）；状态点与 DSH 同一阶梯（空闲 / 进行中 / 等待审批 / 计划待审 / 等待回答 / 已完成 / 子智能体运行中），「已中断」「异常」两个自造档位不许回来；没进过视口的会话先画成 32px 的 `.rowph` 占位、被观察器看见才换成真行，而选中的那一行与没有 `IntersectionObserver` 的环境一律照常建行；列头那枚「全选」复选框常驻（不再等悬停才显形），三态（未选 / 全选 / 部分）与 `on`、`part` 两个类对得上，`title` 写着 Ctrl+A 且在两种状态下说反话，按一下填满可见集（会话、文件夹、工作区一起，特殊文件夹除外）、再按一下清空 |
| `test/official-delete.test.mjs` | 682 | 官方永久删除的回收站路径：删除前先把原 payload 暂存到 DSH 可见的位置并记 journal；DSH 明确确认后才删备份，抛错、部分删除、回执缺失与无法探测时保留备份供重试或对账；对账不重新调用删除；恢复整组拒绝仍有官方删除 journal 的绑定会话；根会话先删、子会话随回执级联；同一 API 的并发清空与清空回收站串行 |
| `test/official-delete-ui.test.mjs` | 75 | 官方删除的纯文案映射：未确认、失败、回执未记下、备份未删掉各给可执行的下一步，未知错误保留原文；批量失败数只计带会话 id 的条目；记录清理警告与「已由 DSH 确认删除」的措辞只在报告支持时出现 |
| `test/native-menu-and-direct-delete.test.mjs` | 523 | 原生会话菜单的官方删除行只在带插件标记的菜单里按设置隐藏：默认隐藏、保留宿主原有的禁用状态、重渲染和设置切换会同步，拆除观察器会还原；设置开关只写布尔值；删除确认的直接删除复选框默认不勾，取消返回未确认，普通确认没有复选框，勾选后正文换成红色不可恢复提醒；通知弹窗只有一个关闭按钮；插件两项通过原生接口排在归档与官方删除之间、随名单显示，沿用宿主的行样式与本地化词典，旧宿主回退到插件槽位；原生删除动作区分软删、直接删除与失败通知；直接删除选项只写「直接删除」，删除行图标采用官方 trash-outline regular 的五条非缩放描边、1px 方头与 currentColor；原生图标组件直接返回 SVG（不套额外 span 行盒），由宿主既有的 inline-flex 图标格居中 |
| `test/detached-launcher.test.mjs` | 625 | 真实启动控制器配一个 Node 替身：运行时还在解析时取消隐藏预热，之后不会启动子进程；隐藏预热尚未完成时立刻打开，只启动一个可见进程并把预热参数改为关闭；在隐藏窗口的控制信道握手之前打开，认证完成后补发一次聚焦、面板只收到一次打开通知；等待崩溃重试的隐藏预热仍算待释放，取消后不会再启动 |

## 2. 为什么是这些

**规则和 IO 分开测。** `src/domain/*` 全是纯函数，可以脱离内核和文件系统断言；
`src/host/*` 才碰磁盘，用临时目录。`test/tree.test.mjs` 的头注释说得很直接：
树投影是 P1 里唯一只编码规则、不碰 IO 的部分，所以它是唯一值得用断言钉死的部分。

**"三份规则"是被测试记住的教训。** `test/tree-mirror.test.mjs` 存在的原因是曾经有三份
"节点能去哪"的规则（`src/domain/tree.js`、`lib/client.js`、已删除的静态壳），它们会漂移。
现在客户端只允许持有遍历（子树、父链），任何决策表都必须来自 host 算好的字段。

**线上才炸的东西单独钉。** `test/client-launch.test.mjs` 的头注释写明：这里钉的两件事
都是"在现场炸的，不是在测试里炸的"。比如独立弹窗模式下双击窗口里的会话——`bridgeActions`
为 `null` 时请求会静默消失，因为面板根本没挂载。这类 bug 只有对着 stub 宿主跑一遍入口才会露出来。

**UI 也要真渲染。** `render-smoke.mjs` 对每个组件渲染一次，用假的 hooks 返回值。
`test/row-rename.test.mjs` 补的正是它漏掉的一类：渲染一次看不出"点第二行却打开了第一行的
编辑器"这种交互错误。

## 3. 测试怎么隔离真实数据

- 一律用临时目录，通过 `DSH_SE_DATA_DIR` 或直接把 `paths` 传进 `openDocuments()`；
- 组件的测试用 `mirrorOverride` / `pinnedOverride` 之类注入，不会真的去下 150 MB；
- `render-smoke.mjs` 自带假 document，不依赖 jsdom；
- `test/support/` 放不属于任何单个测试的脚手架：`client-bundle.mjs` 把分片拼成可加载的客户端模块（`loadClientBundle({ expose })` 只交出要断言的符号），`dialog-primitives.mjs` 给出 DSH 弹窗原语的最小替身（`React` 由调用方传进来，不 import 真包），渲染冒烟与组件测试共用同一份。

## 4. 提交前

```bash
npm test && npm run test:render
```

两条都过才算过。`render-smoke` 不在 `npm test` 里，因为它比断言慢得多，而它检查的是
"渲染不抛异常"这一件事。
