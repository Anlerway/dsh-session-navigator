[![GitHub 仓库](https://img.shields.io/badge/GitHub-Anlerway%2Fdsh--session--navigator-181717?logo=github)](https://github.com/Anlerway/dsh-session-navigator) [![npm 包](https://img.shields.io/npm/v/dsh-session-navigator?label=npm&color=cb3837&logo=npm)](https://www.npmjs.com/package/dsh-session-navigator) [![npm 月下载量](https://img.shields.io/npm/dm/dsh-session-navigator?label=downloads&color=4b6fff)](https://www.npmjs.com/package/dsh-session-navigator) [![GitHub Release](https://img.shields.io/github/v/release/Anlerway/dsh-session-navigator?display_name=tag&label=release&color=2ea44f)](https://github.com/Anlerway/dsh-session-navigator/releases/latest)

## 界面预览

### 浮窗

![会话资源管理器浮窗：虚拟文件夹、会话列表、详情栏与工具栏](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/float.png)

### 主界面

![会话资源管理器主界面：标签页、搜索、工具栏、目录树、会话列表与详情栏](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/window.png)

### 树状侧边栏与会话标签页

![会话资源管理器：左侧为树状会话侧边栏，顶部为会话标签页](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/tabs-sidebar.png)

### 筛选

![按范围、收藏、归档、待办和多个标签筛选会话](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/filter.png)

## 功能介绍

|功能|说明|
|-|-|
|会话分组|工作区里新建文件夹，拖到文件夹内|
|工作区分段|「所有会话」按工作区切成一段一段，点标题收起整段，折叠状态跟着布局记忆一起保存|
|框选|像 Windows 那样使用鼠标框选，单击空白处取消选中|
|改名|点击编辑按钮或在右侧详情页编辑|
|加标签 / 写备注|右侧详情栏；标签可以预制，也支持让 AI 一键生成|
|搜索查找|搜索标题、备注、标签、会话内容；树状侧边栏的搜索还支持文件夹、工作区与快捷方式|
|侧边栏|可把 DSH 左侧工作区列表整体换成插件的会话树，随时切回原生；文件夹与工作区行显示其下最新会话的时间|
|会话标签页|会话上方一行标签，可按最近会话或本窗口打开过的会话切换，并显示运行中 / 等待批准 / 已完成状态（默认关闭）|
|面板缩放|浮窗拖边框或四角改变大小、拖标题栏移动；标题栏按钮最大化，双击还原默认大小|
|详情栏|列与卡片两种形态；卡片可拖动、可缩放，位置与大小记入布局|
|自定义快捷键|设置页「快捷键」可以进行自定义|
|功能入口|可根据需求自定义 DSH 功能入口|
|使用引导|首次打开时按步骤选择打开方式、入口位置和侧边栏样式，并可选择是否启用壁纸与会话标签页|
|壁纸更换|跟随本机 Wallpaper Engine 当前壁纸或从壁纸库固定一张；也支持上传自定义图片 / 视频，模糊度、磨砂度、暗度、帧率可调|
|收藏 / 待办|选中后收藏 / 加入待办|
|快捷方式|右键「在本目录生成快捷方式」，快捷方式可任意存放|
|置顶|文件夹和工作区可以置顶到最前面，与 DSH 自己置顶的会话同步|
|快速访问|在左侧添加快速访问，一键直达常用文件夹|
|归档|默认在列表底部；设置里可以关掉显示|
|删除|整个会话目录移进回收站，可还原、可清空|
|换工作区|跨工作区剪切 / 粘贴，会话原样转移|
|会话导出|详情栏和右键菜单，导出为 Markdown 或 JSONL，包含用户与助手对话、工具调用与输出，压缩过的历史按原文保留|
|AI 总结|让模型给会话写**标题、描述、标签**：详情栏「AI 字段」段一键生成|

## 安装

在 DSH 的插件页点击「添加插件」，输入 `dsh-session-navigator` 并安装，然后重启 DSH。

![在 DSH 的「添加插件」对话框中输入 dsh-session-navigator](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/install.png)

也可以在终端安装：

```powershell
dsh plugin --profile desktop add dsh-session-navigator
```

使用 Web profile 时，将 `desktop` 换成 `web`。

## 独立窗口壁纸美化

![会话资源管理器设置页的 Wallpaper Engine 壁纸区域：壁纸库缩略图，以及图片模糊度、面板磨砂度、壁纸暗度和帧率限制滑杆](../assets/screenshots/wallpaper.png)

在「设置 → 会话资源管理器 → 独立窗口」中，先点「下载」准备好 WebWallGL 运行时，再开启 Wallpaper Engine 壁纸：

* **跟随桌面**：点「跟随软件当前壁纸」，让独立窗口同步 Wallpaper Engine 当前显示的壁纸；界面会提示「正在跟随 Wallpaper Engine 当前显示的壁纸」。
* **固定一张**：从同步自本机 Wallpaper Engine 壁纸库的缩略图中点选一张，界面会提示「已固定为选定壁纸」。缩略图角标标明「场景」「网页」或「视频」；点「刷新」可重新读取本地壁纸库。
* **自定义上传**：在「自定义壁纸」中上传一张图片或一段视频，文件保存在数据目录；可随时「更换文件」或「移除」。上传完成后，独立窗口会在几秒内换上。
* **画面调节**：用滑杆调整「图片模糊度」「面板磨砂度」「壁纸暗度」和「帧率限制」，在壁纸效果与文字可读性之间取一个合适的值。
* **启动与省电**：「启动增强」预加载壁纸渲染器，并在关闭窗口后保留预热进程；「电池模式下暂停播放」在使用电池时暂停动态壁纸，接通电源后自动继续。

壁纸显示在独立窗口中，默认关闭；更多默认值见下方设置表。

## 设置

![会话资源管理器设置页：打开方式、入口、悬浮球样式、界面语言与显示选项](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/settings.png)

|设置项|默认值|说明|
|-|-|-|
|打开方式|浮窗|浮窗 / 独立弹窗 / 右侧栏；独立弹窗需要 Electron 组件，仅支持 Windows|
|入口位置|左下角|左下角 / 悬浮球 / 全部 / 全部关闭（全部关闭后靠「打开面板」快捷键进入）；悬浮球支持物理交互|
|悬浮球样式|默认|默认 / DeepSeek / ChatGPT / Claude / Grok|
|侧边栏样式|原生|原生 / 树状；树状用本插件的文件夹树替换 DSH 左侧工作区列表，可随时用「工作区」标题行右侧的按钮切回原生；设置里的「树状侧边栏入口」关掉后不再显示切换按钮|
|会话标签页|关|「标签页显示模式」可选最近会话时间模式（按时间排列最近聊过的会话）或打开会话新增模式（像浏览器标签页一样追加本窗口打开过的会话）；慢闪 = 运行中，橙色快闪 = 等待批准，绿色 = 已完成|
|界面语言|跟随 DSH|可单独指定插件界面语言：简体中文、English、日本語、한국어、Deutsch、Français、Español、Русский、Português、繁體中文|
|GPU 加速|开|独立窗口的渲染方式；不支持时自动改用软件渲染，下次打开窗口时生效|
|窗口缩放|固定大小|固定大小 / 百分比缩放；浮窗大小是否跟随 DSH 窗口变化|
|壁纸|关|默认关闭，开启后可跟随本机 Wallpaper Engine 的当前壁纸，或自由选择；也可上传自己的图片 / 视频托管；模糊度、磨砂度、暗度可调|
|启动增强|开|独立窗口的壁纸预加载与关闭后的预热进程保留，增强壁纸加载速度|
|帧率限制|20|动态壁纸（视频 / WebWallGL 场景）的帧率上限，范围 5–60 FPS|
|电池模式下暂停播放|开|使用电池时不播放动态壁纸，节省电量|
|会话标题栏按钮样式|自动|固定只显示图标，或整排关闭；每个按钮支持自定义保留|
|自动折叠|关|进入一个文件夹后，收起它的同级目录|
|显示已归档|开|关掉后归档会话不再列在底部|
|过滤空会话|开|没开始过任何一轮的会话不列出来|
|折叠子智能体|开|可点箭头展开|
|日期格式|详细日期|或距今时间|
|大小单位|自动转换|在 B / KB / MB / GB 切换；也能固定 KB|
|快捷键|见默认表|支持快捷键自定义|
|空闲时自动建立索引|开|启动完在后台自动重建索引，某个会话内容变了，下一轮自动重建该会话索引|
|重建 / 删除索引|—|从头重建或删掉缓存文件|
|AI 字段的模型|宿主默认|从 DSH 的模型目录里选模型和强度|
|一键补齐缺的字段|—|把缺**描述或标签**的会话排进队列，进度显示在设置页与面板底部，随时可以停|
|数据目录|`~/.dsh-session-navigator`|可在设置里更改位置或还原至默认位置；「占用空间」按运行时、缓存、必要文件、回收站、壁纸、其他六类显示彩色分段条与图例|
|清理缓存|—|清理插件自己的缓存和临时文件|
|检查更新|—|在插件后台查询 npm 官方源的最新已发布版本|
|清除数据|—|删掉虚拟树、标签、备注、设置和回收站；会话文件与 Electron 组件保留|

## 贡献者

[![Contributors](https://contrib.rocks/image?repo=Anlerway/dsh-session-navigator)](https://github.com/Anlerway/dsh-session-navigator/graphs/contributors)

## Star 趋势

[![Star 趋势图](https://api.star-history.com/svg?repos=Anlerway/dsh-session-navigator&type=Date)](https://star-history.com/#Anlerway/dsh-session-navigator&Date)
