Release notes: V1.3.1

Highlights

* The conversation now has a Sessions strip above it; it starts out working like browser tabs, which makes switching between sessions easier and also shows whether a session is running
* The Overlay panel can be resized by dragging its edges and corners, and maximized with one click
* Sidebar search now finds folders and Workspaces, not just sessions
* Folder and Workspace rows show the time of their newest session
* The first-run tour has a new Sessions strip section

Details

New

* Sessions strip (off by default): shows recently used sessions (Recently used mode) or the sessions opened in this window (Opened in this window mode); a slowly pulsing dot means running, a fast orange pulse means waiting for approval, and green means finished
* The first-run tour has a Sessions strip step where you can turn it on right away; anyone who finished the 1.3.0 tour is taken to this step
* Manual panel resizing: drag any of the eight edges and corners, drag the titlebar to move it, and use the titlebar button to maximize; double-click restores the default size, and double-clicking while maximized restores the previous size
* Sidebar search now covers folders, Workspaces and shortcuts: folders and Workspaces match by name or path, a shortcut matches what it points at, and a matching session still keeps its parent folders in the results
* In the flat list, folders and Workspaces found by a search sit above the sessions; clicking one switches back to the tree and reveals that row

Improved

* Opening the sidebar search puts the caret straight into its input
* Folder and Workspace rows show the time of their newest session
* The panel loses the Small, Medium, Large, Extra large and 50%–100% fixed presets, and old presets are no longer read: you drag out the rectangle you want, and Fixed / Percentage in Settings only decides how that rectangle follows the window

Fixed

* Opening the Overlay panel no longer flickers while its position and size are being corrected
