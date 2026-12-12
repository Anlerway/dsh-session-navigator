      // ── mutations ────────────────────────────────────────────────────────
      // Every write goes through `mutate`: reload on success, host error text on
      // failure. A locally guessed new state is exactly the bug this avoids.
      // The row ids a verb was pointed at. A bare onClick hands in a DOM event, which
      // counts as absent, never as "the selection".
            /**
       * @param {any} wanted
       * @returns {string[]}
       */
      function explicitIds(wanted) {
        const list = Array.isArray(wanted) ? wanted : typeof wanted === "string" ? [wanted] : [];
        return list.filter((id) => typeof id === "string" && id.length > 0);
      }

      // Error codes → a sentence naming the next step. The host's own English text
      // advises closing a session, which the panel gives no way to do; unknown text passes through.
            /**
       * @param {any} error
       * @returns {string}
       */
      const describeError = useCallback((error) => {
        const code = String(error?.code ?? "");
        const raw = String(error?.message ?? error ?? "").trim();
        // The chip clamps this; the copy button hands over the whole line.
        lastErrorLog = errorLogOf(error);
        if (code === "session-active") return T("这个会话正在生成回复，暂时不能移动或删除；等这次运行结束（或先停止它）再试");
        if (code === "subagent-unsupported") return T("子智能体跟随父会话，不能单独操作：请选择父会话");
        if (code === "target-exists") return T("目标位置已有同名会话，未覆盖");
        if (code === "workspace-not-found") return T("目标工作区不存在，或它的目录已经失效");
        if (code === "session-not-found") return T("这个会话不存在，或已经被永久删除");
        if (code === "node-not-found") return T("这个位置已经不存在了，刷新后再试");
        if (code === "revision-conflict") return T("数据已被其他窗口修改，已重新载入，请再试一次");
        if (code === "workspace-path-mismatch") return T("目标工作区的路径和磁盘上的真实路径对不上，DSH 认不出这个目录；删掉这个工作区再重新添加一次即可");
        if (!raw) return T("操作失败，请重试");
        return raw;
      }, []);

      // Put the whole failure on the clipboard: `lastErrorLog` is the registry's own
      // sentence (both paths, the session id) when there was one, the chip's text otherwise.
            /**
       * @param {string} shown
       * @returns {Promise<void>}
       */
      const copyErrorLog = useCallback(
        async (shown) => {
          const detail = String(lastErrorLog || shown || "").trim();
          if (!detail) return;
          const copied = await copyText(detail);
          setHint(copied ? T("错误日志已复制") : T("复制失败，请重试"));
        },
        [setHint],
      );

      const mutate = useCallback(
        async (run, successHint, inspect) => {
          try {
            const result = await run();
            await load(true);
            // A batch write answers 200 with per-item results; `inspect` turns a
            // partial failure into an error instead of a success toast.
            const problem = typeof inspect === "function" ? inspect(result) : null;
            if (problem) {
              setErrorText(problem);
              setHint("");
            } else {
              setErrorText("");
              if (successHint) setHint(successHint);
            }
            return true;
          } catch (error) {
            setErrorText(describeError(error));
            setHint("");
            if (error?.code === "revision-conflict") await load(true);
            return false;
          }
        },
        [describeError, load],
      );

      // Per-session move/copy results → one sentence, or null. POST /move answers 200
      // with `results[]` even when half the batch was refused, so the status code alone
      // would toast "N sessions copied" for copies that never happened.
            /**
       * @param {any} payload
       * @param {boolean} copy
       * @returns {string | null}
       */
      const moveFailureHint = useCallback(
        (payload, copy) => {
          const results = Array.isArray(payload?.results) ? payload.results : [];
          const failed = results.filter((entry) => entry && entry.ok === false);
          if (failed.length === 0) return null;
          const verb = copy ? T("复制") : T("移动");
          const reason = describeError(failed[0]);
          if (failed.length === results.length) return T("{0} 个会话都没能{1}：{2}", [failed.length, verb, reason]);
          const names = failed
            .slice(0, 3)
            .map((entry) => sessionsById.get(entry.sessionId)?.displayTitle ?? entry.sessionId);
          const label = names.join(T("、")) + (failed.length > names.length ? T(" 等") : "");
          return T("已{0} {1} 个会话；{2} 个没成功（{3}）：{4}", [
            verb,
            results.length - failed.length,
            failed.length,
            label,
            reason,
          ]);
        },
        [describeError, sessionsById],
      );

      // Same for the bin: /trash and /restore report per session.
            /**
       * @param {string} verb
       * @param {any} payload
       * @returns {string | null}
       */
      const binFailureHint = useCallback(
        (verb, payload) => {
          const errors = Array.isArray(payload?.errors) ? payload.errors.filter((entry) => entry?.sessionId) : [];
          if (errors.length === 0) return null;
          return T("{0} 个会话没能{1}：{2}", [errors.length, verb, describeError(errors[0])]);
        },
        [describeError],
      );

      // Module-level and stable, so it sits in a dependency list like any callback:
      // row menus delete sessions too, and the panel does not render them.

      const newFolder = useCallback(async (parentId) => {
        // window.prompt is disabled in Electron and returns null, so the name comes
        // from a dialog.
        const name = await dialogs.ask({
          title: T("新建文件夹"),
          message: T("文件夹建在当前所在的目录里，取消则不创建。"),
          placeholder: T("新建文件夹"),
          value: T("新建文件夹"),
          confirmLabel: T("创建"),
          maxLength: 64,
          validate: (text) => (text ? true : T("文件夹名称不能为空")),
        });
        if (name === null) return;
        const trimmed = name.trim();
        if (!trimmed) return;
        // A folder is created where the user is looking: the right-clicked row, else the
        // container shown on screen, workspaces included; pinned/todo/bin hold references
        // rather than a tree, so the root is the honest fallback there.
        const explicit = typeof parentId === "string" && parentId ? parentId : null;
        const here = tree?.nodes?.[scope];
        const parent = explicit ?? (here?.accepts?.folder ? scope : FIXED.root);
        try {
          const result = await apiSend("POST", "/folders", { name: trimmed, parent });
          await load(true);
          // Show it, do not enter it: the new folder is empty, and stepping into it hides
          // the rows the user just filed. Expanding the parent puts the row on screen.
          setExpanded((previous) => {
            const next = new Set(previous);
            next.add(parent);
            return next;
          });
          if (result?.id) setSelected(result.id);
          // The host numbers a duplicate name (workspace → workspace (1)), so quote the stored one.
          const stored = result?.folder?.name ?? trimmed;
          setHint(T("已新建文件夹「{0}」", [stored]));
        } catch (error) {
          setHint(String(error?.message ?? error));
          if (error?.code === "revision-conflict") await load(true);
        }
      }, [dialogs, load, scope, tree]);

      const removeFolder = useCallback(
        async (targetId) => {
          // From the context menu; without it, the folder the user is standing in.
          const id = typeof targetId === "string" && targetId ? targetId : scope;
          const node = tree?.nodes?.[id];
          if (!node || node.type !== "folder" || node.fixed) {
            setHint(T("只有自建文件夹可以删除"));
            return;
          }
          const confirmed = await dialogs.confirm({
            title: T("删除文件夹"),
            message: T("删除「{0}」？其中的内容会移动到上一级，不会丢失。", [node.name]),
            confirmLabel: T("删除"),
            danger: true,
          });
          if (!confirmed) return;
          mutate(() => apiSend("DELETE", `/folders/${encodeURIComponent(id)}?lift=1`), T("已删除文件夹"));
        },
        [dialogs, mutate, scope, tree],
      );

      // `selected` is a session id *or* a tree node id, and the spaces differ (`w-<uuid>`
      // vs DSH's `<uuid>`, folders `d-…`): resolving the kind once here is what stops a
      // command from reading a workspace id as a tree node and failing to move it.
      const selectionTarget = useMemo(() => {
        if (!selected) return null;
        const node = tree?.nodes?.[selected] ?? null;
        if (node) {
          const isWorkspace = node.type === "workspace";
          return {
            kind: isWorkspace ? "workspace" : "folder",
            node,
            // The id a command must send (DSH's for a workspace, ours for a folder);
            // `nodeId` stays the tree id for navigation and placement.
            actionId: isWorkspace ? node.workspaceId ?? node.id : node.id,
            nodeId: node.id,
            editable: isWorkspace ? true : node.kind === "folder",
          };
        }
        const session = sessionsById.get(selected) ?? null;
        return session ? { kind: "session", session, actionId: session.id, nodeId: null, editable: true } : null;
      }, [selected, sessionsById, tree]);

      // Refuse a selection holding a subagent: it follows its parent, and the host refuses
      // too (`subagent-unsupported`). Checking here turns a failed round-trip into an
      // explanation before half of a bulk action runs.
            /**
       * @param {string[]} ids
       * @returns {boolean} true when the caller must stop
       */
      const blockedByBinding = useCallback(
        (ids) => {
          const bound = ids.filter((id) => sessionsById.get(id)?.isSubagent === true);
          if (bound.length === 0) return false;
          setHint(
            bound.length === 1
              ? T("子智能体跟随父会话，不能单独操作：请选择父会话")
              : T("{0} 个子智能体跟随父会话，不能单独操作：请选择父会话", [bound.length]),
          );
          return true;
        },
        [sessionsById],
      );

      // Actable rows: the checked set, else the selected row. Containers included — a
      // workspace or folder is something you move and rename, not only stand in.
      const targets = useMemo(() => {
        const ids = checked.size > 0 ? [...checked] : selected ? [selected] : [];
        return ids.filter((id) => sessionsById.has(id) || Boolean(tree?.nodes?.[id]));
      }, [checked, selected, sessionsById, tree]);

      // The one row rename can act on: a session, a folder or a workspace. A fixed node, a
      // shortcut (its name is the target's) and a multi-row selection grey the button out.
      const renameTarget = useMemo(() => {
        if (targets.length !== 1) return null;
        const id = targets[0];
        const node = tree?.nodes?.[id];
        if (node) {
          if (node.type === "workspace") return { kind: "workspace", id: node.workspaceId ?? node.id };
          return node.kind === "folder" ? { kind: "folder", id: node.id } : null;
        }
        return sessionsById.has(id) ? { kind: "session", id } : null;
      }, [targets, tree, sessionsById]);

      // ── the bin (S4) ─────────────────────────────────────────────────────
      // Delete is a real move: the payload leaves DSH's tree, so the row leaves the
      // official sidebar too. That is why every bin write carries an undo entry (S6).
      // The ids a verb acts on when its caller names none: checked rows, else the selected
      // row. Only the toolbar and keyboard use it; a row menu names its own row, because
      // re-deriving the target is how delete on a session dissolved the selected workspace.
      const selectionIds = useCallback(
        () => (checked.size > 0 ? [...checked] : selected ? [selected] : []),
        [checked, selected],
      );

      /** The sessions among the named rows, or among the selection. */
      const idsToActOn = useCallback(
        (wanted) => {
          const explicit = explicitIds(wanted);
          return (explicit.length > 0 ? explicit : selectionIds()).filter((id) => sessionsById.has(id));
        },
        [selectionIds, sessionsById],
      );

      /** The same set, but only the container nodes in it. */
      const nodeIdsToActOn = useCallback(
        (wanted) => {
          const explicit = explicitIds(wanted);
          return (explicit.length > 0 ? explicit : selectionIds()).filter((id) => {
            const node = tree?.nodes?.[id];
            // The default workspace is an ordinary workspace — movable, pinnable, deletable — so it
            // must not be filtered out of the actions.
            return Boolean(node) && !node.fixed;
          });
        },
        [selectionIds, tree],
      );

      // Deletable checked folders. Special folders (root / ungrouped / pinned / todo) carry no checkbox and
      // a programmatic call must not smuggle one in; workspaces go through workspaceTargets.
      const folderTargets = useCallback((wanted) => {
        // Named rows first, then the checked set, else the selected row, so delete acts on
        // what it names instead of the folder the user happens to be standing in.
        const explicit = explicitIds(wanted);
        const ids = explicit.length > 0 ? explicit : selectionIds();
        return ids.filter((id) => {
          const node = tree?.nodes?.[id];
          return Boolean(node && node.type === "folder" && node.kind === "folder" && !node.fixed);
        });
      }, [selectionIds, tree]);

      // The checked workspaces, as ids DSH's delete expects. It removes the registration,
      // never the directory: files and logs stay, sessions fall back to ungrouped
      // (src/host/actions.js deleteWorkspace lifts its references for the same reason).
      const workspaceTargets = useCallback((wanted) => {
        const explicit = explicitIds(wanted);
        const ids = explicit.length > 0 ? explicit : selectionIds();
        return ids
          .map((id) => tree?.nodes?.[id] ?? null)
          .filter((node) => Boolean(node) && node.type === "workspace" && !node.fixed)
          .map((node) => ({
            nodeId: node.id,
            workspaceId: node.workspaceId ?? node.id,
            name: node.name ?? node.workspaceId ?? node.id,
          }));
      }, [selectionIds, tree]);

      // The shortcut putting `sessionId` in `container`, or null. pinned/todo hold pointers,
      // so membership has no flag to flip: taking a session out means deleting this row.
      const shortcutFor = useCallback(
        (container, sessionId) => {
          for (const [id, node] of Object.entries(tree?.nodes ?? {})) {
            if (node?.kind !== "shortcut" || node.shortcutKind !== "session") continue;
            if (node.targetId === sessionId && node.parent === container) return id;
          }
          return null;
        },
        [tree],
      );

      // Clear on pinned / todo: the batch form of remove. A shortcut container owns nothing but the
      // pointers, so the sessions keep their files, workspaces and bin.
      const emptyContainer = useCallback(
        async (container) => {
          const what = container === FIXED.favorites ? T("收藏") : T("待办");
          const pointers = Object.entries(tree?.nodes ?? {})
            .filter(([, node]) => node?.kind === "shortcut" && node.parent === container)
            .map(([id]) => id);
          if (pointers.length === 0) {
            setHint(T("「{0}」里没有内容", [what]));
            return;
          }
          const confirmed = await dialogs.confirm({
            title: T("清空{0}", [what]),
            message: T("清空{0}？{1} 个快捷方式会被移出，原会话不会删除。", [what, pointers.length]),
            confirmLabel: T("清空"),
          });
          if (!confirmed) return;
          await mutate(async () => {
            for (const id of pointers) await apiSend("DELETE", `/shortcuts/${encodeURIComponent(id)}`);
          }, T("已清空{0}（{1} 个）", [what, pointers.length]));
          setChecked(new Set());
        },
        [dialogs, mutate, setChecked, setHint, tree],
      );

      // Delete what the caller names, else the selection. Every row hands in its own id;
      // the toolbar and keyboard pass nothing. Confusing the two is what let delete on a
      // session dissolve a workspace and push its sessions into ungrouped.
      /** @param {string[] | string} [wanted] row ids; a bare onClick's DOM event counts as none */
      const deleteSelection = useCallback(async (wanted) => {
        const explicit = explicitIds(wanted);
        const named = explicit.length > 0;
        const ids = idsToActOn(explicit);
        const folders = folderTargets(explicit);
        const workspaces = workspaceTargets(explicit);
        const selectionNow = named ? explicit : selectionIds();
        // Standing in pinned/todo, delete means "take it out of this page": the payload keeps its
        // own home, workspace and bin, and the dialog says so.
        const container = scope === FIXED.favorites || scope === FIXED.todos ? scope : null;
        if (container && selectionNow.length > 0) {
          // A session member is picked by session id (the flag is derived from the
          // shortcut), a container member by its own shortcut id — the row already wears it.
          const removing = selectionNow
            .map((id) => {
              const node = tree?.nodes?.[id];
              const member = node?.kind === "shortcut" && node.parent === container ? id : shortcutFor(container, id);
              return { id, shortcutId: member };
            })
            .filter((entry) => entry.shortcutId);
          if (removing.length === 0) return;
          const what = container === FIXED.favorites ? T("收藏") : T("待办");
          const confirmed = await dialogs.confirm({
            title: T("移出{0}", [what]),
            message: T("是否移出{0}？原文件不会删除，只是不再出现在「{0}」里。", [what]),
            confirmLabel: T("移出"),
          });
          if (!confirmed) return;
          await mutate(async () => {
            for (const entry of removing) {
              await apiSend("DELETE", `/shortcuts/${encodeURIComponent(entry.shortcutId)}`);
            }
          }, T("已移出{0}（{1} 个）", [what, removing.length]));
          setChecked(new Set());
          return;
        }
        // Delete is the one verb a subagent can run itself: the bin moves the payload and
        // restore puts it back, so the parent's run is untouched. Shortcuts are listed like
        // rows and stay deletable — deleting one removes the pointer, never the payload.
        const shortcuts = selectionNow.filter((id) => tree?.nodes?.[id]?.kind === "shortcut");
        if (ids.length === 0 && folders.length === 0 && shortcuts.length === 0 && workspaces.length === 0) {
          // A row menu names its own row: when that holds nothing deletable, say so rather
          // than falling back to a folder the user never pointed at.
          if (named) {
            setHint(T("这一项没有可删除的内容"));
            return;
          }
          // Nothing checked and no session selected: delete applies to the folder the user
          // is standing in, as the button always did.
          removeFolder();
          return;
        }
        if (scope === FIXED.trash) {
          // Purging is the one write with no undo, so it asks for a typed acknowledgement.
          const confirmed = await dialogs.confirm({
            title: T("永久删除"),
            message: T("永久删除 {0} 个会话？日志和全部历史都会从磁盘移除。", [ids.length]),
            confirmLabel: T("永久删除"),
            danger: true,
            acknowledge: true,
            acknowledgeLabel: T("我明白此操作不可撤销"),
          });
          if (!confirmed) return;
          mutate(
            // The row must leave DSH's sidebar in the same breath or the next click lands
            // on a deleted session: send the known ids as DSH's removal frame, since a
            // baseline pull would also drop rows this client is still creating.
            async () => {
              const result = await apiSend("POST", "/purge", { ids });
              await requestDshRefresh({ removed: ids });
              return result;
            },
            T("已永久删除 {0} 个会话", [ids.length]),
            (payload) => binFailureHint(T("永久删除"), payload),
          );
          return;
        }
        const parts = [];
        if (workspaces.length > 0) parts.push(T("{0} 个工作区（删除登记，会话移到「未分组」）", [workspaces.length]));
        if (folders.length > 0) parts.push(T("{0} 个文件夹（其中内容会移到上一级）", [folders.length]));
        if (ids.length > 0) parts.push(T("{0} 个会话（移入回收站）", [ids.length]));
        if (shortcuts.length > 0) parts.push(T("{0} 个快捷方式（原文件保留）", [shortcuts.length]));
        const doneParts = [];
        if (workspaces.length > 0) doneParts.push(T("已删除 {0} 个工作区", [workspaces.length]));
        if (folders.length > 0) doneParts.push(T("已删除 {0} 个文件夹", [folders.length]));
        if (ids.length > 0) doneParts.push(T("已移入回收站 {0} 个会话", [ids.length]));
        if (shortcuts.length > 0) doneParts.push(T("已移除 {0} 个快捷方式", [shortcuts.length]));
        // A running session is stopped before its payload moves, so the question mentions
        // it; counting the same rows the delete acts on keeps the number honest.
        const running = ids.filter((id) => sessionsById.get(id)?.running === true).length;
        const warning = running > 0 ? " " + T("其中 {0} 个正在运行，会先中断它们。", [running]) : "";
        const confirmed = await dialogs.confirm({
          title: T("删除"),
          message: T("删除 {0}？", [parts.join(T("，以及 "))]) + warning,
          confirmLabel: T("删除"),
          danger: true,
        });
        if (!confirmed) return;
        // The bin answers per session; keep the payload so a partial delete is reported,
        // not implied to have all landed.
        let trashed = null;
        mutate(async () => {
          // Workspaces first: DSH's delete unregisters them and their sessions fall back
          // to ungrouped, so the rest of the batch sees the same sessions as before.
          for (const workspace of workspaces) {
            await apiSend("POST", `/workspaces/${encodeURIComponent(workspace.workspaceId)}/delete`, {});
          }
          // Folders next: lifting a folder's contents to the parent leaves the session ids
          // in this batch unaffected by the order.
          for (const folderId of folders) {
            await apiSend("DELETE", `/folders/${encodeURIComponent(folderId)}?lift=1`);
          }
          for (const shortcutId of shortcuts) {
            await apiSend("DELETE", `/shortcuts/${encodeURIComponent(shortcutId)}`);
          }
          // Checked rows are cleared only after every write has landed: clearing them first
          // left a failed trash with no selection and no way to say which rows it had been.
          if (ids.length > 0) {
            trashed = await binWrite("POST", "/trash", { ids });
            undoStack.current.push({
              label: T("已还原 {0} 个会话", [ids.length]),
              run: () => binWrite("POST", "/restore", { ids }),
            });
          }
          setChecked(new Set());
          return trashed;
        }, doneParts.join(T("，")), (payload) => binFailureHint(T("删除"), payload));
      }, [
        binFailureHint,
        describeError,
        dialogs,
        folderTargets,
        idsToActOn,
        workspaceTargets,
        mutate,
        removeFolder,
        scope,
        selectionIds,
        sessionsById,
        setChecked,
        setHint,
        shortcutFor,
        tree,
      ]);

      const restoreSelection = useCallback((wanted) => {
        const explicit = explicitIds(wanted);
        const named = explicit.length > 0;
        const ids = idsToActOn(explicit);
        if (ids.length === 0) {
          setHint(named ? T("这一项没有可还原的会话") : T("先选择要还原的会话"));
          return;
        }
        mutate(async () => {
          const restored = await binWrite("POST", "/restore", { ids });
          // Only sessions the host actually restored get an undo entry: re-deleting a
          // skipped one would delete something else.
          if (Array.isArray(restored?.restored) && restored.restored.length > 0) {
            undoStack.current.push({
              label: T("已重新删除 {0} 个会话", [restored.restored.length]),
              run: () => binWrite("POST", "/trash", { ids: restored.restored }),
            });
          }
          return restored;
        }, T("已还原 {0} 个会话", [ids.length]), (payload) => binFailureHint(T("还原"), payload));
      }, [binFailureHint, idsToActOn, mutate]);

      const emptyTrashNow = useCallback(async () => {
        const count = allSessions.filter((session) => session.trashed).length;
        if (count === 0) {
          setHint(T("回收站已经是空的"));
          return;
        }
        const confirmed = await dialogs.confirm({
          title: T("清空回收站"),
          message: T("清空回收站？{0} 个会话会被永久删除，日志和历史都不会保留。", [count]),
          confirmLabel: T("清空"),
          danger: true,
          acknowledge: true,
          acknowledgeLabel: T("我明白此操作不可撤销"),
        });
        if (!confirmed) return;
        mutate(() => binWrite("POST", "/trash/empty", {}), T("已清空回收站"));
      }, [allSessions, dialogs, mutate]);

      const toggleFlag = useCallback(
        (flag) => {
          if (targets.length === 0) {
            setHint(T("先选择要操作的会话"));
            return;
          }
          // A delegation is part of its parent's run, so the flag belongs on the parent.
          if (blockedByBinding(targets)) return;
          // pinned/todo are shortcut containers: this adds or deletes a pointer, the session
          // file is untouched in both directions.
          const container = flag === "favorite" ? FIXED.favorites : FIXED.todos;
          const currentValue = sessionsById.get(targets[0])?.[flag] === true;
          const next = !currentValue;
          const what = flag === "favorite" ? T("收藏") : T("待办");
          mutate(async () => {
            for (const id of targets) {
              const existing = shortcutFor(container, id);
              if (next && !existing) {
                await apiSend("POST", "/shortcuts", { parent: container, kind: "session", targetId: id });
              } else if (!next && existing) {
                await apiSend("DELETE", `/shortcuts/${encodeURIComponent(existing)}`);
              }
            }
          }, next ? T("已加入{0}", [what]) : T("已移出{0}", [what]));
        },
        [blockedByBinding, mutate, sessionsById, shortcutFor, targets],
      );

      // Membership of a folder or workspace row in pinned/todo. `shortcutFor` only knows
      // session pointers; a container keeps its own target id, and a workspace keeps DSH's.
      const shortcutMemberIn = useCallback(
        (container, id) => {
          const node = tree?.nodes?.[id] ?? null;
          if (!node || node.kind === "shortcut") return null;
          const kind = node.type === "workspace" ? "workspace" : "folder";
          const targetId = kind === "workspace" ? node.workspaceId ?? node.id : node.id;
          for (const [nodeId, candidate] of Object.entries(tree?.nodes ?? {})) {
            if (candidate?.kind !== "shortcut" || candidate.parent !== container) continue;
            if (candidate.shortcutKind !== kind || candidate.targetId !== targetId) continue;
            return nodeId;
          }
          return null;
        },
        [tree],
      );

      // What a checked row actually points at. pinned/todo draw members, so a row id there is
      // the shortcut: acting on it would create a shortcut to a shortcut, so resolve one step.
      const bulkTargetOf = useCallback(
        (id) => {
          if (sessionsById.has(id)) return { sessionId: id };
          let node = tree?.nodes?.[id] ?? null;
          if (node?.kind === "shortcut") {
            if (node.shortcutKind === "session") return { sessionId: node.targetId };
            const target = shortcutTarget(node, tree);
            if (!target) {
              if (node.fixed) return null;
              return { kind: node.shortcutKind, targetId: node.targetId };
            }
            node = target;
          }
          if (!node || node.fixed) return null;
          const kind = node.type === "workspace" ? "workspace" : "folder";
          const targetId = kind === "workspace" ? node.workspaceId ?? node.id : node.id;
          return { kind, targetId };
        },
        [sessionsById, tree],
      );

      // Where one row already sits in pinned/todo — the member id, whatever the row is.
      const flagMemberIn = useCallback(
        (container, id) => {
          const session = sessionsById.get(id) ?? null;
          if (session) return shortcutFor(container, id);
          const node = tree?.nodes?.[id] ?? null;
          if (node?.kind === "shortcut" && node.parent === container) return id;
          return shortcutMemberIn(container, id);
        },
        [sessionsById, shortcutFor, shortcutMemberIn, tree],
      );

      /** Pin state of one row: DSH's own pin for a session, the plugin's own for a container. */
      const isPinned = useCallback(
        (id) => {
          const target = bulkTargetOf(id);
          if (!target) return false;
          if (target.sessionId) return sessionsById.get(target.sessionId)?.pinned === true;
          return Boolean(tree?.pins?.[target.targetId]);
        },
        [bulkTargetOf, sessionsById, tree],
      );

      // pinned/todo for a whole check-set. The direction is read once, from the row under the
      // pointer, and applied to every row: a mixed set never flips halfway. Containers go in
      // by reference, so this cannot just call toggleFlag, which only knows sessions.
      const flagMany = useCallback(
        (flag) => {
          if (targets.length === 0) {
            setHint(T("先选择要操作的项"));
            return;
          }
          const container = flag === "favorite" ? FIXED.favorites : FIXED.todos;
          const what = flag === "favorite" ? T("收藏") : T("待办");
          // Remove only when every row is already in; otherwise add what is missing.
          const already = targets.every((id) => Boolean(flagMemberIn(container, id)));
          if (blockedByBinding(targets)) return;
          mutate(async () => {
            for (const id of targets) {
              const membership = flagMemberIn(container, id);
              if (!already) {
                if (membership) continue;
                const target = bulkTargetOf(id);
                if (!target) continue;
                if (target.sessionId) {
                  await apiSend("POST", "/shortcuts", { parent: container, kind: "session", targetId: target.sessionId });
                  continue;
                }
                await apiSend("POST", "/shortcuts", { parent: container, kind: target.kind, targetId: target.targetId });
              } else if (membership) {
                await apiSend("DELETE", `/shortcuts/${encodeURIComponent(membership)}`);
              }
            }
          }, already ? T("已移出{0}", [what]) : T("已加入{0}", [what]));
        },
        [blockedByBinding, bulkTargetOf, flagMemberIn, mutate, targets],
      );
      const setNote = useCallback(
        (id, note) => {
          if (!id) return;
          mutate(() => apiSend("PATCH", `/annotations/${encodeURIComponent(id)}`, { note }));
        },
        [mutate],
      );

      const addTag = useCallback(
        (id, tag) => {
          const session = sessionsById.get(id);
          if (!session) return;
          const tags = [...(session.tags ?? []), tag];
          mutate(() => apiSend("PATCH", `/annotations/${encodeURIComponent(id)}`, { tags }));
        },
        [mutate, sessionsById],
      );

      const removeTag = useCallback(
        (id, tag) => {
          const session = sessionsById.get(id);
          if (!session) return;
          const tags = (session.tags ?? []).filter((entry) => entry !== tag);
          mutate(() => apiSend("PATCH", `/annotations/${encodeURIComponent(id)}`, { tags }));
        },
        [mutate, sessionsById],
      );

      // The tag library is a vocabulary, not a constraint: adding one tags nothing, and
      // dropping one leaves every session already carrying it alone (src/domain/annotations.js).
      const newTag = useCallback(
        (id, tag) => {
          const session = sessionsById.get(id);
          if (!session || !tag) return;
          const tags = session.tags ?? [];
          mutate(async () => {
            await apiSend("POST", "/tags", { tag });
            if (!tags.includes(tag)) {
              await apiSend("PATCH", `/annotations/${encodeURIComponent(id)}`, { tags: [...tags, tag] });
            }
          }, T("已把「{0}」加入标签库", [tag]));
        },
        [mutate, sessionsById],
      );

      const dropTag = useCallback(
        (tag) => {
          if (!tag) return;
          mutate(() => apiSend("DELETE", `/tags/${encodeURIComponent(tag)}`), T("已从标签库移除「{0}」", [tag]));
        },
        [mutate],
      );

      // Dropping a container is its own transaction (13g-hook-drag-and-drop.js).
      const { moveNodeTo, moveNodesTo, canDropHere, moveNodeHere } = useDragAndDrop({ mutate, tree, setHint });
