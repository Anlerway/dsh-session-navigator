    // ── Related search results: every prompt/response hit inside the hovered session ──
    // The right-hand card stack is driven solely by DSH's within-session search over the official
    // index. Hovering a session result asks for that session's hits for the current needle; moving
    // across the gap keeps the stack alive, and choosing a hit opens the same session at its match.
    const SIDEBAR_RELATED_SHOW_DELAY_MS = 140;
    const SIDEBAR_RELATED_HIDE_GRACE_MS = 260;
    const SIDEBAR_RELATED_RETRY_MS = 700;
    const SIDEBAR_RELATED_WIDTH = 380;
    const SIDEBAR_RELATED_MAX_HEIGHT = 440;

    /** The real session id carried by a search result, including a shortcut to a session. */
    function sidebarSearchResultSessionId(result) {
      if (!result || typeof result !== 'object') return '';
      if (result.type === 'session') return typeof result.id === 'string' ? result.id : '';
      if (result.type === 'node' && result.shortcutKind === 'session') {
        return typeof result.targetId === 'string' && result.targetId !== ''
          ? result.targetId
          : typeof result.revealId === 'string' ? result.revealId : '';
      }
      return '';
    }

    /** Project one within-session official match to a jumpable related-result card. */
    function sidebarRelatedResultsOf(payload) {
      const cards = [];
      for (const [index, match] of (Array.isArray(payload?.items) ? payload.items : []).entries()) {
        if (!match || typeof match !== 'object') continue;
        const field = typeof match.field === 'string' ? match.field : '';
        if (field !== 'prompt' && field !== 'response') continue;
        const jump = sidebarJumpPositionOf(match);
        if (!jump) continue;
        const snippet = typeof match.snippet === 'string' ? match.snippet : '';
        const highlights = Array.isArray(match.highlights)
          ? match.highlights.filter((range) => Number.isInteger(range?.start) && Number.isInteger(range?.end) && range.start >= 0 && range.end > range.start && range.end <= snippet.length).map((range) => ({ start: range.start, end: range.end }))
          : [];
        cards.push({ key: field + ':' + String(jump.seq) + ':' + String(index), field, seq: jump.seq, snippet, highlights, jump });
      }
      return cards;
    }

    /** Fixed placement to the right of the hovered result, lifted only to stay inside the viewport. */
    function sidebarRelatedPanelPlacement(rect, size, viewport) {
      const positive = (value, fallback) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
      const width = positive(size?.width, SIDEBAR_RELATED_WIDTH);
      const height = positive(size?.height, Math.min(SIDEBAR_RELATED_MAX_HEIGHT, positive(viewport?.height, 768) - 16));
      const vw = positive(viewport?.width, 1024);
      const vh = positive(viewport?.height, 768);
      const margin = 8;
      const gap = 10;
      const usable = rect && [rect.left, rect.right, rect.top, rect.bottom].every((value) => typeof value === 'number' && Number.isFinite(value));
      let left = usable ? rect.right + gap : margin;
      if (left + width + margin > vw) left = vw - width - margin;
      left = Math.max(margin, Math.min(left, Math.max(margin, vw - width - margin)));
      const top = usable ? Math.max(margin, Math.min(rect.top, Math.max(margin, vh - height - margin))) : margin;
      return { left: Math.round(left), top: Math.round(top) };
    }

    /** Current layout viewport; the fallback also serves non-browser rendering. */
    function sidebarRelatedViewport() {
      return typeof window !== 'undefined'
        ? { width: window.innerWidth || 1024, height: window.innerHeight || 768 }
        : { width: 1024, height: 768 };
    }

    /** The rendered panel height, rounded up so clamping never clips its bottom edge. */
    function sidebarRelatedMeasuredHeight(node) {
      const raw = typeof node?.getBoundingClientRect === 'function' ? node.getBoundingClientRect().height : 0;
      return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : 0;
    }

    /** Presentational stack: loading, partial-index, empty and failed states all keep the hover surface. */
    function SidebarRelatedPanelView(props) {
      const status = props?.status ?? 'loading';
      const items = Array.isArray(props?.items) ? props.items : [];
      const query = String(props?.query ?? '');
      const viewport = props?.viewport ?? sidebarRelatedViewport();
      // Reserve only the height the panel actually renders. Before its first measurement use the
      // stylesheet's upper bound; a short stack must not be parked as high as a full-height one.
      const measured = typeof props?.panelHeight === 'number' && Number.isFinite(props.panelHeight) && props.panelHeight > 0 ? props.panelHeight : 0;
      const height = measured > 0 ? Math.min(measured, SIDEBAR_RELATED_MAX_HEIGHT) : Math.min(SIDEBAR_RELATED_MAX_HEIGHT, viewport.height - 16);
      const place = sidebarRelatedPanelPlacement(props?.anchor ?? null, { width: SIDEBAR_RELATED_WIDTH, height }, viewport);
      const retry = typeof props?.onRetry === 'function'
        ? h('button', { type: 'button', className: 'se-sbrelated-retry', onClick: props.onRetry }, T('common.retry'))
        : null;
      const cards = items.length === 0 ? null : h('div', { className: 'se-sbrelated-list' },
        items.map((card) => h('button', {
          key: card.key,
          type: 'button',
          className: 'se-sbrelated-card',
          'data-se-related-field': card.field,
          onClick: () => props?.onActivate?.(card),
        },
          h('span', { className: 'se-sbrelated-card-head' },
            h('span', { className: 'se-sbrelated-card-source' }, T(card.field === 'prompt' ? 'sidebar.relatedPrompt' : 'sidebar.relatedResponse'))),
          h('span', { className: 'se-sbrelated-card-snippet' }, sidebarHighlightedSnippet(card.snippet, card.highlights, card.field)))));
      let footer = null;
      if (status === 'loading' || (status === 'partial' && items.length === 0)) {
        footer = h('div', { className: 'se-sbrelated-state is-loading', role: 'status' },
          h('span', { className: 'se-sbrelated-loadingdot', 'aria-hidden': 'true' }),
          T('sidebar.searchingSessions'));
      } else if (status === 'partial') {
        footer = h('div', { className: 'se-sbrelated-state is-partial', role: 'status' }, T('sidebar.indexingOfficialContent'));
      } else if (status === 'error') {
        footer = h('div', { className: 'se-sbrelated-state is-error', role: 'status' },
          h('span', null, T('sidebar.relatedUnavailable')), retry);
      } else if (items.length === 0) {
        footer = h('div', { className: 'se-sbrelated-state is-empty' }, T('sidebar.relatedEmpty'));
      } else if (props?.hasMore === true) {
        footer = h('div', { className: 'se-sbrelated-state is-more' }, T('sidebar.relatedMore'));
      }
      return portal(h('div', {
        ref: typeof props?.panelRef === 'function' ? props.panelRef : undefined,
        className: 'se-sbrelated-panel',
        style: { left: place.left + 'px', top: place.top + 'px', width: SIDEBAR_RELATED_WIDTH + 'px' },
        role: 'region',
        'aria-label': T('sidebar.relatedResults'),
        'data-se-related-session': String(props?.sessionId ?? ''),
        onPointerEnter: props?.onPointerEnter,
        onPointerLeave: props?.onPointerLeave,
      },
        h('div', { className: 'se-sbrelated-head' },
          h('span', { className: 'se-sbrelated-title' }, T('sidebar.relatedResults')),
          items.length === 0 ? null : h('span', { className: 'se-sbrelated-count' }, String(items.length))),
        cards,
        footer));
    }

    /** Fetch (and while DSH is still indexing, softly poll) the hovered session's related hits. */
    function SidebarRelatedResults(props) {
      const { sessionId, query } = props;
      const [attempt, setAttempt] = useState(0);
      const [state, setState] = useState({ status: 'loading', items: [], complete: false, hasMore: false });
      const [measuredHeight, setMeasuredHeight] = useState(0);
      const [viewport, setViewport] = useState(sidebarRelatedViewport);
      const panelRef = useRef(null);
      // A fresh ref callback runs after every commit, so new cards, footers and notices are
      // measured again. Unlike a ResizeObserver this never watches the host sidebar's layout.
      const measurePanel = (node) => {
        if (node) panelRef.current = node;
        const next = sidebarRelatedMeasuredHeight(node);
        if (next > 0) setMeasuredHeight((previous) => previous === next ? previous : next);
      };
      useEffect(() => {
        if (typeof window === 'undefined') return undefined;
        const update = () => {
          const next = sidebarRelatedViewport();
          setViewport((previous) => previous.width === next.width && previous.height === next.height ? previous : next);
          const height = sidebarRelatedMeasuredHeight(panelRef.current);
          if (height > 0) setMeasuredHeight((previous) => previous === height ? previous : height);
        };
        window.addEventListener('resize', update);
        return () => window.removeEventListener('resize', update);
      }, []);
      useEffect(() => {
        let cancelled = false;
        let timer = 0;
        setState({ status: 'loading', items: [], complete: false, hasMore: false });
        const run = async () => {
          try {
            const data = await apiGet('/search/session?sessionId=' + encodeURIComponent(sessionId) + '&q=' + encodeURIComponent(query));
            if (cancelled) return;
            const items = sidebarRelatedResultsOf(data);
            const complete = data?.complete === true;
            setState({ status: complete ? 'ready' : 'partial', items, complete, hasMore: data?.hasMore === true });
            // The within-session service has no progress channel: complete=false means partial
            // results while the official index is catching up, so keep this panel current.
            if (!complete) timer = setTimeout(() => void run(), SIDEBAR_RELATED_RETRY_MS);
          } catch {
            if (cancelled) return;
            setState((previous) => ({ status: 'error', items: previous.items, complete: previous.complete, hasMore: previous.hasMore }));
          }
        };
        void run();
        return () => {
          cancelled = true;
          clearTimeout(timer);
        };
      }, [sessionId, query, attempt]);
      return h(SidebarRelatedPanelView, {
        ...state,
        sessionId,
        query,
        anchor: props.anchor,
        viewport,
        panelHeight: measuredHeight > 0 ? measuredHeight : undefined,
        panelRef: measurePanel,
        onPointerEnter: props.onPointerEnter,
        onPointerLeave: props.onPointerLeave,
        onActivate: props.onActivate,
        onRetry: () => setAttempt((value) => value + 1),
      });
    }
