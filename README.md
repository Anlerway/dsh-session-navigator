<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/docs/assets/readme/header.png" alt="会话资源管理器 · dsh-session-navigator" width="720">
</p>

<p align="center">
  <strong>中文</strong> | <a href="README.en.md">English</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-session-navigator"><img alt="npm" src="https://img.shields.io/npm/v/dsh-session-navigator?style=flat-square&color=6c5ce7"></a>
  <a href="https://www.npmjs.com/package/dsh-session-navigator"><img alt="npm downloads" src="https://img.shields.io/npm/dm/dsh-session-navigator?style=flat-square&color=4b6fff"></a>
  <a href="https://github.com/Anlerway/dsh-session-navigator/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Anlerway/dsh-session-navigator?style=flat-square&color=eab308"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/npm/l/dsh-session-navigator?style=flat-square&color=22c55e"></a>
  <a href="https://dsh-plugin.org/plugins/anlerway/dsh-session-navigator"><img alt="listed on dsh-plugin.org" src="https://dsh-plugin.org/badges/listed.svg"></a>
  <a href="https://awesome-dsh-plugin.com"><img alt="Awesome DSH Plugin" src="https://awesome-dsh-plugin.com/badge.svg"></a>
</p>

# 会话资源管理器

### 支持简体中文、English、日本語、한국어、Deutsch、Français、Español、Русский、Português、繁體中文

像 Windows 资源管理器那样管理 DSH 的会话，让会话管理像文件管理那样简单。

在 `~/.dsh-session-navigator/` 记一份索引——记录文件夹、名称、标签、备注。

**适用**：多会话用户：得心应手的对您的会话和工作区分类，移动，删除，备注，重命名，也可以待办，收藏，置顶您的会话，让会话管理像文件管理那样简单。

* 目录树按工作区自动生成，自己可以新建文件夹无限嵌套，会话工作区支持拖进拖出
* 所有会话 按工作区，文件夹可任意组合分类
* 标题、标签、备注随心所欲的自定义
* 搜索支持标题、备注、标签，并可勾选「会话内容」检索对话正文
* 收藏、待办、置顶、归档；配备回收站，删除后有后悔药
* 跨工作区剪切粘贴；会话可自由导出 Markdown 或 JSONL
* 支持AI一键总结功能，帮你一键重命名，标记标签，记录备注
* 三种自由打开方式：浮窗、独立弹窗，右侧侧边栏
* 会话标签页：像浏览器标签页那样在不同会话间切换，并可监测运行中 / 等待批准 / 已完成状态
* 第三方侧边栏：可整体换成插件自己的会话树；搜索支持文件夹、工作区和快捷方式，且可以在原生和第三方随时切换
* 独立窗口支持壁纸更换：跟随本机 Wallpaper Engine 当前壁纸或固定壁纸库中的一张，也可上传自己的图片



## 界面介绍

在 DSH 主界面里打开「会话标签页」和第三方侧边栏：

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/tabs-sidebar.png" width="900" alt="会话标签页与第三方侧边栏">
</p>

<p align="center"><em>会话标签页与第三方侧边栏</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/float.png" width="880" alt="浮窗模式">
</p>

<p align="center"><em>浮窗模式</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/filter.png" width="600" alt="筛选">
</p>

<p align="center"><em>筛选</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/settings.png" width="560" alt="设置界面">
</p>

<p align="center"><em>设置界面</em></p>

浮窗模式太小，不方便，不过瘾？别急，我们还有独立弹窗——真正像资源管理器那样

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/window.png" width="900" alt="独立窗口全屏">
</p>

<p align="center"><em>独立窗口全屏</em></p>

当然，也可以进行分屏/多屏协作

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/split.png" width="900" alt="依靠windows分屏能力，两边各自独立">
</p>

<p align="center"><em>分屏模式</em></p>

## 安装

### 快速开始（推荐）

DSH 的插件页 → 「添加插件」→ 输入包名 `dsh-session-navigator` → 安装 → 重启 DSH。

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/install.png" width="560" alt="DSH 的「添加插件」对话框，输入 dsh-session-navigator 后点安装">
</p>

### 命令行安装

Web:

```powershell
dsh plugin --profile web add dsh-session-navigator
```

Desktop:

```powershell
dsh plugin --profile desktop add dsh-session-navigator
```

### 从 Github 源码安装

Web

```powershell
dsh plugin --profile web add github:Anlerway/dsh-session-navigator
```

Desktop

```powershell
dsh plugin --profile desktop add github:Anlerway/dsh-session-navigator
```

### 从本地安装

