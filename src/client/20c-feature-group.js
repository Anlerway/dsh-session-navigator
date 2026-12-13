    // ── Feature entries group ───────────────────────────────────────────────
    // One checkbox per entry, for the five header buttons and the two session
    // menu rows: keeping only the buttons somebody uses beats "all or nothing"
    // when the header is five pixels too wide.
    const FEATURE_LABEL = {
      archive: "hdrArchive",
      favorite: "hdrFavorite",
      todo: "hdrTodo",
      reveal: "hdrReveal",
      delete: "hdrDelete",
    };

    /** One checkbox: `on` means drawn; the hidden list is rebuilt in catalog order. */
    function featureRow(t, keys, hidden, key, saving, onHidden) {
      const label = t(FEATURE_LABEL[key] ?? key);
      const on = hidden.indexOf(key) < 0;
      return h(
        SetRow,
        { key, label },
        h(SetSwitch, {
          on,
          disabled: saving === true,
          title: label,
          onToggle: (next) => {
            onHidden(keys.filter((entry) => (entry === key ? !next : hidden.indexOf(entry) >= 0)));
          },
        }),
      );
    }

    function FeatureGroup({ t, header, menu, sidebar, strip, saving, save }) {
      const style = header?.style === "icon" ? "icon" : header?.style === "off" ? "off" : "auto";
      const headerHidden = Array.isArray(header?.hidden) ? header.hidden : [];
      const menuHidden = Array.isArray(menu?.hidden) ? menu.hidden : [];
      const sidebarMode = seSidebarModeOf(sidebar?.mode);
      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupHeader")),
        // Which browser the left rail draws: DSH's native list or this plugin's
        // tree in the same hole. The rail footer flips the same setting.
        h(
          SetRow,
          { label: t("setSidebarMode"), hint: t("setSidebarHint") },
          h(SetChips, {
            value: sidebarMode,
            disabled: saving === true,
            options: [
              { value: "native", label: t("setSidebarNative"), title: t("setSidebarNativeHint") },
              { value: "tree", label: t("setSidebarTree"), title: t("setSidebarTreeHint") },
            ],
            onPick: (next) => save({ shell: { sidebar: { mode: next } } }),
          }),
        ),
        // Whether the host's workspace header carries the tree entry button. Off
        // suits someone who already chose; the chips above still flip the mode,
        // so off is never a trap.
        h(
          SetRow,
          { label: t("setSidebarEntry"), hint: t("setSidebarEntryHint") },
          h(SetSwitch, {
            on: sidebar?.entry !== false,
            disabled: saving === true,
            title: t("setSidebarEntry"),
            onToggle: (next) => save({ shell: { sidebar: { mode: sidebarMode, entry: next } } }),
          }),
        ),
        // The recent-session strip: one more row in DSH's own conversation header, off until asked for. It sits
        // with the other chrome entries because that is what it is — a control added to DSH, not a panel option.
        h(
          SetRow,
          { label: t("setStrip"), hint: t("setStripHint") },
          h(SetSwitch, {
            on: strip?.enabled === true,
            disabled: saving === true,
            title: t("setStrip"),
            onToggle: (enabled) => save({ shell: { strip: { enabled } } }),
          }),
        ),
        // Three shapes for the same five buttons: auto keeps the shipped
        // responsive rule (words while they fit, glyphs when narrow), icon drops
        // the words at every width, off drops the strip for panel users.
        h(
          SetRow,
          { label: t("setHeaderStyle"), hint: t("setHeaderStyleHint") },
          h(SetChips, {
            value: style,
            disabled: saving === true,
            options: [
              { value: "auto", label: t("setHeaderAuto"), title: t("setHeaderAutoHint") },
              { value: "icon", label: t("setHeaderIcon"), title: t("setHeaderIconHint") },
              { value: "off", label: t("setHeaderOff"), title: t("setHeaderOffHint") },
            ],
            onPick: (next) => save({ shell: { header: { style: next, hidden: headerHidden } } }),
          }),
        ),
        h("div", { className: "se-set-subs" },
          h("div", { className: "se-set-card" },
            h("div", { className: "se-set-cardhead" }, t("setHeaderButtons"), h("span", { className: "se-set-count" }, String(HEADER_ACTION_KEYS.length))),
            HEADER_ACTION_KEYS.map((key) =>
              featureRow(t, HEADER_ACTION_KEYS, headerHidden, key, saving, (hidden) =>
                save({ shell: { header: { style, hidden } } }),
              ),
            ),
          ),
          // The two rows this plugin adds to DSH's session context menu; the host
          // draws and owns the rest of that menu.
          h("div", { className: "se-set-card" },
            h("div", { className: "se-set-cardhead" }, t("setMenuRows"), h("span", { className: "se-set-count" }, String(MENU_ACTION_KEYS.length))),
            MENU_ACTION_KEYS.map((key) =>
              featureRow(t, MENU_ACTION_KEYS, menuHidden, key, saving, (hidden) => save({ shell: { menu: { hidden } } })),
            ),
          ),
        ),
      );
    }
