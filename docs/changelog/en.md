Release notes: V1.3.0

Highlights

* Added a third way to open the plugin: the right sidebar
* Added a sidebar drawn by the plugin itself, switchable at any time, with tree-style expansion of folders
* Added a first-use guide
* Added a "card" form to the detail column, draggable and resizable
* Some compatibility fixes for 0.3.0-rc.1, while version 0.2.2 is still supported

Details

New

* Docking in the right sidebar (Settings → Open mode → Right sidebar)
* Session-tree sidebar: the current session and its ancestors are marked with light and dark background tints, working areas and pinned folders each have an icon; the tree header keeps the button back to the native sidebar and the host's own view menu (session tree / flat list, archived hidden / all / archived only)
* A six-step first-use guide: welcome, default open mode, entry location, sidebar, how to switch
* Two states for the detail column: column and card. The card can be dragged and resized, and its position and size are written into layout

Improved

* "Reveal in Explorer" no longer cold-starts powershell every time; it now goes through a resident process that is already warmed up
* The plugin's dependency on the host is softer: the only required services left are slots, locale, uiWorkspace and uiSession, while shortcuts, sessions, hostBridge, sidebarRight and the like are now probed

Fixed

* Renaming a session always returned 400: "assertStandalone is not defined"
* Moving a session reported move-rollback-failed
* Sessions restored from the trash lost their name
* The standalone window would not open: the route is now declared anonymous
* Duplicate-numbered folders used the full-width "（1）", which looked out of place in the English UI; now unified to ASCII " (1)"
