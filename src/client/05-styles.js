    // ── Styles ─────────────────────────────────────────────────────────────
    // The sheet lives in assets/panel.css and the `@inline` marker asks scripts/build-client.mjs
    // to splice it back in as a JSON string literal, so the bundle carries one constant and the
    // browser client never reads a file. Every --sm-* colour is bridged onto a DSH alias token at
    // the top of the sheet, so a theme plugin that republishes the alias layer restyles the panel.
    const CSS = /* @inline assets/panel.css */ "";
