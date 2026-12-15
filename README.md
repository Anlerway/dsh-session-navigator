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

- 目录树按工作区自动生成，自己可以新建文件夹无限嵌套，会话工作区支持拖进拖出
- 所有会话 按工作区，文件夹可任意组合分类
- 标题、标签、备注随心所欲的自定义
- 搜索支持标题、备注、标签，并可勾选「会话内容」检索对话正文
- 收藏、待办、置顶、归档；配备回收站，删除后有后悔药
- 跨工作区剪切粘贴；会话可自由导出 Markdown 或 JSONL
- 支持AI一键总结功能，帮你一键重命名，标记标签，记录备注
- 悬浮球入口：支持物理效果交互；五种样式在设置 › 入口设置里切换
- 独立窗口默认用 GPU 加速渲染；背景可直接跟随本机 Wallpaper Engine 软件的当前壁纸，也能在设置里的壁纸选择栏固定库中任意一张，或上传自己的图片 / 视频。默认开启「启动增强」：壁纸开关、启动增强都打开，且确实有已应用的壁纸时，插件启动就在后台预热独立窗口；关闭窗口后也保留已预热的渲染进程并暂停动态壁纸渲染，再次打开直接恢复。关闭壁纸或启动增强、已应用的壁纸不再可用、卸载插件或退出 DSH 时释放预热进程，资源不写入磁盘


## 界面介绍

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

| 目录 | 操作 |
| --- | --- |
| 会话分组 | 工作区里新建文件夹，拖到文件夹内 |
| 框选 | 像Windows那样使用鼠标框选，单击空白处取消选中 |
| 改名 | 点击编辑按钮或在右侧详情页编辑 |
| 加标签 / 写备注 | 右侧详情栏；标签可以预制，也支持让AI一键生成 |
| 搜索查找 | 搜索框搜标题、备注、标签、会话内容 |
| 自定义快捷键 | 设置页「快捷键」可以进行自定义 |
| 功能入口 | 可根据需求自定义DSH功能入口 |
| 收藏 / 待办 | 选中后收藏 / 加入待办；|
| 快捷方式 | 右键「在本目录生成快捷方式」，快捷方式可任意存放； |
| 置顶 | 文件夹和工作区可以置顶到最前面，与DSH 自己置顶的会话同步； |
| 快速访问 | 在左侧添加快速访问，一键直达常用文件夹  |
| 归档 | 默认在列表底部；设置里可以关掉显示 |
| 删除 | 整个会话目录移进回收站，可还原、可清空 |
| 换工作区 | 跨工作区剪切 / 粘贴，会话原样转移|
| 会话导出 | 详情栏和右键菜单，导出为 Markdown 或 JSONL |
| AI 总结 | 让模型给会话写**标题、描述、标签**：详情栏「AI 字段」段一键生成|

## 配置

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/settings.png" width="560" alt="设置界面">
</p>

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 打开方式 | 浮窗 | 浮窗 / 独立弹窗。独立弹窗需要Electron 组件，仅支持 Windows |
| 入口位置 | 左下角 | 左下角 / 悬浮球 / 全部 / 全部关闭（全部关闭后靠「打开面板」快捷键或 DSH 设置页进来）；悬浮球支持物理交互 |
| 悬浮球样式 | 默认 | 默认 / DeepSeek / ChatGPT / Claude / Grok |
| GPU 加速 | 开 | 独立窗口的渲染方式；不支持时自动改用软件渲染，下次打开窗口时生效 |
| 壁纸 | 开 | 跟随本机 Wallpaper Engine 软件当前的桌面壁纸，或在设置里的壁纸选择栏固定软件库中的某一张（选择栏四列三行、每页 12 张，用上下按钮或滚轮整页翻动，每张海报都标注网页 / 视频 / 场景）；也可上传自己的图片 / 视频托管在本插件；模糊度、磨砂度、暗度可调（默认依次为 0 / 40 / 0，每根滑杆旁都有回退按钮）。壁纸开关默认开，但引擎壁纸的「跟随本机 Wallpaper Engine」总开关默认关；WebWallGL 运行时是可选手动组件，默认不安装、不自动下载，设置页的运行时行初始只有「下载」按钮，只有手动点击并通过下载校验后，总开关才可启用，安装后运行时行还提供「卸载」。总开关启用且库可用时才显示选择栏；已安装运行时后，网页与场景工程统一实时渲染，视频工程仍直接播放原视频；关闭引擎源、库为空或运行时缺失时窗口保持素面或退回静态预览，上传的自定义壁纸不受引擎源开关影响 |
| 启动增强 | 开 | 同时包含独立窗口的壁纸预加载与关闭后的预热进程保留。实际生效要求存在已应用的壁纸（自定义模式有可用的上传文件，或引擎模式启用了引擎壁纸且当前条目有效），并且壁纸开关与启动增强都打开；任一条件不满足时不预热，已保留的后台预热进程随即退出。重新满足条件（包括重启 DSH 后）会再次自动预热，关闭可见窗口本身不会终止它 |
| 会话标题栏按钮样式 | 自动 | 也能固定只显示图标，或整排关闭；每个按钮还能单独关掉 |
| 自动折叠 | 关 | 进入一个文件夹后，收起它的同级目录 |
| 显示已归档 | 开 | 关掉后归档会话不再列在底部 |
| 过滤空会话 | 开 | 没开始过任何一轮的会话不列出来 |
| 折叠子智能体 | 开 | 可点箭头展开 |
| 日期格式 | 详细日期 | 或距今时间 |
| 大小单位 | 自动转换 | 在 B / KB / MB / GB 切换；也能固定 KB |
| 快捷键 | 见默认表 | 面板的每一条命令都能改；只存改过的那几条，没改的跟着版本走 |
| 空闲时自动建立索引 | 开 | 启动完在后台一点点把索引建起来，某个会话内容变了，下一轮自动重建该会话索引 |
| 重建 / 删除索引 | — | 从头重建或删掉缓存文件 |
| AI 字段的模型 | 宿主默认 | 从 DSH 的模型目录里选模型和强度 |
| 一键补齐缺的字段 | — | 把缺**描述或标签**的会话排进队列，进度显示在设置页与面板底部，随时可以停 |
| 数据目录 | `~/.dsh-session-navigator`（`userdata/` 放数据，`cache/` 放缓存） | 迁移用，可在设置里改，也能还原至默认位置 |
| 清除数据 | — | 删掉虚拟树、标签、备注、设置和回收站；会话文件与 Electron 组件不动 |

## 文档

- [架构](docs/architecture.md) · [HTTP 接口](docs/api.md) · [数据目录](docs/data-directory.md)
- [树的规则](docs/tree-and-placement.md) · [独立窗口组件](docs/component.md) · [主题与桥接](docs/bridge-and-theme.md)
- [测试](docs/testing.md) · [文档索引](docs/README.md)

## 开发与测试

```powershell
node --test "test/*.test.mjs"   # 全部用例，条数以输出为准
node test/render-smoke.mjs      # 渲染冒烟
```
## issue

如果您需要macOS和Linux下的适配，或遇到一些使用bug，或你需要新增的功能，请在issue提出

## 许可证

MIT，见 [LICENSE](LICENSE)。
