
    // ── Sidebar search: local titles and virtual folders plus official content ──
    // The rail draws one flat result list while searching. These helpers mirror DSH's own
    // result item: a marked title, a readable excerpt with marked matches, or the workspace label.
    const SIDEBAR_SEARCH_DEBOUNCE_MS = 240;
    const SIDEBAR_SEARCH_RETRY_MS = 700;
    const SIDEBAR_SNIPPET_LEAD_CHARS = 16;
    const SIDEBAR_SEARCH_PHRASE_GAP = 3;
    const SIDEBAR_SEARCH_NON_WORD = /^[^\p{L}\p{N}\p{M}_]*$/u;

    /** Title text without a leading Markdown heading, quote, or list marker. */
    function sidebarPlainTitle(title) {
      return String(title ?? '').replace(/^\s*(?:#{1,6}\s+|>\s+|[-*+]\s+)/u, '').trim();
    }

    /** Ascending, non-overlapping ranges matching the whitespace-separated terms of the query. */
    function sidebarQueryRanges(text, query) {
      const source = String(text ?? '');
      const lower = source.toLowerCase();
      if (lower.length !== source.length) return [];
      const found = [];
      const terms = String(query ?? '').replaceAll('"', ' ').toLowerCase().split(/\s+/u);
      for (const term of terms) {
        if (term === '') continue;
        for (let at = lower.indexOf(term); at !== -1; at = lower.indexOf(term, at + 1)) {
          found.push({ start: at, end: at + term.length });
        }
      }
      found.sort((left, right) => left.start - right.start || right.end - left.end);
      const merged = [];
      for (const range of found) {
        const last = merged[merged.length - 1];
        if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
        else merged.push({ start: range.start, end: range.end });
      }
      return merged;
    }

    /** Text and its matched terms in the rail's own highlight element. */
    function sidebarMarkedText(text, ranges) {
      const source = String(text ?? '');
      const parts = [];
      let cursor = 0;
      for (const { start, end } of ranges ?? []) {
        if (start > cursor) parts.push(source.slice(cursor, start));
        parts.push(h('mark', { key: start, className: 'se-sbtree-result-mark' }, source.slice(start, end)));
        cursor = Math.max(cursor, end);
      }
      if (cursor < source.length) parts.push(source.slice(cursor));
      return parts;
    }

    const SIDEBAR_JSON_ESCAPES = { '"': '"', '\\': '\\', '/': '/' };

    /** Displayed text of one escape sequence or whitespace run of a stored excerpt. */
    function sidebarDisplayedUnit(source) {
      if (source.startsWith('\\u')) return String.fromCharCode(Number.parseInt(source.slice(2), 16));
      const escaped = source.length === 2 && source.startsWith('\\') ? SIDEBAR_JSON_ESCAPES[source[1]] : undefined;
      return escaped ?? ' ';
    }

    /** Excerpt text with runs of whitespace collapsed, plus the stored-to-displayed offset map. */
    function sidebarReadableSnippet(text, field) {
      const units = field === 'tool-call' ? /(?:\s|\\[nrt])+|\\(?:u[0-9a-fA-F]{4}|["\\/])/gu : /\s+/gu;
      let shown = '';
      const from = [];
      const to = [];
      let cursor = 0;
      const copy = (until) => {
        for (; cursor < until; cursor += 1) {
          from.push(shown.length);
          to.push(shown.length);
          shown += text[cursor];
        }
      };
      for (const unit of text.matchAll(units)) {
        copy(unit.index);
        const source = unit[0];
        const start = shown.length;
        shown += sidebarDisplayedUnit(source);
        from.push(start);
        to.push(start);
        for (let index = 1; index < source.length; index += 1) {
          from.push(start);
          to.push(shown.length);
        }
        cursor = unit.index + source.length;
      }
      copy(text.length);
      from.push(shown.length);
      to.push(shown.length);
      return { text: shown, from, to };
    }

    /** Start of the longest run of marks, so the excerpt opens on the matched phrase. */
    function sidebarLeadingMatch(text, ranges) {
      let best = { start: ranges[0]?.start ?? 0, length: 0 };
      let run = best;
      let previousEnd = -Infinity;
      for (const { start, end } of ranges) {
        const joins = start - previousEnd <= SIDEBAR_SEARCH_PHRASE_GAP
          && SIDEBAR_SEARCH_NON_WORD.test(text.slice(previousEnd, start));
        run = joins ? { start: run.start, length: run.length + end - start } : { start, length: end - start };
        if (run.length > best.length) best = run;
        previousEnd = end;
      }
      return best.start;
    }

    /** Content excerpt with matched ranges moved through the displayed-text offset map. */
    function sidebarHighlightedSnippet(snippet, highlights, field) {
      const source = String(snippet ?? '');
      const shown = sidebarReadableSnippet(source, field);
      const ranges = [];
      for (const range of Array.isArray(highlights) ? highlights : []) {
        const start = Number(range?.start);
        const end = Number(range?.end);
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > source.length) continue;
        const shownStart = shown.from[start];
        const shownEnd = shown.to[end];
        if (!Number.isFinite(shownStart) || !Number.isFinite(shownEnd) || shownEnd <= shownStart) continue;
        ranges.push({ start: shownStart, end: shownEnd });
      }
      const first = sidebarLeadingMatch(shown.text, ranges);
      let cursor = first > SIDEBAR_SNIPPET_LEAD_CHARS ? first - SIDEBAR_SNIPPET_LEAD_CHARS : 0;
      const unit = shown.text.charCodeAt(cursor);
      if (cursor > 0 && unit >= 0xDC00 && unit <= 0xDFFF) cursor -= 1;
      const parts = cursor === 0 ? [] : ['…'];
      for (const { start, end } of ranges) {
        if (start < cursor || end <= start) continue;
        if (start > cursor) parts.push(shown.text.slice(cursor, start));
        parts.push(h('mark', { key: start, className: 'se-sbtree-result-mark' }, shown.text.slice(start, end)));
        cursor = Math.max(cursor, end);
      }
      if (cursor < shown.text.length) parts.push(shown.text.slice(cursor));
      return parts;
    }

    /** One official content hit projected onto a visible session row, or null when it cannot be shown. */
    function sidebarContentHitOf(hit, session, query) {
      const id = hit?.sessionId;
      if (typeof id !== 'string' || id === '' || !session) return null;
      const match = hit.match && typeof hit.match === 'object' ? hit.match : {};
      const raw = session.displayTitle ?? session.title ?? '';
      const officialTitle = typeof hit.title === 'string' ? hit.title.trim() : '';
      const title = String(raw).trim() !== '' ? raw : officialTitle !== '' ? officialTitle : session.id;
      const snippet = typeof match.snippet === 'string' ? match.snippet : '';
      const field = typeof match.field === 'string' ? match.field : '';
      const highlights = Array.isArray(match.highlights)
        ? match.highlights.filter((range) => Number.isInteger(range?.start) && Number.isInteger(range?.end) && range.start >= 0 && range.end > range.start && range.end <= snippet.length).map((range) => ({ start: range.start, end: range.end }))
        : [];
      const at = activityAtOf(session);
      const jump = sidebarJumpPositionOf(match);
      return {
        type: 'session', id, rowKey: 'session:' + id, title,
        dot: dotOf(session), at, time: timeLabelOf(at, 0),
        pinned: session.pinned === true, archived: session.archived === true,
        preview: sidebarHoverPreviewOfSession(session),
        parent: session.home ?? '', depth: 0,
        workspaceTitle: String(session.workspaceTitle ?? ''),
        field, snippet, highlights, contentMatch: true, source: 'content', ...(jump ? { jump } : {}),
      };
    }

    /** Every local tag/note match, one entry per piece of evidence, for separate highlighted excerpts. */
    function sidebarMetadataHitsOf(session, query) {
      const needle = String(query ?? '').trim().toLowerCase();
      if (needle === '') return [];
      const hits = [];
      for (const tag of sidebarSessionTagsOf(session)) {
        if (!tag.toLowerCase().includes(needle)) continue;
        hits.push({ field: 'tags', snippet: tag, highlights: sidebarQueryRanges(tag, query) });
      }
      if (typeof session.note === 'string' && session.note.toLowerCase().includes(needle)) {
        hits.push({ field: 'note', snippet: session.note, highlights: sidebarQueryRanges(session.note, query) });
      }
      return hits;
    }

    // Search results are read top-down by what was matched, not by where its row lives in the tree:
    // folders first, then workspaces, then a session's title, each tag, note and official content.
    // A container reference counts as its target kind, and a session reference as its target session.
    // Each surface expands its own evidence and then uses this one ordering, so both read alike.
    const SEARCH_RESULT_PRIORITY = Object.freeze({ folder: 0, workspace: 1, title: 2, tags: 3, note: 4, content: 5 });

    /** The evidence kind that decides one search result's display priority. */
    function searchResultKindOf(result) {
      if (!result) return 'folder';
      const sessionLike = result.type === 'session' || (result.type === 'node' && result.shortcutKind === 'session');
      if (sessionLike) {
        const field = typeof result.field === 'string' ? result.field : '';
        if (field === 'tags' || field === 'note') return field;
        if (result.contentMatch === true || result.source === 'content') return 'content';
        if (field !== '' && field !== 'title' && typeof result.snippet === 'string') return 'content';
        // The session's own header row: a title match, or the plain row for an id/path/workspace match.
        return 'title';
      }
      const workspace = result.type === 'workspace' || result.kind === 'workspace' || result.shortcutKind === 'workspace' || result.presentationKind === 'workspace';
      return workspace ? 'workspace' : 'folder';
    }

    /** Display priority: smaller comes first. */
    function searchResultPriorityOf(result) {
      return SEARCH_RESULT_PRIORITY[searchResultKindOf(result)];
    }

    /** Stable sort by display priority, keeping the caller's order between results of one kind. */
    function searchResultsByPriority(results) {
      return (Array.isArray(results) ? results : []).slice().sort((left, right) => searchResultPriorityOf(left) - searchResultPriorityOf(right));
    }

    /** Expand local matches into separately keyed rows: title, each tag, note and representative official content.
     * Metadata no longer masks body evidence or borrows its jump; only content lands on a message. Shortcuts and
     * their real session share one content row; content-only sessions follow in relevance order. */
    function sidebarSearchResultsOf(input) {
      const query = String(input?.query ?? '').trim();
      if (query === '') return [];
      const needle = query.toLowerCase();
      const local = sidebarRowsOf({ ...input, query, layout: 'list' });
      const archive = input?.archive;
      const sessions = withDshStatus(Array.isArray(input?.data?.sessions) ? input.data.sessions : [], input?.dshStatuses);
      const visible = new Map();
      for (const session of sessions) {
        if (!session || typeof session.id !== 'string' || session.id === '') continue;
        if (session.blank === true || session.isSubagent === true) continue;
        if (archive === 'hide' && session.archived === true) continue;
        if (archive === 'only' && session.archived !== true) continue;
        visible.set(session.id, session);
      }
      const contentById = new Map();
      for (const hit of Array.isArray(input?.contentItems) ? input.contentItems : []) {
        const id = hit?.sessionId;
        if (typeof id !== 'string' || id === '' || contentById.has(id)) continue;
        const row = sidebarContentHitOf(hit, visible.get(id), query);
        if (row) contentById.set(id, row);
      }
      const emittedContent = new Set();
      const rows = [];
      for (const row of local) {
        const sessionLike = row.type === 'session' || (row.type === 'node' && row.shortcut === true && row.shortcutKind === 'session');
        const sessionId = row.type === 'session' ? String(row.id ?? '') : sessionLike ? String(row.targetId ?? '') : '';
        const session = sessionId === '' ? null : visible.get(sessionId);
        const hit = sessionId === '' ? null : contentById.get(sessionId);
        if (!session && !hit) { rows.push(row); continue; }
        const base = { ...row, ...(session ? { workspaceTitle: String(session.workspaceTitle ?? '') } : {}) };
        const key = String(row.rowKey ?? (row.type + ':' + String(row.id ?? '')));
        let emitted = false;
        if (String(row.title ?? '').toLowerCase().includes(needle)) {
          rows.push({ ...base, rowKey: key + ':title' });
          emitted = true;
        }
        if (session) {
          for (const [index, metadata] of sidebarMetadataHitsOf(session, query).entries()) {
            rows.push({ ...base, ...metadata, rowKey: key + ':meta:' + metadata.field + ':' + String(index) });
            emitted = true;
          }
        }
        if (hit && !emittedContent.has(sessionId)) {
          emittedContent.add(sessionId);
          rows.push({
            ...base,
            rowKey: key + ':content',
            field: hit.field, snippet: hit.snippet, highlights: hit.highlights, contentMatch: true, source: 'content',
            ...(hit.jump ? { jump: hit.jump } : {}),
            // A session shortcut keeps its alias, but an id-only real row may borrow the official title.
            ...(row.type === 'session' && String(row.title ?? '') === String(row.id ?? '') ? { title: hit.title } : {}),
          });
          emitted = true;
        }
        if (!emitted) rows.push(base);
      }
      for (const [id, row] of contentById) if (!emittedContent.has(id)) rows.push(row);
      return searchResultsByPriority(rows);
    }

    /** One flat search result: a marked title and a tagged evidence excerpt, a plain content excerpt, or a workspace/path label. The optional selection, checkbox and drag props let the floating panel use the same presentation without changing the sidebar's activation gesture. */
    function SidebarSearchResult({ result, query, activeId, onActivate, onPointerEnter, onPointerLeave, selected: selectedOverride, checked = false, onCheck, onContextMenu, onDoubleClick, draggable = false, onDragStart, onDragEnd, dataId }) {
      if (!result) return null;
      const sessionLike = result.type === 'session' || (result.type === 'node' && result.shortcutKind === 'session');
      const effectiveId = result.type === 'session' ? String(result.id ?? '') : sessionLike ? String(result.targetId ?? '') : '';
      const selected = typeof selectedOverride === 'boolean' ? selectedOverride : effectiveId !== '' && effectiveId === activeId;
      const archived = result.archived === true;
      const plain = sidebarPlainTitle(result.title);
      const title = plain === '' && sessionLike ? T('stripUntitled') : plain;
      const field = typeof result.field === 'string' ? result.field : '';
      const hasExcerpt = field !== '' && field !== 'title' && typeof result.snippet === 'string';
      // Tags are their own evidence: the matched value is a tag capsule, not an excerpt with a
      // generic type badge. Notes keep their badge. Only a session's official body hit earns the
      // short content badge, including fields this client does not know yet.
      const source = !hasExcerpt ? '' : field === 'tags' ? 'tags' : field === 'note' ? 'note' : sessionLike ? 'content' : '';
      const sourceLabel = source === 'note' ? T('common.note') : source === 'content' ? T('sidebar.resultContent') : '';
      const workspace = sessionLike ? (String(result.workspaceTitle ?? '').trim() || T('common.ungrouped')) : String(result.path ?? '');
      const metaClass = hasExcerpt ? (source === 'tags' ? 'se-sbtree-result-tags' : 'se-sbtree-result-snippet') : sessionLike ? 'se-sbtree-result-workspace' : 'se-sbtree-result-path';
      const meta = hasExcerpt
        ? source === 'tags'
          ? h('span', { className: 'se-sbtree-result-tag', title: String(result.snippet ?? '') }, sidebarMarkedText(result.snippet, result.highlights))
          : sidebarHighlightedSnippet(result.snippet, result.highlights, field)
        : workspace === '' ? null : sidebarMarkedText(workspace, sidebarQueryRanges(workspace, query));
      const activate = (event) => {
        if (typeof onActivate === 'function') onActivate(result, event);
      };
      const leading = sessionLike
        ? archived || !result.dot ? null : sidebarHoverDot(result.dot)
        : result.glyph ? h(Icon, { name: result.glyph, size: 16 }) : null;
      return h('div', {
        className: 'se-sbtree-result' + (sessionLike ? ' is-session' : ' is-node') + (selected ? ' is-active' : '') + (archived ? ' is-archived' : '') + (source === '' ? '' : ' has-source is-source-' + source) + (typeof onCheck === 'function' ? ' has-check' : ''),
        role: 'treeitem',
        tabIndex: 0,
        'aria-selected': selected ? 'true' : 'false',
        'data-se-resultid': String(result.id ?? ''),
        'data-id': dataId === undefined ? undefined : String(dataId),
        onClick: activate,
        onDoubleClick: typeof onDoubleClick === 'function' ? onDoubleClick : undefined,
        onContextMenu: typeof onContextMenu === 'function' ? onContextMenu : undefined,
        draggable: draggable === true ? true : undefined,
        onDragStart: typeof onDragStart === 'function' ? onDragStart : undefined,
        onDragEnd: typeof onDragEnd === 'function' ? onDragEnd : undefined,
        onPointerEnter: typeof onPointerEnter === 'function' ? onPointerEnter : undefined,
        onPointerLeave: typeof onPointerLeave === 'function' ? onPointerLeave : undefined,
        onKeyDown: (event) => {
          if (event?.key !== 'Enter' && event?.key !== ' ') return;
          event.preventDefault?.();
          activate(event);
        },
      },
        typeof onCheck !== 'function' ? null : h('span', { className: 'se-sbtree-result-check',
          onClick: (event) => {
            event.stopPropagation();
            onCheck(result);
          },
        },
          h('span', {
            className: 'chk' + (checked ? ' on' : ''),
            role: 'checkbox',
            tabIndex: 0,
            'aria-checked': checked ? 'true' : 'false',
            title: T('rows.select'),
            onClick: (event) => event.stopPropagation(),
            onKeyDown: (event) => {
              if (event?.key !== 'Enter' && event?.key !== ' ') return;
              event.preventDefault?.();
              event.stopPropagation?.();
              onCheck(result);
            },
          }, checked ? h(Icon, { name: 'check', size: 10 }) : null)),
        h('span', { className: 'se-sbtree-result-heading' },
          h('span', { className: 'se-sbtree-result-leading', 'aria-hidden': 'true' }, leading),
          h('span', { className: 'se-sbtree-result-title' }, sidebarMarkedText(title, sidebarQueryRanges(title, query))),
          sourceLabel === '' ? null : h('span', { className: 'se-sbtree-result-source' }, sourceLabel)),
        meta === null ? null : h('span', { className: 'se-sbtree-result-meta ' + metaClass }, meta));
    }

    /** One pending-search placeholder on the result row's metrics. */
    function SidebarSearchSkeleton() {
      return h('span', { className: 'se-sbtree-skeletonrow', 'aria-hidden': 'true' },
        h('span', { className: 'se-sbtree-skeletondot' }),
        h('span', { className: 'se-sbtree-skeletonbars' },
          h('span', { className: 'se-sbtree-skeletonbar' }),
          h('span', { className: 'se-sbtree-skeletonbar is-wide' })));
    }
