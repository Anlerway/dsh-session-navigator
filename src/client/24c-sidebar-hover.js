    // ── sidebar hover preview ────────────────────────────────────────────────────────────────
    // DSH's own workspace and session rows show a compact dark preview after the pointer rests
    // on them. Those rows unmount with the native browser, so the swapped tree renders the same
    // card itself: 800 ms first dwell, immediate hand-off between warm rows, a 200 ms grace to
    // cross the gap onto the card, and click / Enter / Space to copy the title or directory.
    // Everything is portalled out of the scrolling rows; overflow cannot clip the card.
    const SE_SIDEBAR_HOVER_WIDTH = 244;
    const SE_SIDEBAR_HOVER_GAP = 8;
    const SE_SIDEBAR_HOVER_MARGIN = 8;
    const seSidebarUseLayout = React.useLayoutEffect ?? useEffect;

    /** What the session row already knows, kept as plain data so cards can be built without the host. */
    function sidebarHoverPreviewOfSession(session) {
      if (!session || typeof session.id !== 'string') return null;
      return {
        kind: 'session',
        title: session.displayTitle ?? session.title ?? session.id,
        cwd: typeof session.cwd === 'string' && session.cwd.trim() ? session.cwd : undefined,
        at: activityAtOf(session) || null,
        blank: session.blank === true,
        archived: session.archived === true,
        running: session.running === true,
        dsh: session.dsh ?? null,
      };
    }

    /** Native Workspace rows preview their label, directory and creation instant. */
    function sidebarHoverPreviewOfWorkspace(node, workspace) {
      if (!node || node.kind !== 'workspace' || node.fixed === true || node.shortcut === true) return null;
      const created = typeof workspace?.createdAt === 'string' ? Date.parse(workspace.createdAt) : NaN;
      return {
        kind: 'workspace',
        title: node.name ?? workspace?.title ?? '',
        cwd: workspace?.path ?? node.path ?? '',
        createdAt: Number.isFinite(created) ? created : null,
      };
    }

    /** Shared folder card facts; ordinary folders use their own name, fixed views their label. */
    function sidebarHoverFolderFacts(title, facts) {
      const count = Number(facts?.count);
      const at = Number(facts?.at);
      return {
        kind: 'folder',
        title: typeof title === 'string' ? title : '',
        count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
        at: Number.isFinite(at) && at > 0 ? at : null,
      };
    }

    /**
     * Plugin folders are containers, not directories on disk: they have no cwd to copy and no
     * host-created workspace entry. Their card carries the full name and the two container facts
     * already derived for the row: how many visible sessions live beneath it and the newest activity.
     * Shortcut nodes are references and are described by their target's helper, never as folders.
     */
    function sidebarHoverPreviewOfFolder(node, facts = {}) {
      if (!node || node.kind !== 'folder' || node.fixed === true || node.shortcut === true) return null;
      return sidebarHoverFolderFacts(node.name ?? '', facts);
    }

    /**
     * Fixed views (Favorites, To-dos, Ungrouped, All, Trash, root) are folders too. They have no
     * user-written name, so the caller passes the already-localised label from nodeLabel. A
     * shortcut to one of these views passes the same translated title and the target's facts.
     */
    function sidebarHoverPreviewOfSpecialFolder(node, facts = {}) {
      // A fixed node's kind names its role (favorites, todos, ungrouped, …), not the folder
      // glyph: only its node type and fixed flag say that it is a view folder.
      if (!node || node.type !== 'folder' || node.fixed !== true || node.shortcut === true) return null;
      return sidebarHoverFolderFacts(facts.title, facts);
    }

    /** Effective non-idle signals of one session; pending interaction supersedes its running label. */
    function sidebarHoverSignalsOf(preview) {
      const dsh = preview?.dsh ?? {};
      const archived = preview?.archived === true;
      const pendingKey = { approval: 'presentation.waitingApproval', 'plan-review': 'presentation.planAwaitingReview', question: 'presentation.waitingAnswer' }[dsh.pending];
      const subagents = Number(dsh.subagents);
      const running = typeof dsh.running === 'boolean' ? dsh.running : preview?.running === true;
      const signals = [];
      if (pendingKey) signals.push({ key: 'pending:' + dsh.pending, kind: 'warn', label: T(pendingKey) });
      else if (running) signals.push({ key: 'running', kind: 'run', label: T('presentation.running') });
      if (subagents > 0) signals.push({ key: 'subagents', kind: 'run', label: T('presentation.subagentsRunning', { n: subagents }), subagents });
      if (!archived && dsh.completed === true) signals.push({ key: 'done', kind: 'done', label: T('hover.unread') });
      return signals;
    }

    /** Native StateDot / sessionStatuses order: interaction, live work, subagents, unread, idle. */
    function sidebarHoverStatusesOf(preview) {
      const statuses = sidebarHoverSignalsOf(preview).map(({ kind, label }) => ({ kind, label }));
      if (statuses.length) return statuses;
      return preview?.archived === true ? [] : [{ kind: 'idle', label: T('presentation.idle') }];
    }

    const SIDEBAR_ROLLUP_ORDER = ['pending:approval', 'pending:plan-review', 'pending:question', 'running', 'subagents', 'done'];

    /**
     * Roll up the effective statuses of the visible sessions beneath a workspace or folder.
     * A line's count is the number of sessions reporting it; the subagent line counts
     * the direct subagents instead. Idle and archived sessions contribute nothing.
     */
    function sidebarAggregateStatusesOf(previews) {
      const totals = new Map();
      for (const preview of previews ?? []) {
        for (const signal of sidebarHoverSignalsOf(preview)) {
          const current = totals.get(signal.key);
          if (signal.key === 'subagents') {
            if (current) {
              current.count += 1;
              current.subagents += signal.subagents;
              current.label = T('presentation.subagentsRunning', { n: current.subagents });
            } else {
              totals.set(signal.key, { key: signal.key, kind: signal.kind, label: signal.label, count: 1, subagents: signal.subagents });
            }
          } else if (current) {
            current.count += 1;
          } else {
            totals.set(signal.key, { key: signal.key, kind: signal.kind, label: signal.label, count: 1 });
          }
        }
      }
      return [...totals.values()].sort((a, b) => SIDEBAR_ROLLUP_ORDER.indexOf(a.key) - SIDEBAR_ROLLUP_ORDER.indexOf(b.key));
    }

    /** One icon per container: orange pending first, then green completed, then the running ring. */
    function sidebarRollupKindOf(statuses) {
      if (!Array.isArray(statuses)) return '';
      if (statuses.some((status) => status.kind === 'warn')) return 'warn';
      if (statuses.some((status) => status.kind === 'done')) return 'done';
      if (statuses.some((status) => status.kind === 'run')) return 'run';
      return '';
    }

    function sidebarHoverRelativeTime(at, now) {
      if (!Number.isFinite(at) || at <= 0) return '';
      const minutes = Math.max(0, Math.floor((now - at) / 60000));
      if (minutes < 1) return T('hover.justNow');
      if (minutes < 60) return T('hover.ago', { t: T('hover.minute', { n: minutes }) });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return T('hover.ago', { t: T('hover.hour', { n: hours }) });
      const days = Math.floor(hours / 24);
      if (days < 30) return T('hover.ago', { t: T('hover.day', { n: days }) });
      if (days >= 365) return T('hover.ago', { t: T('hover.year', { n: Math.floor(days / 365) }) });
      return T('hover.ago', { t: T('hover.month', { n: Math.floor(days / 30) }) });
    }

    function sidebarHoverCreatedTime(at) {
      if (!Number.isFinite(at) || at <= 0) return '';
      const date = new Date(at);
      if (Number.isNaN(date.getTime())) return '';
      const pad = (value) => String(value).padStart(2, '0');
      return T('hover.created', { time: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}` });
    }

    const SE_SIDEBAR_SPINNER_PERIOD_MS = 1500;

    // Every running indicator in the tree and the cards shares these three CSS animations. Put
    // them on the document timeline's origin when mounted: they then have the same phase as one
    // another and as DSH's own OngoingLoader (which offsets a later mount by its phase).
    // getAnimations includes the rotor and both clipped arcs on the dot's subtree.
    function alignSidebarSpinner(node) {
      if (!node) return;
      let animations = [];
      if (typeof node.getAnimations === 'function') {
        try { animations = node.getAnimations({ subtree: true }); } catch {}
        for (const animation of animations) {
          try { animation.startTime = 0; } catch {}
        }
        if (animations.length > 0) return;
      }
      // No animation objects (an older engine, or no animations yet): start negative in the cycle.
      // The CSS delay reads this property; when startTime was set above there is no delay at all.
      try {
        const elapsed = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
        node.style.setProperty('--se-sbhover-phase', (-(elapsed % SE_SIDEBAR_SPINNER_PERIOD_MS)) + 'ms');
      } catch {}
    }

    /** The same dot geometry as DSH StateDot: a 6px core in a 10px slot, or its 14px ongoing ring. */
    function sidebarHoverDot(kind) {
      if (kind !== 'run') return h('span', { className: 'se-sbhover-dot is-' + kind, 'aria-hidden': 'true' });
      const clip = (side) => h('span', { className: 'se-sbhover-spinner-clip', 'data-side': side }, h('span', { className: 'se-sbhover-spinner-arc' }));
      return h('span', { ref: alignSidebarSpinner, className: 'se-sbhover-dot is-run', 'data-state': 'ongoing', 'aria-hidden': 'true' },
        h('span', { className: 'se-sbhover-spinner-track' }),
        h('span', { className: 'se-sbhover-spinner-rotor' }, clip('left'), clip('right')));
    }

    /** Pure compact-card placement: beside the row, flipped or stacked when space runs out. */
    function sidebarCompactHoverPosition(rect, height, viewport) {
      const width = SE_SIDEBAR_HOVER_WIDTH;
      const gap = SE_SIDEBAR_HOVER_GAP;
      const margin = SE_SIDEBAR_HOVER_MARGIN;
      const vw = Math.max(0, Number(viewport?.width) || 0);
      const vh = Math.max(0, Number(viewport?.height) || 0);
      const h = Math.max(0, Number(height) || 0);
      const a = { left: Number(rect?.left) || 0, right: Number(rect?.right) || 0, top: Number(rect?.top) || 0, bottom: Number(rect?.bottom) || 0 };
      // Aligned to the row's top; a low column holds the bottom margin instead of overflowing it.
      const alongsideTop = Math.max(margin, Math.min(a.top, vh - margin - h));
      const right = a.right + gap;
      const left = a.left - gap - width;
      if (right + width <= vw - margin) return { left: right, top: alongsideTop, placement: 'right' };
      if (left >= margin) return { left, top: alongsideTop, placement: 'left' };
      const start = Math.max(margin, Math.min(a.left, vw - margin - width));
      if (a.bottom + gap + h <= vh - margin) return { left: start, top: a.bottom + gap, placement: 'below' };
      if (a.top - gap - h >= margin) return { left: start, top: a.top - gap - h, placement: 'above' };
      return { left: Math.max(margin, vw - margin - width), top: Math.max(margin, vh - margin - h), placement: 'held' };
    }

    /** One tree's hover group: after the first preview is shown, neighbouring rows open without another dwell. */
    function createSidebarHoverGroup() {
      let active = null;
      return {
        isWarm() { return active !== null; },
        shown(owner, dismiss) {
          const previous = active;
          active = { owner, dismiss };
          if (previous && previous.owner !== owner) {
            try { previous.dismiss(); } catch { /* an unmounted React root */ }
          }
        },
        release(owner) { if (active?.owner === owner) active = null; },
      };
    }

    /** Timers and state for one row's preview, separate from React so its interaction rules are testable. */
    function createSidebarHoverController(options = {}) {
      const timers = options.timers ?? { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis) };
      const delayMs = options.delayMs ?? 800;
      const graceMs = options.graceMs ?? 200;
      const copiedMs = options.copiedMs ?? 1000;
      const group = options.group ?? null;
      const owner = options.owner ?? {};
      const viewportOf = options.getViewport ?? (() => ({ width: Number(globalThis.window?.innerWidth) || 0, height: Number(globalThis.window?.innerHeight) || 0 }));
      const state = { phase: 'closed', copied: false, left: 0, top: 0, placement: 'right' };
      let openTimer = null, graceTimer = null, copyTimer = null;
      let hovered = false, disabled = Boolean(options.disabled), destroyed = false, writing = false, owned = false;
      let anchorRect = null, cardHeight = 0, minHeight = null, copyEpoch = 0;
      const api = { state, onChange: options.onChange ?? null };
      const emit = () => { if (!destroyed) api.onChange?.(); };
      const clearOpen = () => { if (openTimer !== null) { timers.clearTimeout(openTimer); openTimer = null; } };
      const clearGrace = () => { if (graceTimer !== null) { timers.clearTimeout(graceTimer); graceTimer = null; } };
      const clearCopyTimer = () => { if (copyTimer !== null) { timers.clearTimeout(copyTimer); copyTimer = null; } };
      const releaseGroup = () => { if (owned) { owned = false; group?.release(owner); } };
      const place = () => {
        if (!anchorRect) return false;
        const viewport = viewportOf();
        if (!(viewport.width > 0) || !(viewport.height > 0)) return false;
        const next = sidebarCompactHoverPosition(anchorRect, cardHeight, viewport);
        const changed = next.left !== state.left || next.top !== state.top || next.placement !== state.placement;
        Object.assign(state, next);
        return changed;
      };
      const closeNow = () => {
        clearOpen(); clearGrace(); clearCopyTimer();
        copyEpoch += 1;
        minHeight = null;
        const wasOpen = state.phase === 'open';
        const hadCopied = state.copied;
        state.phase = 'closed'; state.copied = false;
        if (wasOpen) releaseGroup();
        if (wasOpen || hadCopied) emit();
      };
      const armGrace = () => {
        clearGrace();
        graceTimer = timers.setTimeout(() => { graceTimer = null; if (state.phase === 'open') closeNow(); }, graceMs);
      };
      function open() {
        clearOpen();
        if (destroyed || disabled || !hovered || state.phase === 'open') return;
        state.phase = 'open'; state.copied = false; minHeight = null;
        place();
        if (group) { owned = true; group.shown(owner, () => api.dismiss()); }
        emit();
      }
      api.enterAnchor = (event) => {
        if (destroyed || event?.pointerType === 'touch') return;
        if (event?.pointerType === 'mouse') {
          try { if (typeof globalThis.window?.matchMedia === 'function' && !globalThis.window.matchMedia('(any-hover: hover)').matches) return; } catch { /* older webviews */ }
        }
        hovered = true;
        if (disabled) return;
        clearGrace();
        if (state.phase === 'open') return;
        clearOpen();
        try {
          const rect = event?.currentTarget?.getBoundingClientRect?.();
          if (rect) anchorRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
        } catch { /* no layout yet */ }
        if (group?.isWarm()) { open(); return; }
        openTimer = timers.setTimeout(() => { openTimer = null; open(); }, delayMs);
      };
      api.leave = () => { hovered = false; clearOpen(); if (state.phase === 'open') armGrace(); };
      api.enterCard = () => { clearGrace(); };
      api.dismiss = () => { hovered = false; closeNow(); };
      api.dismissFromAnchor = (event, portalNode) => {
        if (portalNode && event?.target && portalNode.contains?.(event.target)) return;
        api.dismiss();
      };
      api.setDisabled = (next) => {
        const value = Boolean(next);
        if (destroyed || value === disabled) return;
        const wasDisabled = disabled;
        disabled = value;
        if (disabled) { clearOpen(); clearGrace(); closeNow(); return; }
        if (wasDisabled && hovered) {
          clearGrace(); clearOpen();
          openTimer = timers.setTimeout(() => { openTimer = null; open(); }, delayMs);
        }
      };
      api.measure = (anchorElement, cardElement) => {
        if (destroyed || state.phase !== 'open') return;
        try {
          const rect = anchorElement?.getBoundingClientRect?.();
          if (rect) anchorRect = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
          const measured = Number(cardElement?.offsetHeight) || 0;
          if (measured > 0) cardHeight = measured;
          if (place()) emit();
        } catch { /* layout unavailable */ }
      };
      api.copy = async (text) => {
        if (destroyed || writing || state.copied || state.phase !== 'open' || text === undefined || text === null) return false;
        writing = true;
        const epoch = copyEpoch;
        let accepted = false;
        try { accepted = Boolean(await (options.writeText ?? copyText)(String(text))); } catch { accepted = false; } finally { writing = false; }
        if (!accepted || destroyed || epoch !== copyEpoch || state.phase !== 'open') return false;
        try { const height = Number(options.cardElement?.()?.offsetHeight) || 0; minHeight = height > 0 ? height : null; } catch { minHeight = null; }
        state.copied = true;
        clearCopyTimer();
        copyTimer = timers.setTimeout(() => { copyTimer = null; minHeight = null; if (state.copied && !destroyed) { state.copied = false; emit(); } }, copiedMs);
        emit();
        return true;
      };
      api.getMinHeight = () => minHeight;
      api.destroy = () => {
        if (destroyed) return;
        destroyed = true; copyEpoch += 1; clearOpen(); clearGrace(); clearCopyTimer(); releaseGroup();
        state.phase = 'closed'; state.copied = false; minHeight = null;
      };
      return api;
    }

    /** The native compact HoverCard around one plugin row. No wrapper box beyond the row's width. */
    function SidebarHoverCard(props) {
      const { preview, now, group, disabled, children } = props;
      const [, rerender] = useState(0);
      const anchorRef = useRef(null);
      const cardRef = useRef(null);
      const controllerRef = useRef(null);
      if (controllerRef.current === null) {
        controllerRef.current = createSidebarHoverController({ group, disabled: Boolean(disabled) || !preview, cardElement: () => cardRef.current });
      }
      const controller = controllerRef.current;
      controller.onChange = () => { rerender((tick) => tick + 1); };
      useEffect(() => () => { controller.destroy(); }, []);
      useEffect(() => { controller.setDisabled(Boolean(disabled) || !preview); }, [disabled, preview]);
      seSidebarUseLayout(() => { if (controller.state.phase === 'open') controller.measure(anchorRef.current, cardRef.current); });
      const open = controller.state.phase === 'open' && Boolean(preview);
      useEffect(() => {
        if (!open || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
        const relayout = () => { controller.measure(anchorRef.current, cardRef.current); };
        window.addEventListener('resize', relayout);
        window.addEventListener('scroll', relayout, true);
        return () => { window.removeEventListener('resize', relayout); window.removeEventListener('scroll', relayout, true); };
      }, [open]);
      if (!preview || !open) {
        return h('span', {
          ref: anchorRef,
          className: 'se-sbhover-anchor',
          onPointerEnter: preview ? (event) => controller.enterAnchor(event) : undefined,
          onPointerLeave: preview ? () => controller.leave() : undefined,
          onPointerDownCapture: preview ? (event) => controller.dismissFromAnchor(event, cardRef.current) : undefined,
          onClickCapture: preview ? (event) => controller.dismissFromAnchor(event, cardRef.current) : undefined,
        }, children);
      }
      const payload = preview.kind === 'session'
        ? (preview.title && !preview.blank ? preview.title : undefined)
        : preview.kind === 'folder' ? (preview.title || undefined) : (preview.cwd || undefined);
      const copyable = payload !== undefined;
      const copied = controller.state.copied;
      const body = [];
      body.push(h('div', { key: 'title', className: 'se-sbhover-title' }, preview.title));
      if (preview.cwd) body.push(h('div', { key: 'path', className: 'se-sbhover-path' }, preview.cwd));
      if (preview.kind === 'session') {
        if (!preview.blank && preview.at) {
          const relative = sidebarHoverRelativeTime(preview.at, Number(now) || Date.now());
          if (relative) body.push(h('div', { key: 'time', className: 'se-sbhover-time' }, relative));
        }
        for (const [index, status] of sidebarHoverStatusesOf(preview).entries()) {
          body.push(h('div', { key: 'status-' + index, className: 'se-sbhover-status' },
            sidebarHoverDot(status.kind),
            h('span', null, status.label)));
        }
        if (preview.archived) {
          body.push(h('div', { key: 'archived', className: 'se-sbhover-status is-archived' },
            h(Icon, { name: 'archive', size: 14 }), h('span', null, T('common.archived'))));
        }
      } else if (preview.kind === 'folder') {
        // The count uses the same archive-filtered figure as the row's trailing (n).
        body.push(h('div', { key: 'count', className: 'se-sbhover-meta' }, T('rows.sessions', { 0: String(preview.count) })));
        if (preview.at) {
          const relative = sidebarHoverRelativeTime(preview.at, Number(now) || Date.now());
          if (relative) body.push(h('div', { key: 'time', className: 'se-sbhover-time' }, relative));
        }
      } else {
        const created = sidebarHoverCreatedTime(preview.createdAt);
        if (created) body.push(h('div', { key: 'time', className: 'se-sbhover-time' }, created));
      }
      if (preview.kind !== 'session') {
        // Containers have no StateDot of their own; list every non-idle status of their visible descendants.
        for (const status of preview.statuses ?? []) {
          const badge = status.count > 1 && status.key !== 'subagents' ? String(status.count) : null;
          body.push(h('div', { key: 'rollup-' + status.key, className: 'se-sbhover-status', 'data-status': status.key },
            sidebarHoverDot(status.kind),
            h('span', { className: 'se-sbhover-status-label' }, status.label),
            badge === null ? null : h('span', { className: 'se-sbhover-status-count' }, badge)));
        }
      }
      const selectionOverlaps = (event) => {
        try {
          const selection = window.getSelection?.();
          if (!selection || selection.isCollapsed) return false;
          for (let index = 0; index < selection.rangeCount; index += 1) {
            if (selection.getRangeAt(index).intersectsNode?.(event.currentTarget)) return true;
          }
        } catch { /* no selection support */ }
        return false;
      };
      const activate = (event) => {
        if (!copyable || selectionOverlaps(event)) return;
        void controller.copy(payload);
      };
      const minHeight = controller.getMinHeight();
      const card = h('div', {
        ref: cardRef,
        className: 'se-sbhover-card' + (copyable ? ' is-copyable' : '') + (copied ? ' is-copied' : ''),
        style: { left: controller.state.left + 'px', top: controller.state.top + 'px', minHeight: copied && minHeight !== null ? minHeight + 'px' : undefined },
        'data-placement': controller.state.placement,
        role: copyable ? 'button' : undefined,
        tabIndex: copyable ? 0 : undefined,
        'aria-label': copyable ? T('common.copy') + ': ' + payload : undefined,
        onClick: copyable ? activate : undefined,
        onKeyDown: copyable ? (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault?.(); void controller.copy(payload); } } : undefined,
        onPointerEnter: () => controller.enterCard(),
        onPointerLeave: () => controller.leave(),
      }, copied ? h('span', { className: 'se-sbhover-copied', 'aria-hidden': 'true' }, T('hover.copied')) : body);
      return h('span', {
        ref: anchorRef,
        className: 'se-sbhover-anchor',
        onPointerEnter: (event) => controller.enterAnchor(event),
        onPointerLeave: () => controller.leave(),
        onPointerDownCapture: (event) => controller.dismissFromAnchor(event, cardRef.current),
        onClickCapture: (event) => controller.dismissFromAnchor(event, cardRef.current),
      }, children,
      copyable ? h('span', { className: 'se-sbhover-live', role: 'status' }, copied ? T('hover.copied') : '') : null,
      portal(card));
    }