下载资源：[最新版本安装包](https://github.com/Anlerway/dsh-session-navigator/releases/latest)

```powershell
dsh plugin --profile web add '<实际路径>'
```

### 更新

Web

```powershell
dsh plugin --profile web add dsh-session-navigator@latest
```

Desktop

```powershell
dsh plugin --profile desktop add dsh-session-navigator@latest
```

### 卸载

Web

```powershell
dsh plugin --profile web remove dsh-session-navigator
```

Desktop

```powershell
dsh plugin --profile desktop remove dsh-session-navigator
```

插件自己的数据不会跟着删，如果要清理干净，需要删掉 `~/.dsh-session-navigator/`

需要 Node.js `^22.15.0 || >=24.0.0`。

## 功能

|功能|操作|
|-|-|
|会话分组|工作区里新建文件夹，拖到文件夹内|
|工作区分段|「所有会话」按工作区切成一段一段，点标题收起整段，折叠状态跟着布局记忆一起保存|
|框选|像Windows那样使用鼠标框选，单击空白处取消选中|
|改名|点击编辑按钮或在右侧详情页编辑|
|加标签 / 写备注|右侧详情栏；标签可以预制，也支持让AI一键生成|
|搜索查找|搜索标题、备注、标签、会话内容；树状侧边栏的搜索还支持文件夹、工作区与快捷方式|
|侧边栏|可把 DSH 左侧工作区列表整体换成插件的会话树，随时切回原生；文件夹与工作区行显示其下最新会话的时间|
|会话标签页|会话上方一行标签，可按最近会话或本窗口打开过的会话切换，并显示运行中 / 等待批准 / 已完成状态（默认关闭）|
|面板缩放|浮窗拖边框或四角改变大小、拖标题栏移动；标题栏按钮最大化，双击还原默认大小|
|详情栏|列与卡片两种形态；卡片可拖动、可缩放，位置与大小记入布局|
|自定义快捷键|设置页「快捷键」可以进行自定义|
|功能入口|可根据需求自定义DSH功能入口|
|使用引导|首次打开时按步骤选择打开方式、入口位置和侧边栏样式，并可选择是否启用壁纸与会话标签页|
|收藏 / 待办|选中后收藏 / 加入待办；|
|快捷方式|右键「在本目录生成快捷方式」，快捷方式可任意存放；|
|置顶|文件夹和工作区可以置顶到最前面，与DSH 自己置顶的会话同步；|
|快速访问|在左侧添加快速访问，一键直达常用文件夹|
|归档|默认在列表底部；设置里可以关掉显示|
|删除|整个会话目录移进回收站，可还原、可清空|
|换工作区|跨工作区剪切 / 粘贴，会话原样转移|
|会话导出|详情栏和右键菜单，导出为 Markdown 或 JSONL，包含用户与助手对话、工具调用与输出，压缩过的历史按原文保留|
|AI 总结|让模型给会话写**标题、描述、标签**：详情栏「AI 字段」段一键生成|

### 壁纸更换

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/wallpaper.png" width="560" alt="壁纸更换：Wallpaper Engine 壁纸库、跟随或固定壁纸、自定义上传与画面调节">
</p>

<p align="center"><em>壁纸更换：从本机 Wallpaper Engine 壁纸库固定壁纸，或切换为跟随当前壁纸</em></p>

在「设置 → 会话资源管理器 → 独立窗口」中，先点「下载」准备好 WebWallGL 运行时，再开启 Wallpaper Engine 壁纸。点「跟随软件当前壁纸」会同步 Wallpaper Engine 当前显示的壁纸；也可以从同步自本地壁纸库的缩略图中点选一张，将它固定为选定壁纸，点「刷新」可重新读取壁纸库。缩略图角标会区分「场景」「网页」「视频」，下方还可上传自己的图片或视频作为自定义壁纸。图片模糊度、面板磨砂度、壁纸暗度和帧率限制都能用滑杆调节，壁纸更改后独立窗口会在几秒内换上。



## 配置

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/settings.png" width="560" alt="设置界面">
</p>

|设置项|默认值|说明|
|-|-|-|
|打开方式|浮窗|浮窗 / 独立弹窗 / 右侧栏；独立弹窗需要 Electron 组件，仅支持 Windows；|
|入口位置|左下角|左下角 / 悬浮球 / 全部 / 全部关闭（全部关闭后靠「打开面板」快捷键进入）；悬浮球支持物理交互|
|悬浮球样式|默认|默认 / DeepSeek / ChatGPT / Claude / Grok|
|侧边栏样式|原生|原生 / 树状；树状用本插件的文件夹树替换 DSH 左侧工作区列表，可随时用「工作区」标题行右侧的按钮切回原生；设置里的「树状侧边栏入口」关掉后不再显示切换按钮|
|会话标签页|关|「标签页显示模式」可选最近会话时间模式（按时间排列最近聊过的会话）或打开会话新增模式（像浏览器标签页一样追加本窗口打开过的会话）；慢闪 = 运行中，橙色快闪 = 等待批准，绿色 = 已完成|
|界面语言|跟随 DSH|可单独指定插件界面语言：简体中文、English、日本語、한국어、Deutsch、Français、Español、Русский、Português、繁體中文|
|GPU 加速|开|独立窗口的渲染方式；不支持时自动改用软件渲染，下次打开窗口时生效|
|窗口缩放|固定大小|固定大小 / 百分比缩放；浮窗大小是否跟随 DSH 窗口变化|
|壁纸|关|默认关闭，开启后可跟随本机 Wallpaper Engine 的当前壁纸，或自由选择；也可上传自己的图片 / 视频托管；模糊度、磨砂度、暗度可调。|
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

## 文档

* [架构](docs/architecture.md) · [HTTP 接口](docs/api.md) · [数据目录](docs/data-directory.md)
* [树的规则](docs/tree-and-placement.md) · [独立窗口组件](docs/component.md) · [主题与桥接](docs/bridge-and-theme.md)
* [测试](docs/testing.md) · [文档索引](docs/README.md)

## 开发与测试

```powershell
node --test "test/*.test.mjs"   # 全部用例，条数以输出为准
node test/render-smoke.mjs      # 渲染冒烟
```

## issue

如果您需要macOS和Linux下的适配，或遇到一些使用bug，或你需要新增的功能，请在issue提出

## 许可证

MIT，见 [LICENSE](LICENSE)。
