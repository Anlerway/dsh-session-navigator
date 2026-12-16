Release notes: V1.4.0

Highlights

* The conversation now has a Sessions strip above it; it starts out working like browser tabs, making it easier to switch between sessions and also showing whether a session is running

* The Overlay panel can be resized by dragging its edges and corners, and maximized with one click

* Sidebar search now finds folders and Workspaces, not just sessions

* Folder and Workspace rows show the time of their newest session

* The first-run tour has a new Sessions strip section

* Detached-window wallpapers can now read Wallpaper Engine wallpapers stored on this PC directly, with several playback optimizations

* Size on disk now includes a color-coded segmented bar and legend by type, with improvements to cache cleanup and data migration

Details

New

* Sessions strip (off by default): shows recently used sessions (Recently used mode) or the sessions opened in this window (Opened in this window mode); a slowly pulsing dot means running, a fast orange pulse means waiting for approval, and green means finished

* The first-run tour has a Sessions strip step where you can turn it on right away; anyone who finished the 1.3.0 tour is taken to this step

* Manual panel resizing: drag any of the eight edges and corners, drag the titlebar to move it, and use the titlebar button to maximize; double-click restores the default size, and double-clicking while maximized restores the previous size

* Sidebar search now covers folders, Workspaces and shortcuts: folders and Workspaces match by name or path, a shortcut matches what it points at, and a matching session still keeps its parent folders in the results

* Wallpaper Engine wallpaper source: no longer depends on the dsh-plugin-wallpaper-engine plugin; on Windows it reads the local Wallpaper Engine library directly. It follows the wallpaper currently shown by the app by default, and you can also choose freely in the selection bar in Settings; video, scene and web wallpapers are supported

* Startup enhancement: when both the wallpaper switch and Startup enhancement are on and a wallpaper is actually applied, the plugin prewarms the detached window in the background at startup and keeps the background process after the window is closed

* Size on disk gains a colored category bar and legend underneath it, showing the size of six categories: Runtime, Cache, Essential files, Trash, Wallpapers and Other

* When clearing the cache while the detached window is open or prewarming, you can click End Electron and clear to exit the detached-window process and then delete that cache

* Adds the optional WebWallGL runtime, a Frame rate limit setting, and a Pause on battery option

Improved

* Opening the sidebar search puts the caret straight into its input

* Folder and Workspace rows show the time of their newest session

* The panel loses the Small, Medium, Large, Extra large and 50%–100% fixed presets, and old presets are no longer read: you drag out the rectangle you want, and Fixed / Percentage in Settings only decides how that rectangle follows the window

* New wallpaper appearance defaults are blur 0, frost 40 and dim 0, clearer than the previous frost 60 and dim 10; saved values stay as they are

* The confirmation row for migrating / restoring the data directory now sits above Size on disk, making it easier to reach

* Check for updates now asks the official npm registry for the latest published version in the plugin background, no longer affected by GitHub API quotas

Fixed

* Opening the Overlay panel no longer flickers while its position and size are being corrected

* Fixes data directory migrations rolling back with EBUSY when Chromium holds files such as Cookies

* When migration fails, rollback now deletes what this attempt already copied to the destination, leaving no half copy behind
