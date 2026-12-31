
    // Search results carry the official durable event position. The chat UI has no public "scroll to
    // seq" service, so follow the same route as its turn navigator: retain the borrowed session
    // binding, load history through the seq, resolve the displayed row, then scroll to it directly.
    // Indexed prompt/response rows never live inside a folded process, so jumping never expands one.
    const SIDEBAR_JUMP_HIGHLIGHT = "data-se-jump-highlight";

    /** Accept only positions the official index can actually point at. */
    function sidebarJumpPositionOf(value) {
      const match = value && typeof value.match === "object" && value.match !== null ? value.match : value;
      const field = typeof match?.field === "string" ? match.field : "";
      const seq = match?.seq;
      if ((field !== "prompt" && field !== "response") || !Number.isSafeInteger(seq) || seq < 0 || Object.is(seq, -0)) return null;
      return { seq, field };
    }

    /** The stable chat node key for an indexed message, or empty when that event has no displayed row. */
    function sidebarJumpNodeKey(event, field) {
      if (!event || typeof event !== "object") return "";
      const data = event.data && typeof event.data === "object" ? event.data : null;
      if (!data) return "";
      if (field === "prompt" && event.type === "user/message") {
        const append = event.surfaceOp === undefined || event.surfaceOp === "append";
        if (!append || data.source?.kind === "compact-checkpoint") return "";
        const id = data.id;
        if ((typeof id === "string" && id !== "") || (typeof id === "number" && Number.isFinite(id))) return "13:input-message" + String(id);
        return "";
      }
      if (field === "response" && event.type === "assistant/message" && event.surfaceOp === "append") {
        if (Number.isSafeInteger(data.turn) && data.turn >= 0 && Number.isSafeInteger(data.step) && data.step >= 0) {
          return "14:assistant-step" + data.turn + ":" + data.step;
        }
      }
      return "";
    }

    /** Look up the exact durable seq in the borrowed session's loaded history. */
    function sidebarJumpLookupOf(binding, position) {
      let snapshot = null;
      try {
        snapshot = binding?.eventSource?.getSnapshot?.() ?? null;
      } catch {
        return { found: false, key: "" };
      }
      const entries = Array.isArray(snapshot?.entries) ? snapshot.entries : [];
      for (const entry of entries) {
        if (entry?.type !== "event" || entry.event?.seq !== position.seq) continue;
        return { found: true, key: sidebarJumpNodeKey(entry.event, position.field) };
      }
      return { found: false, key: "" };
    }

    function sidebarJumpBindingOf(service, sessionId) {
      try {
        if (typeof service?.binding !== "function") return null;
        const binding = service.binding(sessionId);
        return binding && typeof binding === "object" ? binding : null;
      } catch {
        return null;
      }
    }

    function sidebarJumpWait(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function sidebarJumpOwnerOf(node) {
      let cursor = node;
      while (cursor) {
        if (typeof cursor.getAttribute === "function") {
          const owner = cursor.getAttribute("data-conversation-session");
          if (owner !== null) return owner;
        }
        cursor = cursor.parentElement ?? null;
      }
      return null;
    }

    function sidebarJumpFindNode(document, key, sessionId, field) {
      let nodes;
      try {
        nodes = document.querySelectorAll("[data-chat-node-key]");
      } catch {
        return null;
      }
      if (!nodes) return null;
      for (const node of Array.from(nodes)) {
        if (node?.getAttribute?.("data-chat-node-key") !== key) continue;
        // One assistant-step node renders two rows with the same node key: reasoning inside
        // the folded process and the answer outside it. Only the answer row is a response target.
        // Never fall back to reasoning, whose hidden container would have to be expanded first.
        if (field === "response" && node.getAttribute("data-chat-group-part") !== "response") continue;
        // Node keys are only unique within a conversation. The official conversation body names
        // its session, so during a switch never scroll the same key in the conversation leaving.
        const owner = sidebarJumpOwnerOf(node);
        if (owner !== null && owner !== sessionId) continue;
        return node;
      }
      return null;
    }

    function sidebarJumpReveal(document, key, options) {
      const target = sidebarJumpFindNode(document, key, options.sessionId, options.field);
      if (!target || typeof target.scrollIntoView !== "function") return false;
      try {
        target.scrollIntoView({ block: "center", inline: "nearest" });
        target.setAttribute(SIDEBAR_JUMP_HIGHLIGHT, "1");
      } catch {
        return false;
      }
      const clear = () => {
        try {
          target.removeAttribute(SIDEBAR_JUMP_HIGHLIGHT);
        } catch {
          // The row was unmounted while the highlight was fading.
        }
      };
      const timer = setTimeout(clear, options.highlightMs);
      if (timer && typeof timer.unref === "function") timer.unref();
      return true;
    }

    /**
     * Bring an official content hit into view. Opening the session stays synchronous; this only
     * observes its borrowed binding, asks the public session loader for history, and highlights a
     * visible row. False means the caller may still leave the session open and report the miss.
     */
    async function sidebarJumpToMatch(options = {}) {
      const position = sidebarJumpPositionOf(options.position);
      const service = options.service;
      const sessionId = typeof options.sessionId === "string" ? options.sessionId : "";
      const document = options.document ?? (typeof globalThis.document !== "undefined" ? globalThis.document : null);
      let bindable = false;
      try {
        bindable = typeof service?.binding === "function";
      } catch {
        bindable = false;
      }
      if (!position || sessionId === "" || !bindable || typeof document?.querySelectorAll !== "function") return false;
      const stillCurrent = () => {
        if (typeof options.isCurrent !== "function") return true;
        try {
          return Boolean(options.isCurrent());
        } catch {
          return false;
        }
      };
      const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs >= 0 ? options.timeoutMs : 30000;
      const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? options.pollMs : 50;
      const highlightMs = Number.isFinite(options.highlightMs) && options.highlightMs >= 0 ? options.highlightMs : 1800;
      const deadline = Date.now() + timeoutMs;
      const alive = () => stillCurrent();
      let requestedSession = null;
      while (alive()) {
        const binding = sidebarJumpBindingOf(service, sessionId);
        if (binding) {
          const lookup = sidebarJumpLookupOf(binding, position);
          if (lookup.found) {
            if (lookup.key === "") return false;
            return sidebarJumpReveal(document, lookup.key, { alive, deadline, pollMs, highlightMs, sessionId, field: position.field });
          }
          // The binding can be borrowed before its first history page lands. loadThrough is the
          // same public loader behind the chat's own jump-to-turn, including its retry contract.
          if (requestedSession !== binding.session) {
            let snapshot = null;
            try {
              snapshot = binding.session?.getSnapshot?.() ?? null;
            } catch {
              snapshot = null;
            }
            if (snapshot?.openState === "error" || snapshot?.historyLoadStatus === "error") return false;
            if (snapshot?.openState === "open" && snapshot?.hasMore === false) return false;
            if (snapshot?.openState === "open" && snapshot.loadingOlder !== true && typeof binding.session.loadThrough === "function") {
              const session = binding.session;
              requestedSession = session;
              let pending;
              try {
                pending = session.loadThrough(position.seq);
              } catch {
                return false;
              }
              if (pending && typeof pending.then === "function") {
                const release = () => {
                  if (requestedSession === session) requestedSession = null;
                };
                pending.then(release, release);
              } else {
                requestedSession = null;
              }
            }
          }
        }
        if (!alive()) return false;
        if (Date.now() >= deadline) return false;
        await sidebarJumpWait(pollMs);
      }
      return false;
    }
