    // ── tree memory: which branches are unfolded ─────────────────────────────
    // The host settings document owns the durable list (shell.sidebar.expanded), not localStorage: a
    // fresh DSH port partitions localStorage, so it would forget every visit. This small store is the
    // live copy shared by remounts in one page: a saved branch paints on the very next mount while
    // closing/reopening the sidebar, and writes are serialised so a burst of clicks lands in order.
    const SIDEBAR_EXPANDED_LIMIT = 256;
    const SIDEBAR_EXPANDED_ID_LIMIT = 200;

    /** The same bounded, de-duplicated string list as domain/settings.js; malformed entries are ignored. */
    function seNormalizeSidebarExpanded(value) {
      if (!Array.isArray(value)) return [];
      const out = [];
      const seen = new Set();
      for (const raw of value) {
        if (typeof raw !== "string" || raw.length === 0 || raw.length > SIDEBAR_EXPANDED_ID_LIMIT) continue;
        if (raw.trim() !== raw || seen.has(raw)) continue;
        seen.add(raw);
        out.push(raw);
        if (out.length >= SIDEBAR_EXPANDED_LIMIT) break;
      }
      return out;
    }

    const sidebarExpansion = {
      // The root is the tree's permanent frame, never a remembered choice. Everything else is user state.
      ids: [FIXED.root],
      hydrated: false,
      hydrating: null,
      generation: 0,
      dirty: false,
      saving: false,
      lastError: "",
      listeners: new Set(),
      errorListeners: new Set(),

      normalized(value) {
        const rest = seNormalizeSidebarExpanded(value).filter((id) => id !== FIXED.root);
        return [FIXED.root, ...rest].slice(0, SIDEBAR_EXPANDED_LIMIT);
      },
      snapshot() {
        return new Set(this.ids);
      },
      announce() {
        for (const listener of this.listeners) listener(new Set(this.ids));
      },
      /** Apply one user gesture to the live set, repaint immediately, then persist its whole snapshot. */
      change(mutator) {
        const draft = this.snapshot();
        const proposed = mutator(draft);
        const next = this.normalized(proposed === undefined ? [...draft] : [...proposed]);
        if (next.length === this.ids.length && next.every((id, index) => id === this.ids[index])) return;
        this.ids = next;
        this.generation += 1;
        this.dirty = true;
        this.announce();
        void this.flush();
      },
      /** Read the host record once per page; a click made while this is in flight wins over its answer. */
      async hydrate() {
        if (this.hydrated) return;
        if (this.hydrating) return this.hydrating;
        this.hydrating = (async () => {
          const started = this.generation;
          try {
            const payload = await apiGet("/settings");
            if (this.generation !== started || this.dirty) return;
            this.ids = this.normalized(payload?.settings?.shell?.sidebar?.expanded);
            this.generation += 1;
            this.hydrated = true;
            this.announce();
          } catch {
            // Keep the in-memory branches; a later mount may retry the read when the host is back.
          }
        })();
        try {
          await this.hydrating;
        } finally {
          this.hydrating = null;
        }
      },
      /** One PUT at a time. A gesture during a write marks the newer snapshot next, never races it. */
      async flush() {
        if (this.saving) return;
        this.saving = true;
        try {
          while (this.dirty) {
            const version = this.generation;
            const expanded = [...this.ids];
            try {
              // A complete list, not a merge: collapsing a branch removes it server-side too. ifMatch is
              // deliberately omitted because this preference cannot overwrite unrelated settings fields;
              // keepalive lets this small write finish when the click also closes the panel or the tab.
              await apiSend("PUT", "/settings", { shell: { sidebar: { expanded } } }, { ifMatch: false, keepalive: true });
              if (this.generation === version) {
                this.dirty = false;
                if (this.lastError) {
                  this.lastError = "";
                  // A retry can run after the tree remounted: withdraw the warning it restored on mount.
                  for (const listener of this.errorListeners) listener("");
                }
              }
            } catch (error) {
              if (this.generation === version) {
                this.lastError = String(error?.message ?? error);
                for (const listener of this.errorListeners) listener(this.lastError);
                break;
              }
              // A newer gesture arrived during the failed write: its snapshot is the one worth retrying.
            }
          }
        } finally {
          this.saving = false;
        }
      },
      retry() {
        if (this.dirty && !this.saving) void this.flush();
      },
    };
