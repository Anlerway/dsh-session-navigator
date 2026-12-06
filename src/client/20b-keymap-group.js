    // ── 快捷键 group ───────────────────────────────────────────────────────
    // One row per command, one chip per row. The chip is the whole editor: press
    // it, press the keys, done — no dialog, because a shortcut is a keystroke and
    // a dialog in between only makes the user wonder whether the modifier they
    // are already holding counts.
    //
    // The rows are drawn from the *resolved* map, not from the overrides, so a
    // command that was never touched shows the build's own chord: the page has to
    // answer "what does this key do now", and only the resolved map knows that.
    //
    // The two groups fold. Twelve rows with a chip each is a wall of chrome in a
    // settings page; a heading that answers a click shows one kind of command at
    // a time and leaves the other one line tall.
    const KEYMAP_GROUP_LABEL = {
      panel: "setKeysGroupPanel",
      action: "setKeysGroupAction",
    };

    const KEYMAP_ACTION_LABEL = {
      "panel.open": "setKeysActPanelOpen",
      "panel.close": "setKeysActPanelClose",
      "panel.search": "setKeysActPanelSearch",
      "session.new": "setKeysActSessionNew",
      "session.rename": "setKeysActSessionRename",
      "session.detach": "setKeysActSessionDetach",
      "session.undo": "setKeysActSessionUndo",
      "list.selectAll": "setKeysActListSelectAll",
      "list.cut": "setKeysActListCut",
      "list.copy": "setKeysActListCopy",
      "list.paste": "setKeysActListPaste",
      "folder.new": "setKeysActFolderNew",
    };

    /** A modifier on its own opens a chord; it is not an answer yet. */
    function isModifierOnly(event) {
      const key = String(event?.key ?? "");
      return key === "Shift" || key === "Control" || key === "Alt" || key === "Meta" || key === "OS";
    }

    /** What the platform called the press, spelled the way the event reported it. */
    function pressName(event) {
      // A space is a character, not a name; the code is what to print for it.
      const key = String(event?.key ?? "").trim();
      const code = String(event?.code ?? "");
      return key && code ? key + " / " + code : key || code;
    }

    /** A command's name, or its id when the page has no label for it yet. */
    function keymapActionLabel(t, action) {
      const id = String(action?.id ?? "");
      const key = KEYMAP_ACTION_LABEL[id];
      return key ? t(key) : id;
    }

    function KeymapGroup({ t, bindings, saving, onSave }) {
      const mac = keymapIsMac();
      // Re-resolved on every render instead of memoised: the map is 12 entries and
      // the page re-renders when the document does, which is exactly when the
      // answer changes.
      const view = keymapBindings(bindings, mac);
      const [recording, setRecording] = useState("");
      // A press the platform swallowed (Win+K on Windows, Alt+Tab everywhere) is
      // not a chord this app can ever see at runtime, so it must not be stored.
      // It used to be dropped in silence, which the user read as "adding a
      // shortcut does nothing"; the flag makes the recorder say so and stay open.
      const [refused, setRefused] = useState(false);
      // Which press it was, in the platform's own spelling: "Process / KeyE" says
      // the input method ate a key the chord reader had to rebuild from code.
      const [refusedRaw, setRefusedRaw] = useState("");
      const [openGroups, setOpenGroups] = useState([]);
      const ownerOf = {};
      for (const conflict of view.conflicts ?? []) ownerOf[conflict.id] = conflict.owner;
      const dirty = Object.keys(bindings ?? {}).length > 0;

      const toggleGroup = (group) => {
        setRecording("");
        setRefused(false);
        setOpenGroups((current) =>
          current.indexOf(group) < 0 ? [...current, group] : current.filter((id) => id !== group),
        );
      };

      // While a row is recording, this listener owns the keyboard — capture phase,
      // so a key that some other listener would claim (Escape closing the page,
      // Tab moving focus) is recorded or refused here first.
      useEffect(() => {
        if (!recording) return undefined;
        // A press the keydown already answered must not be answered twice, once
        // from its release; the flag clears on that release.
        let tookDown = false;
        // One answer, two possible carriers: the keydown normally, the keyup when
        // something upstream ate the press (see onUp).
        const apply = (outcome) => {
          setRefused(false);
          setRefusedRaw("");
          const next = { ...(bindings && typeof bindings === "object" ? bindings : {}) };
          // 抢键: the chord just pressed belongs to this command from now on, and
          // whatever held it is unbound in the same document. Catalog order used
          // to give the keystroke back to the earlier command for ever, so
          // rebinding 重命名 to Ctrl+E appeared to do nothing at all.
          const pressed = outcome.chord === null ? null : resolveChord(outcome.chord, mac);
          if (pressed) {
            for (const action of KEYMAP_ACTIONS) {
              if (action.id === recording) continue;
              const held = view.map[action.id];
              if (held && resolveChord(held, mac) === pressed) next[action.id] = null;
            }
          }
          // null is "no shortcut", and it has to survive the round trip: the
          // document stores the intent, not the absence of a row.
          next[recording] = outcome.chord === null ? null : outcome.chord;
          setRecording("");
          onSave(next);
        };
        const onKey = (event) => {
          // A modifier on its own is how a chord starts, not an answer: staying
          // quiet here keeps Ctrl (then K) from flashing the refusal message.
          if (isModifierOnly(event)) return;
          const outcome = keymapRecord(event, mac);
          if (outcome.ignore) {
            // The press is going to be refused on screen, so the details that
            // explain it go to the console: a report of "the recorder does not
            // take my key" is unanswerable without the raw spelling.
            console.warn(
              "session-navigator: shortcut refused",
              event.key,
              event.code,
              "ctrl=" + event.ctrlKey,
              "alt=" + event.altKey,
              "shift=" + event.shiftKey,
              "meta=" + event.metaKey,
            );
            setRefusedRaw(pressName(event));
            setRefused(true);
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          tookDown = true;
          apply(outcome);
        };
        // Some shells take a press before the page ever sees it: an input method
        // owns Ctrl+Shift (its own Chinese/English switch on Windows), the OS owns
        // Alt+Space and Win+key, the browser owns Ctrl+W. The release still arrives
        // with the modifiers still down, so the chord is read from the keyup rather
        // than the recorder looking dead on exactly the combos people try first.
        const onUp = (event) => {
          if (tookDown) {
            tookDown = false;
            return;
          }
          if (isModifierOnly(event)) return;
          const outcome = keymapRecord(event, mac);
          // A release only ever confirms a chord: Delete means "unbind" on the way
          // down, not on the way up.
          if (outcome.ignore || !outcome.chord) return;
          event.preventDefault();
          event.stopPropagation();
          apply(outcome);
        };
        window.addEventListener("keydown", onKey, true);
        window.addEventListener("keyup", onUp, true);
        return () => {
          window.removeEventListener("keydown", onKey, true);
          window.removeEventListener("keyup", onUp, true);
        };
      }, [recording, bindings, mac, onSave]);

      const refusedText = refusedRaw ? t("setKeysRejected") + " (" + refusedRaw + ")" : t("setKeysRejected");

      const chip = (action) => {
        const chord = view.map[action.id];
        const isRecording = recording === action.id;
        const owner = ownerOf[action.id];
        const label = isRecording ? t("setKeysRec") : chord ? formatChord(chord, mac) : t("setKeysUnbound");
        const hint = isRecording && refused
          ? refusedText
          : owner
            ? t("setKeysConflict", [keymapActionLabel(t, { id: owner })])
            : isRecording
              ? t("setKeysRecHint")
              : t("setKeysChipHint");
        return h("button", {
          key: action.id,
          type: "button",
          className: "se-key-chip" + (isRecording ? " rec" : "") + (chord ? "" : " off"),
          title: hint,
          "aria-label": keymapActionLabel(t, action) + " " + label,
          disabled: saving === true,
          onClick: () => {
            setRefused(false);
            setRefusedRaw("");
            setRecording(isRecording ? "" : action.id);
          },
        }, label);
      };

      // Leaving recording is a button, not Escape: Escape is 关闭面板 by default
      // and has to stay recordable, so no keystroke can mean "give up".
      const cancelBtn = (action) => h("button", {
        key: action.id + "-cancel",
        type: "button",
        className: "se-key-cancel",
        title: t("setKeysCancelHint"),
        onClick: () => {
          setRecording("");
          setRefused(false);
          setRefusedRaw("");
        },
      }, t("setKeysCancel"));

      const rowFor = (action) => {
        const isRecording = recording === action.id;
        const owner = ownerOf[action.id];
        return h(
          SetRow,
          {
            key: action.id,
            label: keymapActionLabel(t, action),
            hint: owner ? t("setKeysConflict", [keymapActionLabel(t, { id: owner })]) : undefined,
          },
          isRecording
            ? h(React.Fragment, null,
                h("span", { className: "se-key-actions" }, chip(action), cancelBtn(action)),
                refused ? h("span", { className: "se-key-refused" }, refusedText) : null)
            : chip(action),
        );
      };

      const rowsOf = (group) => KEYMAP_ACTIONS.filter((action) => action.group === group).map(rowFor);

      const headOf = (group) => {
        const open = openGroups.indexOf(group) >= 0;
        const count = KEYMAP_ACTIONS.filter((action) => action.group === group).length;
        return h(
          "button",
          {
            key: group + "-head",
            type: "button",
            className: "se-key-head" + (open ? " is-open" : ""),
            "aria-expanded": open,
            onClick: () => toggleGroup(group),
          },
          h("span", { className: "se-key-caret" }, open ? "▾" : "▸"),
          h("span", { className: "se-key-name" }, t(KEYMAP_GROUP_LABEL[group])),
          h("span", { className: "se-key-count" }, String(count)),
        );
      };

      return h(
        "div",
        { className: "se-set-grp" },
        h("div", { className: "se-set-h" }, t("setGroupKeys")),
        h(
          "div",
          { className: "se-key-blocks" },
          KEYMAP_GROUPS.map((group) =>
            h(
              "div",
              { key: group, className: "se-key-card" + (openGroups.indexOf(group) >= 0 ? " is-open" : "") },
              headOf(group),
              openGroups.indexOf(group) >= 0 ? rowsOf(group) : null,
            ),
          ),
        ),
        h(
          "div",
          { className: "se-set-row" },
          h(
            "div",
            { className: "se-set-main" },
            h("div", { className: "se-set-lbl" }, t("setKeysReset")),
            h("div", { className: "se-set-hint" }, t("setKeysResetHint")),
          ),
          h(
            "button",
            {
              type: "button",
              className: "se-set-chip",
              disabled: saving === true || !dirty,
              onClick: () => {
                setRecording("");
                setRefused(false);
                // {} is the whole reset: the document keeps no per-key undo, so
                // "back to the build's keys" is the empty override map.
                onSave({});
              },
            },
            t("setKeysResetBtn"),
          ),
        ),
      );
    }
