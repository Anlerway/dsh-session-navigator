    // ── Panel hook: the keymap ─────────────────────────────────────────────
    // One listener answers the keys this surface owns: a field keeps its keys and an open dialog owns
    // the keyboard, everything else is looked up in the keymap from the settings page. Mounted once.

    /** @param {Record<string, (event: any) => void>} handlers command id -> callback
     * @param {{ bindings?: any, mac?: boolean, blocked?: () => boolean }} options */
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
          // Claimed before the callback runs: the browser also reads Ctrl+N as "new window" and
          // Ctrl+E as "focus the address bar", and that must not happen on top of the command.
          event.preventDefault();
          current.handlers[hit](event);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, []);
    }

    /** What one press means while the recorder waits: Delete/Backspace unbind, a bare modifier is
     * ignored, anything else is the answer; no key cancels — Escape is a recordable chord too, so
     * leaving recording stays a button.
     * @param {any} event
     * @param {boolean} mac
     * @returns {{ ignore?: boolean, chord?: string | null }} */
    function keymapRecord(event, mac) {
      const raw = event?.key;
      const bare = !event?.ctrlKey && !event?.metaKey && !event?.altKey && !event?.shiftKey;
      if ((raw === "Backspace" || raw === "Delete") && bare) return { chord: null };
      const chord = chordFromEvent(event, mac);
      if (!chord || !isBindableChord(chord)) return { ignore: true };
      return { chord };
    }
