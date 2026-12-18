<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/docs/assets/readme/header.png" alt="Session Navigator · dsh-session-navigator" width="720">
</p>

<p align="center">
  <a href="README.md">中文</a> | <strong>English</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-session-navigator"><img alt="npm" src="https://img.shields.io/npm/v/dsh-session-navigator?style=flat-square&color=6c5ce7"></a>
  <a href="https://www.npmjs.com/package/dsh-session-navigator"><img alt="npm downloads" src="https://img.shields.io/npm/dm/dsh-session-navigator?style=flat-square&color=4b6fff"></a>
  <a href="https://github.com/Anlerway/dsh-session-navigator/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/Anlerway/dsh-session-navigator?style=flat-square&color=eab308"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/npm/l/dsh-session-navigator?style=flat-square&color=22c55e"></a>
  <a href="https://dsh-plugin.org/plugins/anlerway/dsh-session-navigator"><img alt="listed on dsh-plugin.org" src="https://dsh-plugin.org/badges/listed.svg"></a>
  <a href="https://awesome-dsh-plugin.com"><img alt="Awesome DSH Plugin" src="https://awesome-dsh-plugin.com/badge.svg"></a>
</p>

# Session Navigator

### Supports Simplified Chinese, English, 日本語, 한국어, Deutsch, Français, Español, Русский, Português and Traditional Chinese

Manage DSH sessions the way Windows Explorer manages files, so that managing a session is as simple as managing a file.

An index lives in `~/.dsh-session-navigator/` — folders, names, tags, notes.

**Who it is for**: people who keep a lot of sessions. Sort, move, delete, annotate and rename your sessions and workspaces as you please; put sessions on a to-do list, favorite them, pin them to the top — session management turns into file management.

* The folder tree grows out of your workspaces; make folders of your own, nest them as deep as you like, and drag workspaces and sessions in and out
* All sessions sit under their workspace, and folders group them any way you like
* Titles, tags and notes are yours to set
* Search covers titles, notes and tags; tick "conversation content" and it searches the dialogue itself
* Favorites, to-dos, pins and archive, with a recycle bin on top, so a delete can be taken back
* Cut and paste across workspaces; export a session as Markdown or JSONL
* AI summary in one click: a model renames a session, tags it and writes its note
* Three ways to open it: the floating panel, the detached window, or the right sidebar
* Sessions strip: switch between sessions like browser tabs, and see whether a session is running, waiting for approval or finished
* Third-party sidebar: replace DSH's workspace list with the plugin's own session tree; search covers folders, workspaces and shortcuts, and you can switch between the native list and the plugin's tree at any time
* The detached window supports changing the wallpaper: follow the current Wallpaper Engine wallpaper on this PC, pin one from your wallpaper library, or upload your own pictures



## What it looks like

Open the Sessions strip and the third-party sidebar in the DSH main window:

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/tabs-sidebar.png" width="900" alt="Sessions strip and third-party sidebar">
</p>

<p align="center"><em>Sessions strip and third-party sidebar</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/float.png" width="880" alt="Floating panel">
</p>

<p align="center"><em>Floating panel</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/filter.png" width="600" alt="Filter">
</p>

<p align="center"><em>Filter</em></p>

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/settings.png" width="560" alt="Settings">
</p>

<p align="center"><em>Settings</em></p>

Floating panel too small, too cramped, not enough? Don't worry — there is also the detached window, a real Explorer.

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/window.png" width="900" alt="Detached window, full screen">
</p>

<p align="center"><em>Detached window, full screen</em></p>

Of course, it also works split across one screen, or spread over several.

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/split.png" width="900" alt="Relying on Windows split screen, each side independent">
</p>

<p align="center"><em>Split view</em></p>

## Install

### Quick start (recommended)

DSH plugin page → "Add plugin" → enter the package name `dsh-session-navigator` → install → restart DSH.

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/install.png" width="560" alt="DSH Add plugin dialog with dsh-session-navigator entered, ready to install">
</p>

### From the command line

Web:

```powershell
dsh plugin --profile web add dsh-session-navigator
```

Desktop:

```powershell
dsh plugin --profile desktop add dsh-session-navigator
```

### From the GitHub source

