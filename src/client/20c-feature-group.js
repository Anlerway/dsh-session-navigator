    // ── 功能入口 group ─────────────────────────────────────────────────────
    // The plugin's footprint in DSH's own chrome: the five buttons above the
    // conversation and the two rows this plugin adds to DSH's session menu.
    // One row per entry and one checkbox per row — a strip that keeps only the
    // buttons somebody uses is shorter than one that keeps all five, and
    // "all or nothing" is no answer for a header five pixels too wide.
    const FEATURE_LABEL = {
      archive: "hdrArchive",
      favorite: "hdrFavorite",
      todo: "hdrTodo",
      reveal: "hdrReveal",
      delete: "hdrDelete",
    };

    /**
     * One checkbox: `on` means the entry is drawn.
     *
     * The new opt-out list is rebuilt in catalog order rather than in click
     * order, so the document reads the same whichever box was pressed last —
     * two settings files that hide the same buttons are equal files.
     *
     * @param {(key: string, vars?: any[]) => string} t
     * @param {string[]} keys every key the surface draws
     * @param {string[]} hidden the ones currently turned off
     * @param {string} key the one this row owns
     * @param {boolean} saving
     * @param {(hidden: string[]) => void} onHidden
     */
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

    function FeatureGroup({ t, header, menu, sidebar, saving, save }) {
      const style = header?.style === "icon" ? "icon" : header?.style === "off" ? "off" : "auto";
      const headerHidden = Array.isArray(header?.hidden) ? header.hidden : [];
      const menuHidden = Array.isArray(menu?.hidden) ? menu.hidden : [];
      const sidebarMode = seSidebarModeOf(sidebar?.mode);
      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupHeader")),
        // 侧边栏 — whose browser the left rail draws. 原生 is DSH's own list;
        // 树状 is this plugin's tree, drawn in the same hole. The footer button
        // flips the same setting, so this row is the discoverable half of a
        // choice that has to be reversible from the rail itself.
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
        // 树状侧边栏入口 — whether the host's 工作区 header carries the switch
        // button. Off is for someone who has made the choice already and does not
        // want a plugin button in the host's chrome; the chips above still change
        // the mode, so off never becomes a trap.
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
        // 会话顶部按钮 — three shapes for the same five buttons. 自动 is the
        // shipped responsive rule (words while they fit, glyphs when the bar is
        // narrow); 仅显示图标 drops the words at every width; 关闭 drops the
        // strip, for someone who works from the panel and 打开面板.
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
          // 会话右键菜单 — the two rows this plugin adds to DSH's own session
          // menu, which the user finds by right-clicking a session in the
          // sidebar. The host draws the rest of that menu and owns it.
          h("div", { className: "se-set-card" },
            h("div", { className: "se-set-cardhead" }, t("setMenuRows"), h("span", { className: "se-set-count" }, String(MENU_ACTION_KEYS.length))),
            MENU_ACTION_KEYS.map((key) =>
              featureRow(t, MENU_ACTION_KEYS, menuHidden, key, saving, (hidden) => save({ shell: { menu: { hidden } } })),
            ),
          ),
        ),
      );
    }
