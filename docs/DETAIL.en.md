[![GitHub repository](https://img.shields.io/badge/GitHub-Anlerway%2Fdsh--session--navigator-181717?logo=github)](https://github.com/Anlerway/dsh-session-navigator) [![npm package](https://img.shields.io/npm/v/dsh-session-navigator?label=npm&color=cb3837&logo=npm)](https://www.npmjs.com/package/dsh-session-navigator) [![npm monthly downloads](https://img.shields.io/npm/dm/dsh-session-navigator?label=downloads&color=4b6fff)](https://www.npmjs.com/package/dsh-session-navigator) [![GitHub Release](https://img.shields.io/github/v/release/Anlerway/dsh-session-navigator?display_name=tag&label=release&color=2ea44f)](https://github.com/Anlerway/dsh-session-navigator/releases/latest)

## Interface preview

### Floating panel

![Session Navigator floating panel: virtual folders, session list, detail pane and toolbar](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/float.png)

### Main window

![Session Navigator main window: tabs, search, toolbar, folder tree, session list and detail pane](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/window.png)

### Tree sidebar and session tabs

![Session Navigator: tree-shaped session sidebar on the left and session tabs along the top](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/tabs-sidebar.png)

### Filter

![Filter sessions by scope, favorites, archive, to-do and multiple tags](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/filter.png)

## Features

| Feature | Description |
| --- | --- |
| Session grouping | Create a folder inside a workspace and drag sessions into it |
| Workspace sections | “All sessions” is split into one section per workspace; click a heading to collapse the whole section, and the collapsed state is saved with the layout |
| Box select | Drag a box with the mouse, Explorer style; a click on empty space clears the selection |
| Rename | Use the edit button, or edit in the detail pane on the right |
| Tag / note | In the detail pane on the right; tags can be prepared in advance, and AI can generate them in one click |
| Search | Search titles, notes, tags and conversation content; the tree sidebar's search also covers folders, workspaces and shortcuts |
| Sidebar | Swap DSH's left workspace list for the plugin's session tree as a whole, and switch back to native at any time; folder and workspace rows show the time of their newest session |
| Session tabs | A row of tabs above the conversation; switch between recent sessions or sessions opened in this window, and see running / waiting for approval / finished status (off by default) |
| Panel resizing | Drag the floating panel's edges or corners to resize it, and its title bar to move it; the title-bar button maximizes it, and double-clicking restores the default size |
| Detail pane | Two forms, columns and cards; cards can be dragged and resized, and their position and size are saved with the layout |
| Custom shortcuts | Customize them under “Shortcuts” in settings |
| Feature entries | Customize the DSH feature entries as needed |
| Onboarding | On first open, choose the open mode, entry position and sidebar style step by step, and optionally turn on wallpapers and session tabs |
| Change the wallpaper | Follow the current wallpaper of the local Wallpaper Engine or pin one from its library; you can also upload your own image / video, with adjustable blur, frost, dim and frame rate |
| Favorite / to-do | Select rows, then favorite them or add them to the to-do list |
| Shortcut | Right-click “Create a shortcut in this directory”; a shortcut can live anywhere |
| Pin | Folders and workspaces pin to the front, in step with the sessions DSH itself pins |
| Quick access | Add entries on the left to reach your usual folders in one click |
| Archive | At the bottom of the list by default; you can turn it off in settings |
| Delete | The whole session directory moves to the recycle bin; it can be restored or emptied |
| Change workspace | Cut / paste across workspaces; the session moves as it is |
| Export | Detail pane and row menu; export as Markdown or JSONL, including user and assistant dialogue, tool calls and outputs, with compacted history kept verbatim |
| AI summary | A model writes a **title, description and tags** for a session: one click in the “AI fields” section of the detail pane |

## Installation

On the DSH plugin page, click “Add plugin”, enter `dsh-session-navigator` and install it, then restart DSH.

![Enter dsh-session-navigator in the DSH “Add plugin” dialog](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/install.png)

You can also install it from a terminal:

```powershell
dsh plugin --profile desktop add dsh-session-navigator
```

With the Web profile, replace `desktop` with `web`.

## Detached window wallpaper customization

![Wallpaper Engine section of the Session Navigator settings page: wallpaper library thumbnails and sliders for picture blur, panel frost, wallpaper dim and frame rate limit](../assets/screenshots/wallpaper.png)

In “Settings → Session Navigator → Detached window”, click “Download” to get the WebWallGL runtime ready, then turn on Wallpaper Engine wallpapers:

* **Follow the desktop**: Click “Follow current” to have the detached window mirror the wallpaper currently shown by Wallpaper Engine; the interface shows “Following what Wallpaper Engine is showing”.
* **Pin one**: Click a thumbnail synced from the local Wallpaper Engine wallpaper library to pin it; the interface shows “Pinned to the wallpaper you picked”. Thumbnail badges identify “Scene”, “Web” and “Video” wallpapers; click “Refresh” to reload the local library.
* **Custom upload**: In “Custom wallpaper”, upload an image or a video; the file is kept in the data directory, and you can “Replace file” or “Remove” it at any time. Once uploaded, the detached window picks it up within seconds.
* **Picture controls**: Adjust “Picture blur”, “Panel frost”, “Wallpaper dim” and “Frame rate limit” with the sliders to balance the wallpaper effect against readable text.
* **Startup and battery**: “Startup enhancement” preloads the wallpaper renderer and keeps the warmed process after the window closes; “Pause on battery” pauses moving wallpapers on battery power and resumes them when plugged in.

Wallpapers are shown in the detached window and are off by default; see the settings table below for more defaults.

## Settings

![Session Navigator settings page: open mode, entry, floating ball style, interface language and display options](https://raw.githubusercontent.com/Anlerway/dsh-session-navigator/main/assets/screenshots/settings.png)

| Setting | Default | Description |
| --- | --- | --- |
| Open as | Floating panel | Floating panel / detached window / right sidebar; the detached window requires the Electron component and is Windows-only |
| Entry position | Bottom left | Bottom left / floating ball / both / off (with everything off, use the “Open panel” shortcut); the floating ball supports physical interaction |
| Ball style | Default | Default / DeepSeek / ChatGPT / Claude / Grok |
| Sidebar style | Native | Native / tree; tree replaces DSH's left workspace list with this plugin's folder tree, and the button at the right of the “Workspace” heading switches back to native at any time; turning off “Tree sidebar entry” in settings hides the switch button |
| Session tabs | Off | “Tab display mode” offers Recent sessions (sorted by when you last chatted in them) or Add opened sessions (append sessions opened in this window like browser tabs); slow pulse = running, fast orange pulse = waiting for approval, green = finished |
| Interface language | Follow DSH | Set the plugin's interface language separately: Simplified Chinese, English, 日本語, 한국어, Deutsch, Français, Español, Русский, Português, Traditional Chinese |
| GPU acceleration | On | How the detached window renders; falls back to software rendering if unsupported, and the change takes effect the next time the window opens |
| Window scaling | Fixed size | Fixed size / percentage scaling; whether the floating panel's size follows the DSH window |
| Wallpaper | Off | Off by default; when on, follow the current wallpaper of the local Wallpaper Engine or choose freely; you can also upload your own image / video as the wallpaper; blur, frost and dim are adjustable |
| Startup enhancement | On | Preloads wallpapers for the detached window and keeps the warmed process after the window closes, making wallpapers load faster |
| Frame rate limit | 20 | Maximum frame rate for moving wallpapers (video / WebWallGL scenes), range 5–60 FPS |
| Pause on battery | On | Stops moving wallpapers on battery power to save energy |
| Session header button style | Automatic | Always show icons only, or turn off the whole row; each button can be kept or hidden individually |
| Auto-collapse | Off | Fold a folder's sibling folders once you enter it |
| Show archived sessions | On | When off, archived sessions are no longer listed at the bottom |
| Filter empty sessions | On | Sessions that never had a turn are not listed |
| Collapse subagents | On | Click the arrow to expand |
| Date format | Detailed date | Or time ago |
| Size units | Auto-convert | Switch between B / KB / MB / GB; can also be fixed to KB |
| Shortcuts | See default table | Shortcuts can be customized |
| Build the index while idle | On | Rebuilds the index in the background after startup; when a session's content changes, that session's index is rebuilt on the next pass |
| Rebuild / delete index | — | Rebuild from scratch or delete the cache files |
| Model for AI fields | Host default | Choose a model and reasoning effort from the DSH model catalog |
| Fill in missing fields in one click | — | Queue every session missing a **description or tags**; progress shows on the settings page and at the bottom of the panel, and can be stopped at any time |
| Data directory | `~/.dsh-session-navigator` | Change its location in settings or restore the default; “Size on disk” shows a colored segmented bar and legend for six categories: Runtime, Cache, Essential files, Trash, Wallpapers and Other |
| Clear cache | — | Clear the plugin's own caches and temporary files |
| Check for updates | — | Query the official npm registry in the plugin background for the latest published version |
| Clear data | — | Delete the virtual tree, tags, notes, settings and recycle bin; session files and the Electron component are kept |

## Contributors

[![Contributors](https://contrib.rocks/image?repo=Anlerway/dsh-session-navigator)](https://github.com/Anlerway/dsh-session-navigator/graphs/contributors)

## Star history

[![Star history chart](https://api.star-history.com/svg?repos=Anlerway/dsh-session-navigator&type=Date)](https://star-history.com/#Anlerway/dsh-session-navigator&Date)
