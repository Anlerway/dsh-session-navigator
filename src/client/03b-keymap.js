    // ── Keymap ─────────────────────────────────────────────────────────────
    // 快捷键 — the panel's one list of bindable commands, and the chord grammar
    // the settings page edits. The host's authority on the same table is
    // src/domain/keymap.js; this is its client-side twin because the bundle is a
    // single factory with no imports, and a settings page that could not draw a
    // chip before the first round trip would be worse than the duplication.
    // test/keymap-client.test.mjs compares the two tables and their grammar case
    // by case, so the pair cannot drift in silence.
    //
    // A chord is written `[mod+][ctrl+][alt+][shift+]<key>`, where `mod` is the
    // platform's primary modifier: ⌘ on macOS, Ctrl everywhere else.

    const KEYMAP_GROUPS = ["panel", "action"];

    const KEYMAP_ACTIONS = [
      { id: "panel.open", group: "panel", chord: "mod+shift+e" },
      { id: "panel.close", group: "panel", chord: "Escape" },
      { id: "panel.search", group: "panel", chord: "mod+e" },
      { id: "session.detach", group: "panel", chord: "shift+d" },
      { id: "folder.new", group: "action", chord: "mod+shift+n" },
      { id: "session.new", group: "action", chord: "mod+n" },
      { id: "session.rename", group: "action", chord: "F2" },
      { id: "session.undo", group: "action", chord: "mod+z" },
      { id: "list.selectAll", group: "action", chord: "mod+a" },
      { id: "list.cut", group: "action", chord: "mod+x" },
      { id: "list.copy", group: "action", chord: "mod+c" },
      { id: "list.paste", group: "action", chord: "mod+v" },
    ];

    const KEYMAP_MODIFIERS = ["mod", "ctrl", "alt", "shift"];

    const KEYMAP_MAX_CHORD = 40;

    const KEYMAP_MODIFIER_ALIASES = {
      mod: "mod",
      cmd: "mod",
      command: "mod",
      meta: "mod",
      super: "mod",
      win: "mod",
      ctrl: "ctrl",
      control: "ctrl",
      alt: "alt",
      option: "alt",
      opt: "alt",
      shift: "shift",
    };

    const KEYMAP_NAMED_KEYS = {
      escape: "Escape",
      esc: "Escape",
      enter: "Enter",
      return: "Enter",
      tab: "Tab",
      backspace: "Backspace",
      delete: "Delete",
      del: "Delete",
      insert: "Insert",
      space: "Space",
      spacebar: "Space",
      arrowup: "ArrowUp",
      up: "ArrowUp",
      arrowdown: "ArrowDown",
      down: "ArrowDown",
      arrowleft: "ArrowLeft",
      left: "ArrowLeft",
      arrowright: "ArrowRight",
      right: "ArrowRight",
      home: "Home",
      end: "End",
      pageup: "PageUp",
      pagedown: "PageDown",
      comma: "Comma",
      ",": "Comma",
      period: "Period",
      ".": "Period",
      slash: "Slash",
      "/": "Slash",
      backslash: "Backslash",
      "\\": "Backslash",
      semicolon: "Semicolon",
      ";": "Semicolon",
      quote: "Quote",
      "'": "Quote",
      backquote: "Backquote",
      "`": "Backquote",
      bracketleft: "BracketLeft",
      "[": "BracketLeft",
      bracketright: "BracketRight",
      "]": "BracketRight",
      minus: "Minus",
      "-": "Minus",
      equal: "Equal",
      "=": "Equal",
    };

    const KEYMAP_CODE_KEYS = {
      Minus: "Minus",
      Equal: "Equal",
      BracketLeft: "BracketLeft",
      BracketRight: "BracketRight",
      Backslash: "Backslash",
      Semicolon: "Semicolon",
      Quote: "Quote",
      Backquote: "Backquote",
      Comma: "Comma",
      Period: "Period",
      Slash: "Slash",
      Space: "Space",
    };

    const KEYMAP_KEY_LABELS = {
      Escape: "Esc",
      ArrowUp: "↑",
      ArrowDown: "↓",
      ArrowLeft: "←",
      ArrowRight: "→",
      Delete: "Del",
      PageUp: "PgUp",
      PageDown: "PgDn",
      Comma: ",",
      Period: ".",
      Slash: "/",
      Backslash: "\\",
      Semicolon: ";",
      Quote: "'",
      Backquote: "`",
      BracketLeft: "[",
      BracketRight: "]",
      Minus: "-",
      Equal: "=",
    };

    // Bare keys: the ones that cannot be typed into a field, plus the `t` / `w`
    // / `1`–`9` this panel has always answered.
    const KEYMAP_BARE_KEYS = [
      "Escape",
      "Tab",
      "Enter",
      "Backspace",
      "Delete",
      "Insert",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ];

    /** Whether this browser is on a Mac: what `mod` expands to. */
    function keymapIsMac() {
      try {
        const platform = navigator?.platform || "";
        if (/mac|iphone|ipad|ipod/i.test(platform)) return true;
        return /mac os x/i.test(navigator?.userAgent || "");
      } catch {
        return false;
      }
    }

    function keymapKeyToken(token) {
      if (typeof token !== "string" || token === "") return null;
      const lower = token.toLowerCase();
      const named = KEYMAP_NAMED_KEYS[lower];
      if (named) return named;
      if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower.toUpperCase();
      if (/^[a-z0-9]$/.test(lower)) return lower;
      return null;
    }

    /**
     * Canonical chord text, or null when the text is not a chord.
     *
     * @param {any} text
     * @returns {string | null}
     */
    function normalizeChord(text) {
      if (typeof text !== "string") return null;
      const trimmed = text.trim();
      if (trimmed === "" || trimmed.length > KEYMAP_MAX_CHORD) return null;
      const parts = trimmed.split("+").map((part) => part.trim());
      if (parts.some((part) => part === "")) return null;
      const key = keymapKeyToken(parts.pop());
      if (!key) return null;
      const mods = new Set();
      for (const part of parts) {
        const mod = KEYMAP_MODIFIER_ALIASES[part.toLowerCase()];
        if (!mod) return null;
        mods.add(mod);
      }
      return [...KEYMAP_MODIFIERS.filter((mod) => mods.has(mod)), key].join("+");
    }

    /** Expand `mod` for one platform: two equal results are the same keystroke. */
    function resolveChord(chord, mac) {
      const canonical = normalizeChord(chord);
      if (!canonical) return null;
      const parts = canonical.split("+");
      const key = parts.pop();
      const expanded = parts.map((mod) => (mod === "mod" ? (mac ? "meta" : "ctrl") : mod));
      const order = ["meta", "ctrl", "alt", "shift"];
      return [...order.filter((mod) => expanded.includes(mod)), key].join("+");
    }

    function isBindableChord(chord) {
      const canonical = normalizeChord(chord);
      if (!canonical) return false;
      const parts = canonical.split("+");
      const key = parts[parts.length - 1];
      if (parts.length > 1) return true;
      if (KEYMAP_BARE_KEYS.indexOf(key) >= 0) return true;
      if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) return true;
      return /^[a-z0-9]$/.test(key);
    }

    /**
     * The chord a keyboard event spells, or null for a press that is not one.
     *
     * @param {any} event
     * @param {boolean} mac
     * @returns {string | null}
     */
    /**
     * The key a physical key names, for a press that carries no character.
     *
     * `event.key` is the character the layout produces — unless there is none:
     * an IME that is composing reports `Process`, a dead key reports `Dead`, and
     * some layouts report nothing at all. `event.code` still names the physical
     * key (`KeyE`, `Digit1`, `F2`), and without this second question a shortcut
     * could not be recorded while a Chinese IME was on.
     */
    function keymapKeyFromCode(code) {
      if (typeof code !== "string" || code === "") return null;
      if (KEYMAP_CODE_KEYS[code]) return KEYMAP_CODE_KEYS[code];
      if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
      if (/^Digit[0-9]$/.test(code)) return code.slice(5);
      if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
      if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
      return null;
    }

    function chordFromEvent(event, mac) {
      if (!event) return null;
      const raw = typeof event.key === "string" ? event.key : "";
      const lower = raw.toLowerCase();
      let key = null;
      if (KEYMAP_NAMED_KEYS[lower]) key = KEYMAP_NAMED_KEYS[lower];
      else if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) key = lower.toUpperCase();
      else if (/^[a-z0-9]$/.test(lower)) key = lower;
      // Shift turns `1` into `!`, and a modifier pressed on its own (`ShiftLeft`)
      // names no key at all; `code` answers for the first and stays null for the
      // second.
      if (!key) key = keymapKeyFromCode(event.code);
      if (!key) return null;
      const primary = mac ? event.metaKey === true : event.ctrlKey === true;
      // The Windows Meta key belongs to the OS; a Mac's Control is bindable.
      if (!mac && event.metaKey === true) return null;
      const mods = new Set();
      if (primary) mods.add("mod");
      if (mac && event.ctrlKey === true) mods.add("ctrl");
      if (event.altKey === true) mods.add("alt");
      if (event.shiftKey === true) mods.add("shift");
      return [...KEYMAP_MODIFIERS.filter((mod) => mods.has(mod)), key].join("+");
    }

    /**
     * The bindings in force for one settings document, and the collisions in it.
     *
     * Catalog order decides ties (see src/domain/keymap.js): the first command to
     * claim a keystroke keeps it and later ones are reported, never silently
     * firing whichever listener ran first.
     *
     * @param {any} overrides the document's `keys.bindings`
     * @param {boolean} mac
     * @returns {{ map: Record<string, string | null>, resolved: Record<string, string | null>, conflicts: any[] }}
     */
    function keymapBindings(overrides, mac) {
      const source = overrides && typeof overrides === "object" ? overrides : {};
      const map = {};
      const resolved = {};
      const conflicts = [];
      const owner = new Map();
      for (const action of KEYMAP_ACTIONS) {
        let chord = action.chord;
        if (Object.prototype.hasOwnProperty.call(source, action.id)) {
          const value = source[action.id];
          if (value === null) {
            map[action.id] = null;
            resolved[action.id] = null;
            continue;
          }
          const canonical = typeof value === "string" ? normalizeChord(value) : null;
          chord = canonical && isBindableChord(canonical) ? canonical : action.chord;
        }
        const pressed = resolveChord(chord, mac);
        if (pressed !== null) {
          const previous = owner.get(pressed);
          if (previous) {
            map[action.id] = null;
            resolved[action.id] = null;
            conflicts.push({ id: action.id, chord, resolved: pressed, owner: previous });
            continue;
          }
          owner.set(pressed, action.id);
        }
        map[action.id] = chord;
        resolved[action.id] = pressed;
      }
      return { map, resolved, conflicts };
    }

    /** The chip label for a chord: `Ctrl+Shift+K`, or `⌘⇧K` on a Mac. */
    function formatChord(chord, mac) {
      const canonical = normalizeChord(chord);
      if (!canonical) return "";
      const parts = canonical.split("+");
      const key = parts.pop();
      const labels = { mod: mac ? "⌘" : "Ctrl", ctrl: "Ctrl", alt: mac ? "⌥" : "Alt", shift: mac ? "⇧" : "Shift" };
      return [...parts.map((mod) => labels[mod]), KEYMAP_KEY_LABELS[key] ?? key.toUpperCase()].join(mac ? "" : "+");
    }

    /**
     * The command this keystroke runs, out of the commands this surface handles.
     *
     * `only` is what makes two dispatchers coexist: the panel answers the panel's
     * commands and the clipboard hook answers cut / copy / paste, so a chord that
     * belongs to the other surface is neither claimed nor swallowed here.
     *
     * @param {any} event
     * @param {Record<string, string | null>} map resolved bindings
     * @param {string[]} only the command ids this surface handles
     * @param {boolean} mac
     * @returns {string} the command id, or "" for no match
     */
    function keymapHit(event, map, only, mac) {
      const pressed = resolveChord(chordFromEvent(event, mac), mac);
      if (!pressed) return "";
      for (const id of only) {
        const chord = map?.[id];
        if (chord && resolveChord(chord, mac) === pressed) return id;
      }
      return "";
    }
