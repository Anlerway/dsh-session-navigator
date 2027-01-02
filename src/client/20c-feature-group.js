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

    /** A section band inside the group: the four modules the rows belong to. Deliberately lighter than a row —
     * given a row's weight the page reads as four extra rows with nothing to set, which is what the first draft of
     * this page looked like. */
    function SubHead({ label, count }) {
      return h(
        "div",
        { className: "se-set-sub" },
        label,
        count === undefined ? null : h("span", { className: "se-set-count" }, String(count)),
      );
    }

    /** The range `recent`'s ceiling may hold. A field beats a list of eighteen numbers: someone who wants 15
     * should type it, not scroll to it, and the range is printed in the row's hint anyway. The bounds repeat the
     * domain's (STRIP_LIMIT_MIN / MAX in src/domain/settings.js) because the client may run beside an older host. */
    const STRIP_LIMIT_FLOOR = 3;
    const STRIP_LIMIT_CEIL = 20;

    /** Whatever was typed, as a limit the domain will keep: blank or senseless means "leave it alone". */
    function stripLimitOf(text) {
      const raw = String(text ?? "").trim();
      if (raw === "") return null;
      const number = Math.round(Number(raw));
      if (!Number.isFinite(number)) return null;
      return Math.min(STRIP_LIMIT_CEIL, Math.max(STRIP_LIMIT_FLOOR, number));
    }

    function FeatureGroup({ t, header, menu, sidebar, strip, saving, save }) {
      const style = header?.style === "icon" ? "icon" : header?.style === "off" ? "off" : "auto";
      const stripMode = strip?.mode === "recent" ? "recent" : "opened";
      const stripLimit = Number.isFinite(strip?.limit) ? Math.min(STRIP_LIMIT_CEIL, Math.max(STRIP_LIMIT_FLOOR, Math.round(strip.limit))) : 12;
      // What the field shows while it is being typed in: the commit is on Enter or blur, so half a number ("1"
      // on the way to "15") is never written to the host.
      const [typing, setTyping] = useState(null);
      const headerHidden = Array.isArray(header?.hidden) ? header.hidden : [];
      const menuHidden = Array.isArray(menu?.hidden) ? menu.hidden : [];
      const sidebarMode = seSidebarModeOf(sidebar?.mode);
      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupHeader")),
        h(SubHead, { label: t("setSidebarMode") }),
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
        h(SubHead, { label: t("setStrip") }),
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
        // Two ways to fill the same row: the sessions used last, or the sessions this window opened. `opened`
        // keeps its list in the page (the strip's own comment explains why), so the hint says a restart starts
        // empty rather than letting an empty row look broken.
        h(
          SetRow,
          { label: t("setStripMode"), hint: t("setStripModeHint") },
          h(SetChips, {
            value: stripMode,
            disabled: saving === true,
            options: [
              { value: "recent", label: t("setStripRecent"), title: t("setStripRecentHint") },
              { value: "opened", label: t("setStripOpened"), title: t("setStripOpenedHint") },
            ],
            onPick: (next) => save({ shell: { strip: { mode: next } } }),
          }),
        ),
        // The ceiling for `recent`: how many tabs fit without turning the row into a scroll box. Inert in
        // `opened` mode, where the user decides by closing tabs. Typed, not picked: a number out of range is
        // clamped on commit rather than refused, and a field left empty keeps the number that was there.
        h(
          SetRow,
          { label: t("setStripLimit"), hint: t("setStripLimitHint") },
          h("input", {
            type: "number",
            className: "se-set-num",
            min: STRIP_LIMIT_FLOOR,
            max: STRIP_LIMIT_CEIL,
            step: 1,
            inputMode: "numeric",
            value: typing ?? String(stripLimit),
            disabled: saving === true || stripMode === "opened",
            "aria-label": t("setStripLimit"),
            onChange: (event) => setTyping(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter") {
                setTyping(null);
                const next = stripLimitOf(event.target.value);
                if (next !== null && next !== stripLimit) save({ shell: { strip: { limit: next } } });
              } else if (event.key === "Escape") {
                setTyping(null);
              }
            },
            onBlur: (event) => {
              setTyping(null);
              const next = stripLimitOf(event.target.value);
              if (next !== null && next !== stripLimit) save({ shell: { strip: { limit: next } } });
            },
          }),
        ),
        h(SubHead, { label: t("setHeaderButtons"), count: HEADER_ACTION_KEYS.length }),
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
        HEADER_ACTION_KEYS.map((key) =>
          featureRow(t, HEADER_ACTION_KEYS, headerHidden, key, saving, (hidden) =>
            save({ shell: { header: { style, hidden } } }),
          ),
        ),
        // The two rows this plugin adds to DSH's session context menu; the host
        // draws and owns the rest of that menu.
        h(SubHead, { label: t("setMenuRows"), count: MENU_ACTION_KEYS.length }),
        MENU_ACTION_KEYS.map((key) =>
          featureRow(t, MENU_ACTION_KEYS, menuHidden, key, saving, (hidden) => save({ shell: { menu: { hidden } } })),
        ),
        // DSH's own row is drawn by the host from its private registry. The plugin only hides that danger row in
        // session menus, leaving the plugin delete above and workspaces/folders untouched; off restores DSH's row.
        h(
          SetRow,
          { label: t("setMenuHideOfficial"), hint: t("setMenuHideOfficialHint") },
          h(SetSwitch, {
            on: menu?.hideOfficialDelete !== false,
            disabled: saving === true,
            title: t("setMenuHideOfficial"),
            onToggle: (next) => save({ shell: { menu: { hideOfficialDelete: next } } }),
          }),
        ),
      );
    }
