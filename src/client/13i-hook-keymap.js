    // ── Panel hook: the keymap ─────────────────────────────────────────────
    /**
     * Answer the keys this surface owns, from the settings document.
     *
     * One listener, one table: the shortcuts used to be five separate effects,
     * each with its own idea of when a field or a dialog owned the keyboard.
     * They now share one rule — a field keeps its keys, an open dialog keeps the
     * keyboard, everything else is looked up in the keymap — and the lookup comes
     * from 快捷键, so rebinding a command changes what the panel answers.
     *
     * The listener is installed once and reads the latest handlers from a ref:
     * the callbacks close over a lot of panel state, and re-subscribing on every
     * render would be churn for no gain.
     *
     * @param {Record<string, (event: any) => void>} handlers command id -> callback
     * @param {{ bindings?: any, mac?: boolean, blocked?: () => boolean }} options
     */
    function useKeymap(handlers, options) {
      const latest = useRef(null);
      latest.current = {
        handlers,
        bindings: options?.bindings ?? null,
        mac: options?.mac === true,
        blocked: typeof options?.blocked === "function" ? options.blocked : null,
      };
      useEffect(() => {
        const onKey = (event) => {
          const current = latest.current;
          if (!current) return;
          // A dialog owns the keyboard while it is open: Escape dismisses it, and
          // F2 / Ctrl+Z belong to the field inside it, not to the list behind.
          if (current.blocked && current.blocked()) return;
          const element = event.target;
          const typing =
            element &&
            (element.tagName === "INPUT" || element.tagName === "TEXTAREA" || element.isContentEditable);
          if (typing) return;
          const ids = [];
          for (const id of Object.keys(current.handlers)) {
            if (typeof current.handlers[id] === "function") ids.push(id);
          }
          const hit = keymapHit(event, current.bindings?.map, ids, current.mac);
          if (!hit) return;
          // Claimed before the callback runs: the browser's own meaning of the
          // chord (Ctrl+N opens a window, Ctrl+E focuses the address bar) must
          // not happen as well.
          event.preventDefault();
          current.handlers[hit](event);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, []);
    }

    /**
     * What one press means while the settings recorder is waiting.
     *
     * No key cancels: Escape is a chord like any other (关闭面板, by default), so
     * the recorder has to be able to take it — leaving recording is the 取消
     * button's job, not a keystroke's. Delete or Backspace unbinds, a modifier
     * pressed on its own is ignored, and any other chord is the answer.
     *
     * @param {any} event
     * @param {boolean} mac
     * @returns {{ ignore?: boolean, chord?: string | null }}
     */
    function keymapRecord(event, mac) {
      const raw = event?.key;
      const bare = !event?.ctrlKey && !event?.metaKey && !event?.altKey && !event?.shiftKey;
      if ((raw === "Backspace" || raw === "Delete") && bare) return { chord: null };
      const chord = chordFromEvent(event, mac);
      if (!chord || !isBindableChord(chord)) return { ignore: true };
      return { chord };
    }
