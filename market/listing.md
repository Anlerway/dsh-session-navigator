# 会话资源管理器 · 资源介绍

> 像 Windows 资源管理器那样管理 DSH 的会话，让会话管理像文件管理那样简单。
> 不改变会话文件的物理位置，只在 `~/.dsh-session-navigator/` 记一份索引——记录文件夹、名称、标签、备注。

| 项目 | 内容 |
| --- | --- |
| 包名 | `dsh-session-navigator`（npm） |
| 版本 | 1.4.0 |
| 仓库 | https://github.com/Anlerway/dsh-session-navigator |
| 发行包 | [Releases 最新版](https://github.com/Anlerway/dsh-session-navigator/releases/latest) |
| 许可 | MIT |
| 运行要求 | Node `^22.15.0 \|\| >=24.0.0`；DSH 版本不限 |

## 能做什么

- 目录树按工作区自动生成，自己可以新建文件夹无限嵌套，会话工作区支持拖进拖出
- 标题、标签、备注随心所欲的自定义
- 搜索支持标题、备注、标签，并可检索会话正文（用户说的与助手回复的）
- 所有会话 按工作区切成一段一段，标题就是工作区名字；点标题收起整段，折叠状态跟着布局记忆一起保存
- 收藏、待办、置顶、归档；配备回收站，删除后有后悔药
- 跨工作区剪切粘贴；会话可导出 Markdown 或 JSONL：用户的话、助手的回复、每次工具调用与输出，压缩过的历史按原文保留
- 侧栏按钮之外还有一个悬浮球入口，拖得动、抛得出，落下会弹跳；五种样式可选
- 三种打开方式：浮窗、独立窗口、停靠在 DSH 右侧栏的标签页，右侧栏不可用时自动回落
- 详情栏有列与卡片两种形态，卡片可拖动可缩放，位置大小写进布局
- DSH 侧边栏可整个换成会话树，分组与归档筛选沿用宿主自己的菜单，拖放规则与面板一致
- 独立窗口默认 GPU 加速；背景可直接跟随本机 Wallpaper Engine 软件当前的桌面壁纸，或在设置里的壁纸选择栏从软件库中固定任意一张（选择栏四列排布，用上下按钮或滚轮整页翻动，并标注网页 / 视频 / 场景类型），也可上传自己的图片或视频由本插件托管；网页与场景壁纸默认显示预览图，WebWallGL 运行时默认不安装、不自动下载，只有手动点击设置里的「下载」并校验安装后，引擎壁纸的总开关才可启用（此前保持关闭并置灰），启用后网页与场景统一动态渲染，视频工程始终播放原视频，运行时也可手动卸载

## 界面

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/tabs-sidebar.png" width="900" alt="会话标签页与第三方侧边栏">
</p>
<p align="center"><em>会话标签页与第三方侧边栏：在会话上方切换标签，左侧边栏换成会话树</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/float.png" width="880" alt="浮窗模式">
</p>
<p align="center"><em>浮窗模式：面板浮在聊天之上，随时打开，随时收起</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/window.png" width="900" alt="独立窗口全屏">
</p>
<p align="center"><em>独立窗口：真正像资源管理器，树、列表、详情一起铺开</em></p>

## 本版更新（1.4.0）

- 新增「会话标签页」（默认关闭）：会话上方出现一条标签栏，按最近会话或本窗口打开过的会话展示，并显示运行中、等待批准、已完成状态；首次使用引导也新增「会话标签页」步骤
- 浮窗面板可拖动边框与四角缩放、拖动标题栏移动，支持标题栏按钮最大化与双击还原；旧的固定尺寸预设改为自由矩形
- 侧边栏搜索支持文件夹、工作区与快捷方式，会话命中时保留上级目录；文件夹和工作区行显示其下最新会话的时间
- 壁纸新增 Wallpaper Engine 本地壁纸源（视频、场景、网页），不再依赖额外插件；壁纸开关默认关闭，首次使用引导会询问是否启用；独立窗口支持启动增强、FPS 上限、电池模式自动暂停与可选 WebWallGL 运行时
- 「占用空间」新增按类型着色的分段条和图例；独立窗口开着时也能结束 Electron 进程清理缓存，数据目录迁移与回滚更稳
- 修复打开浮窗时的位置大小校正闪动、迁移因 Chromium 占用 Cookies 等文件报 EBUSY，以及迁移失败残留半份副本

## 安装

**1）DSH 插件页**：插件页 → 「添加插件」→ 输入包名 `dsh-session-navigator` → 安装 → 重启 DSH。

**2）命令行**

```powershell
dsh plugin --profile web add dsh-session-navigator      # Web 版
dsh plugin --profile desktop add dsh-session-navigator  # 桌面版
```

**3）本地装**：从 [Releases 最新版](https://github.com/Anlerway/dsh-session-navigator/releases/latest) 下载 `.tgz`，再 `dsh plugin --profile web add '<绝对路径>'`。

## 数据

- 全部状态在 `~/.dsh-session-navigator/`——`~/.dsh` 的兄弟目录，不是子目录，卸载插件就是删一个目录。
- 不联网，没有遥测。
- 零运行时依赖，没有构建步骤，`src/` 直接跟着仓库走。

## English summary

Session Navigator manages DSH sessions the way Windows Explorer manages files: a folder tree
per workspace, tags, notes, favourites and a recycle bin on top of the native session store.
The "All sessions" view is cut into one band per workspace, each caption foldable.
Session files never move — all state lives in `~/.dsh-session-navigator/`, a sibling of `~/.dsh`,
so uninstalling means deleting one folder. Version 1.4.0 puts a Sessions strip above the conversation,
off by default, showing recent sessions or the ones opened in this window with running, waiting and
finished indicators. The Overlay panel can be resized from any edge or corner, moved by its titlebar
and maximized with one click, and the old fixed-size presets are gone. Sidebar search now finds
folders, Workspaces and shortcuts, and folder and Workspace rows show the time of their newest
session. Wallpapers gain a built-in Wallpaper Engine source for video, scene and web wallpapers,
and the wallpaper switch now starts off until you enable it in the first-run tour. The detached
window also gets Startup enhancement, a frame-rate limit, pause-on-battery and an optional WebWallGL
runtime. Size on disk gains a color-coded category bar and legend, cache cleanup can stop Electron
while the detached window is open, and data migration and rollback are more reliable. Opening the
panel no longer flickers, and EBUSY migration rollbacks and half-copied rollback leftovers are fixed.
Zero runtime dependencies, no build step, MIT.

```bash
dsh plugin --profile web add dsh-session-navigator
```
