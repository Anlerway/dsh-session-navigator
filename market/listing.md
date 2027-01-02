# 会话资源管理器 · 资源介绍

> 像 Windows 资源管理器那样管理 DSH 的会话，让会话管理像文件管理那样简单。
> 不改变会话文件的物理位置，只在 `~/.dsh-session-navigator/` 记一份索引——记录文件夹、名称、标签、备注。

| 项目 | 内容 |
| --- | --- |
| 包名 | `dsh-session-navigator`（npm） |
| 版本 | 1.5.0 |
| 仓库 | https://github.com/Anlerway/dsh-session-navigator |
| 发行包 | [Releases 最新版](https://github.com/Anlerway/dsh-session-navigator/releases/latest) |
| 许可 | MIT |
| 运行要求 | Node `^22.15.0 \|\| >=24.0.0`；DSH `>=0.4.0-rc.1` |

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

## 本版更新（1.5.0）

- 搜索功能大升级，结果展示更清晰，侧边栏搜索会话内容支持跳转到指定位置；现已支持文件夹、工作区、会话内容、会话标题、备注、标签、工作区路径混合搜索；会话内容现已接入官方索引（需要 DSH 0.4.0-rc.1 及以上）
- 删除新增「直接删除」，可跳过回收站；永久删除调用 DSH 官方接口完成（需 0.4.1-alpha.2 及以上，这里提前适配了，0.4.0 版本兼容）
- 部分界面 UI 调整，对齐官方样式
- 一些接口改为官方调用，移除了对老版本的兼容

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
so uninstalling means deleting one folder. Version 1.5.0 is a major search and deletion upgrade.
Search now blends folders, workspaces, session titles, tags, notes, and session content in a
consistent priority order across the sidebar and floating panel. Sidebar content hits jump to the
exact message, and content search now uses DSH's official index (requires DSH 0.4.0-rc.1 or newer).
Deletion adds a “Delete directly” option that skips the trash and uses DSH's official
permanent-delete API on DSH 0.4.1-alpha.2 or newer. The plugin's session-menu actions now use the
host's native menu rows; a new setting hides DSH's own Delete item (requires DSH 0.4.1-alpha.2 or
newer). Several interfaces now use official APIs, dropping compatibility with older DSH versions.
UI details in several places now match DSH's official style.
Zero runtime dependencies, MIT.

```bash
dsh plugin --profile web add dsh-session-navigator
```
