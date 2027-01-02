Release notes: V1.5.0

Make sure DSH is version 0.4.0-rc.1 or newer. Installing this release on an older DSH may cause features to malfunction.

Highlights

* A major search upgrade with clearer results: sidebar content hits can now jump straight to the exact place in a session; search now mixes folders, workspaces, session content, session titles, notes, tags, and workspace paths; session content now uses DSH's official index (requires DSH 0.4.0-rc.1 or newer)
* Delete now offers “Delete directly” to skip the trash; permanent deletion goes through DSH's official API (requires 0.4.1-alpha.2 or newer — support is in place ahead of time and 0.4.0 remains compatible)
* UI refinements in several places to match the official style
* Some interfaces now call the official APIs, dropping compatibility with older versions

Details

New

* The delete confirmation dialog gains a “Delete directly” checkbox
* Settings › Session context menu gains a “Hide DSH's official Delete” switch, on by default (requires DSH 0.4.1-alpha.2 or newer); it hides the official Delete button in DSH's session context menu
* Session search results gain sidebar cards that jump to a specific place in a session and mark it with a flashing highlight
* The plugin's “Show in session explorer” and “Delete” rows in DSH's session context menu now use the host's native menu items, placed after Archive and reusing the host's styles and keyboard navigation; older DSH versions fall back to the original slots
* Delete confirmations and notices now use DSH's native Modal / risk confirmation dialogs, with the plugin's own dialogs as a fallback when the host does not provide them

Improved

* Content search is provided by DSH's official index: excerpts and highlights are shown, and while the index is still completing the existing results appear first with automatic follow-up queries; the old index toggle, rebuild and clear actions in settings, and the plugin's content-index cache are removed accordingly
* Opening a folder, workspace, or directory shortcut from floating-panel search now clears the query and goes to that location
* Clicking a folder or workspace result in sidebar search returns to the tree, expands the path, and focuses the target
* Moving a session between workspaces now only changes its workspace membership, leaving the session file in place; copying creates a new session through the official fork interface and carries the plugin's annotations over to it
* Batch delete and empty-trash results now list the error for each failed session and separately note any plugin notes or shortcuts that could not be cleaned up
* The model catalog for AI fields now comes from DSH's public LLM service, removing dependencies on several private host interfaces

Fixed

* Fixed delayed refresh after pinning or archiving from the sidebar
* Fixed sessions not being movable between different workspaces that share the same path