Web

```powershell
dsh plugin --profile web add github:Anlerway/dsh-session-navigator
```

Desktop

```powershell
dsh plugin --profile desktop add github:Anlerway/dsh-session-navigator
```

### From a local file

Download the installer: [latest release](https://github.com/Anlerway/dsh-session-navigator/releases/latest)

```powershell
dsh plugin --profile web add '<path to the .tgz>'
```

### Update

Web

```powershell
dsh plugin --profile web add dsh-session-navigator@latest
```

Desktop

```powershell
dsh plugin --profile desktop add dsh-session-navigator@latest
```

### Uninstall

Web

```powershell
dsh plugin --profile web remove dsh-session-navigator
```

Desktop

```powershell
dsh plugin --profile desktop remove dsh-session-navigator
```

The plugin's own data stays behind; delete `~/.dsh-session-navigator/` to clean up completely.

Requires Node.js `^22.15.0 || >=24.0.0`.

## What you can do

|Task|How|
|-|-|
|Group sessions|Create a folder inside a workspace and drag sessions into it|
|Workspace sections|"All sessions" is split into one section per workspace; click a heading to collapse the whole section, and the collapsed state is saved with the layout|
|Box select|Drag a box with the mouse, Explorer style; a click on empty space clears the selection|
|Rename|The edit button, or the detail pane on the right|
|Tag / note|The detail pane; tags can be prepared in advance, and AI can generate them in one click|
|Search|Search titles, notes, tags and conversation content; the tree sidebar's search also covers folders, workspaces and shortcuts|
|Sidebar|Swap DSH's left workspace list for the plugin's session tree as a whole, and switch back to native at any time; folder and workspace rows show the time of their newest session|
|Sessions strip|A row of tabs above the conversation; switch between recent sessions or sessions opened in this window, and it shows running / waiting for approval / finished status (off by default)|
|Panel resizing|Drag the floating panel's edges or corners to resize it, and its title bar to move it; the title-bar button maximizes it, and double-click restores the default size|
|Detail pane|Two forms, columns and cards; cards can be dragged and resized, and their position and size are saved with the layout|
|Custom shortcuts|Customize them under "Shortcuts" in settings|
|Feature entries|Customize the DSH feature entries as needed|
|Onboarding|On first open, choose the open mode, entry position and sidebar style step by step, and optionally turn on the wallpaper and Sessions strip|
|Favorite / to-do|Select rows, then favorite them or add them to the to-do list|
|Shortcut|Right-click "Create a shortcut in this directory"; a shortcut can live anywhere|
|Pin|Folders and workspaces pin to the front, in step with the sessions DSH itself pins|
|Quick access|Add entries on the left to reach your usual folders in one click|
|Archive|At the bottom of the list by default; you can turn it off in settings|
|Delete|The whole session directory moves to the recycle bin; it can be restored or emptied|
|Change workspace|Cut / paste across workspaces; the session moves as it is|
|Export|Detail pane and row menu; export as Markdown or JSONL, including user and assistant dialogue, tool calls and outputs, with compacted history kept verbatim|
|AI summary|A model writes a **title, description and tags** for a session: one click in the "AI fields" section of the detail pane|

### Changing the wallpaper

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/wallpaper.png" width="560" alt="Change the wallpaper: Wallpaper Engine wallpaper library, follow or pin a wallpaper, custom upload and picture controls">
</p>

<p align="center"><em>Change the wallpaper: pin a wallpaper from your local Wallpaper Engine library, or switch to following the current wallpaper</em></p>

In "Settings → Session Navigator → Detached window", click "Download" first to get the WebWallGL runtime ready, then turn on Wallpaper Engine wallpapers. Click "Follow current" to sync the wallpaper currently shown by Wallpaper Engine; you can also click a thumbnail from the library synced from your local Wallpaper Engine to pin that wallpaper, and click "Refresh" to reload the library. Thumbnail badges distinguish "Scene", "Web" and "Video" wallpapers, and below you can upload your own image or video as a custom wallpaper. Picture blur, panel frost, wallpaper dim and the frame-rate limit can all be adjusted with sliders; once the wallpaper changes, the detached window picks it up within seconds.



## Settings

<p align="center">
  <img src="https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/settings.png" width="560" alt="Settings">
</p>

|Setting|Default|Notes|
|-|-|-|
|Open as|Floating panel|Floating panel / detached window / right sidebar; the detached window needs the Electron component and is Windows-only|
|Entry position|Bottom left|Bottom left / floating ball / both / off (with everything off, use the "Open panel" shortcut); the floating ball supports physical interaction|
|Ball style|Default|Default / DeepSeek / ChatGPT / Claude / Grok|
|Sidebar|Native|Native / tree; tree swaps DSH's left workspace list for this plugin's folder tree, and the button at the right of the "Workspace" heading switches back to native at any time; turning off "Tree sidebar entry" in settings hides the switch button|
|Sessions strip|Off|"Strip mode" offers Recently used (the sessions you chatted in most recently, in time order) or Opened in this window (sessions opened in this window are appended like browser tabs); slow pulse = running, fast orange pulse = waiting for approval, green = finished|
|Interface language|Follow DSH|The plugin's interface language can be set separately: Simplified Chinese, English, 日本語, 한국어, Deutsch, Français, Español, Русский, Português, Traditional Chinese|
|GPU acceleration|On|How the detached window renders; falls back to software rendering if the GPU cannot be used, and the change takes effect the next time the window opens|
|Sizing|Fixed|Fixed / Percentage; whether the floating panel's size follows the DSH window|
|Wallpaper|Off|Off by default; when on, follow the current wallpaper of the local Wallpaper Engine or choose freely; you can also upload your own picture / video as the wallpaper; blur, frost and dim are adjustable|
|Startup enhancement|On|Preloads the wallpaper for the detached window and keeps the warmed process after the window closes, so wallpapers load faster|
|Frame rate limit|20|Maximum frame rate for moving wallpapers (video / WebWallGL scenes), 5–60 FPS|
|Pause on battery|On|Stops moving wallpapers on battery to save power|
|Session header button behavior|Automatic|Always show only the icons, or turn off the whole row; each button can be kept or hidden on its own|
|Auto-collapse|Off|Fold a folder's siblings once you enter it|
|Show archived sessions|On|When off, archived sessions are no longer listed at the bottom|
|Filter empty sessions|On|Sessions that never had a turn are not listed|
|Collapse subagents|On|Click the arrow to expand|
|Date format|Exact time|Or time ago|
|Size units|Auto|Switch between B / KB / MB / GB, or fix it to KB|
|Shortcuts|Built-in table|Every panel command can be rebound; only the ones you changed are stored, the rest follow the build|
|Build the index while idle|On|Rebuilds the index in the background after startup; when a session's content changes, that session's index is rebuilt on the next pass|
|Rebuild / delete index|—|Rebuild from scratch, or delete the cache files|
|Model for AI fields|Host default|Pick a model and a reasoning effort from the DSH model catalog|
|Fill in what is missing|—|Queue every session missing a **description or tags**; progress shows on the settings page and at the bottom of the panel, and it can be stopped at any time|
|Data directory|`~/.dsh-session-navigator`|Change its location in settings or reset it to the default; "Size on disk" shows a colored segmented bar and legend for six categories: Runtime, Cache, Essential files, Trash, Wallpapers and Other|
|Clear cache|—|Clear the plugin's own caches and temporary files|
|Check for updates|—|Query the official npm registry in the background for the latest published version|
|Clear data|—|Delete the virtual tree, tags, notes, settings and the recycle bin; session files and the Electron component are kept|

## Docs

* [Architecture](docs/architecture.md) · [HTTP API](docs/api.md) · [Data directory](docs/data-directory.md)
* [The rules of the tree](docs/tree-and-placement.md) · [Detached window component](docs/component.md) · [Theme and bridge](docs/bridge-and-theme.md)
* [Testing](docs/testing.md) · [Documentation index](docs/README.md)

## Development and testing

```powershell
node --test "test/*.test.mjs"   # all cases; the run prints the count
node test/render-smoke.mjs      # render smoke test
```

## Issues

If you need macOS or Linux support, run into a bug, or want a feature that is missing, please open an issue.

## License

MIT, see [LICENSE](LICENSE).
