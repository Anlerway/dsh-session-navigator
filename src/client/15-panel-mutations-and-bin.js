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

      // Error codes → a sentence naming the next step. A session still open in DSH is refused by
      // the host; the panel explains how to close it in DSH. Unknown host text passes through.
            /**
       * @param {any} error
       * @returns {string}
       */
      const describeError = useCallback((error) => {
        // The chip clamps this; the copy button hands over the whole line.
        lastErrorLog = errorLogOf(error);
        return mutationErrorText(error, T);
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
          setHint(copied ? T("mutations.errorLogCopied") : T("mutations.copyTry"));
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
              // A hint may depend on the result (a purge can succeed yet leave plugin records behind).
              if (successHint) setHint(typeof successHint === "function" ? successHint(result) : successHint);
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
          const verb = copy ? T("common.copy") : T("mutations.move");
          const reason = describeError(failed[0]);
          if (failed.length === results.length) return T("mutations.failedAllSessions", [failed.length, verb, reason]);
          const names = failed
            .slice(0, 3)
            .map((entry) => sessionsById.get(entry.sessionId)?.displayTitle ?? entry.sessionId);
          const label = names.join(T("common.item")) + (failed.length > names.length ? T("mutations.andMore") : "");
          return T("mutations.doneSessionSSucceededFailed", [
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
        (verb, payload) => binFailureText(verb, payload, describeError, T),
        [describeError],
      );

      // A purge report can carry two kinds of trouble at once: sessions the host did not delete, and plugin
      // notes/shortcuts that could not be removed after deletion. The first sentence names the failed
      // sessions; the record warning is appended so neither is hidden behind the other.
      const purgeFailureHint = useCallback(
        (verb, payload) => purgeFailureText(verb, payload, describeError, T),
        [describeError],
      );

      // The purge removed everything, but it may still have left plugin records behind. Only an all-official
      // batch gets the DSH wording; a mixed or legacy purge keeps the generic sentence.
      const purgeSuccessHint = useCallback(
        (done, officialDone, payload) => purgeSuccessText(done, officialDone, payload, T),
        [],
      );

      // Module-level and stable, so it sits in a dependency list like any callback:
      // row menus delete sessions too, and the panel does not render them.

      const newFolder = useCallback(async (parentId) => {
        // window.prompt is disabled in Electron and returns null, so the name comes
        // from a dialog.
        const name = await dialogs.ask({
          title: T("common.newFolder"),
          message: T("mutations.folderCreatedFolderCancelCreatesNothing"),
          placeholder: T("common.newFolder"),
          value: T("common.newFolder"),
          confirmLabel: T("common.created"),
          maxLength: 64,
          validate: (text) => (text ? true : T("mutations.folderNeedsName")),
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
          setHint(T("mutations.createdFolder", [stored]));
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
            setHint(T("mutations.foldersCreatedDeleted"));
            return;
          }
          const confirmed = await dialogs.confirm({
            title: T("common.deleteFolder"),
            message: T("mutations.deleteContentsMoveOneLevelNothingLost", [node.name]),
            confirmLabel: T("common.delete"),
            danger: true,
          });
          if (!confirmed) return;
          mutate(() => apiSend("DELETE", `/folders/${encodeURIComponent(id)}?lift=1`), T("mutations.folderDeleted"));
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
              ? T("mutations.pickParentSession")
              : T("mutations.pickParentSessionCount", [bound.length]),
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
          const what = container === FIXED.favorites ? T("common.favorites") : T("common.toDo");
          const pointers = Object.entries(tree?.nodes ?? {})
            .filter(([, node]) => node?.kind === "shortcut" && node.parent === container)
            .map(([id]) => id);
          if (pointers.length === 0) {
            setHint(T("mutations.alreadyEmpty", [what]));
            return;
          }
          const confirmed = await dialogs.confirm({
            title: T("common.empty", [what]),
            message: T("mutations.emptyShortcutsRemovedSessionDeleted", [what, pointers.length]),
            confirmLabel: T("mutations.empty"),
          });
          if (!confirmed) return;
          await mutate(async () => {
            for (const id of pointers) await apiSend("DELETE", `/shortcuts/${encodeURIComponent(id)}`);
          }, T("mutations.emptiedItems", [what, pointers.length]));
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
          const what = container === FIXED.favorites ? T("common.favorites") : T("common.toDo");
          const confirmed = await dialogs.confirm({
            title: T("common.remove", [what]),
            message: T("mutations.removeNothingDeletedStopsAppearing", [what]),
            confirmLabel: T("mutations.remove"),
          });
          if (!confirmed) return;
          await mutate(async () => {
            for (const entry of removing) {
              await apiSend("DELETE", `/shortcuts/${encodeURIComponent(entry.shortcutId)}`);
            }
          }, T("mutations.removedFromCount", [what, removing.length]));
          setChecked(new Set());
          return;
        }
        // Delete is the one verb a subagent can run itself: when it is cold, the bin moves its payload
        // and restore puts it back without touching the parent. Shortcuts are listed like
        // rows and stay deletable — deleting one removes the pointer, never the payload.
        const shortcuts = selectionNow.filter((id) => tree?.nodes?.[id]?.kind === "shortcut");
        if (ids.length === 0 && folders.length === 0 && shortcuts.length === 0 && workspaces.length === 0) {
          // A row menu names its own row: when that holds nothing deletable, say so rather
          // than falling back to a folder the user never pointed at.
          if (named) {
            setHint(T("mutations.nothingDeleted"));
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
            title: T("common.deletePermanently"),
            message: T("mutations.permanentlyDeleteSessionsLogsFullHistoryLeave", [ids.length]),
            confirmLabel: T("common.deletePermanently"),
            danger: true,
            acknowledge: true,
            acknowledgeLabel: T("common.understandCannotUndone"),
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
            (payload) => purgeSuccessHint(T("mutations.permanentlyDeletedSessions", [ids.length]), T("mutations.permanentlyDeletedOfficialSessions", [ids.length]), payload),
            (payload) => purgeFailureHint(T("common.deletePermanently"), payload),
          );
          return;
        }
        const parts = [];
        if (workspaces.length > 0) parts.push(T("mutations.workspacesRegistrationDeletedSessionsGoUngrouped", [workspaces.length]));
        if (folders.length > 0) parts.push(T("mutations.foldersContentsMoveOneLevel", [folders.length]));
        if (ids.length > 0) parts.push(T("mutations.sessionsDeleteWithChoice", [ids.length]));
        if (shortcuts.length > 0) parts.push(T("mutations.shortcutsFileStays", [shortcuts.length]));
        const doneParts = [];
        if (workspaces.length > 0) doneParts.push(T("mutations.deletedWorkspaces", [workspaces.length]));
        if (folders.length > 0) doneParts.push(T("mutations.deletedFolders", [folders.length]));
        if (ids.length > 0) doneParts.push(T("mutations.movedSessionsBin", [ids.length]));
        if (shortcuts.length > 0) doneParts.push(T("mutations.removedShortcuts", [shortcuts.length]));
        // A session still open in DSH is refused before its payload moves, so the question names
        // those rows and tells the user to close them in DSH first. Count the rows the delete acts on.
        const running = ids.filter((id) => sessionsById.get(id)?.running === true).length;
        const warning = running > 0 ? " " + T("mutations.themRunningDeletingInterruptsThemFirst", [running]) : "";
        const options = {
          title: T("common.delete"),
          message: deleteConfirmationMessage(parts.join(T("mutations.and")), warning),
          confirmLabel: T("common.delete"),
          danger: true,
        };
        // Only a batch with sessions can skip the bin. The answer is normalised because the plain confirm (folders
        // or workspaces alone) still returns a boolean.
        const answer = ids.length > 0 ? await dialogs.deleteConfirm(options) : await dialogs.confirm(options);
        const confirmed = answer === true || answer?.confirmed === true;
        const direct = ids.length > 0 && answer?.direct === true;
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
            trashed = direct
              ? await binWrite("POST", "/purge", { ids, direct: true })
              : await binWrite("POST", "/trash", { ids });
            // Only a recycle-bin stop is restorable. A direct delete has already removed its official payloads,
            // so it never becomes an undo entry; partially failed official deletions stay recoverable in the bin.
            if (!direct) {
              undoStack.current.push({
                label: T("mutations.restoredSessions", [ids.length]),
                run: () => binWrite("POST", "/restore", { ids }),
              });
            }
          }
          setChecked(new Set());
          return trashed;
        }, (payload) => {
          if (!direct) return doneParts.join(T("mutations.item"));
          // The host reports what it actually removed (a parent may cascade to bound children), so count the
          // purged list rather than the rows originally checked. Structural removals keep their own descriptions.
          const removed = Array.isArray(payload?.purged) ? payload.purged.length : ids.length;
          const withSessions = (sessionDone) =>
            [
              ...(workspaces.length > 0 ? [T("mutations.deletedWorkspaces", [workspaces.length])] : []),
              ...(folders.length > 0 ? [T("mutations.deletedFolders", [folders.length])] : []),
              ...(ids.length > 0 ? [sessionDone] : []),
              ...(shortcuts.length > 0 ? [T("mutations.removedShortcuts", [shortcuts.length])] : []),
            ].join(T("mutations.item"));
          return purgeSuccessHint(
            withSessions(T("mutations.permanentlyDeletedSessions", [removed])),
            withSessions(T("mutations.permanentlyDeletedOfficialSessions", [removed])),
            payload,
          );
        }, direct ? (payload) => purgeFailureHint(T("common.deletePermanently"), payload) : (payload) => binFailureHint(T("common.delete"), payload));
      }, [
        binFailureHint,
        describeError,
        dialogs,
        folderTargets,
        idsToActOn,
        workspaceTargets,
        mutate,
        purgeFailureHint,
        purgeSuccessHint,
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
          setHint(named ? T("mutations.nothingRestored") : T("mutations.selectSessionRestore"));
          return;
        }
        mutate(async () => {
          const restored = await binWrite("POST", "/restore", { ids });
          // Only sessions the host actually restored get an undo entry: re-deleting a
          // skipped one would delete something else.
          if (Array.isArray(restored?.restored) && restored.restored.length > 0) {
            undoStack.current.push({
              label: T("mutations.deletedSessions", [restored.restored.length]),
              run: () => binWrite("POST", "/trash", { ids: restored.restored }),
            });
          }
          return restored;
        }, T("mutations.restoredSessions", [ids.length]), (payload) => binFailureHint(T("common.restore"), payload));
      }, [binFailureHint, idsToActOn, mutate]);

      const emptyTrashNow = useCallback(async () => {
        const count = allSessions.filter((session) => session.trashed).length;
        if (count === 0) {
          setHint(T("mutations.trashAlreadyEmpty"));
          return;
        }
        const confirmed = await dialogs.confirm({
          title: T("common.emptyTrash"),
          message: T("mutations.emptyTrashSessionsDeletedGoodLogsHistory", [count]),
          confirmLabel: T("mutations.empty"),
          danger: true,
          acknowledge: true,
          acknowledgeLabel: T("common.understandCannotUndone"),
        });
        if (!confirmed) return;
        mutate(
          () => binWrite("POST", "/trash/empty", {}),
          (payload) => purgeSuccessHint(T("mutations.trashEmptied"), T("mutations.trashEmptiedOfficial"), payload),
          (payload) => purgeFailureHint(T("common.emptyTrash"), payload),
        );
      }, [allSessions, dialogs, mutate, purgeFailureHint, purgeSuccessHint]);

      const toggleFlag = useCallback(
        (flag) => {
          if (targets.length === 0) {
            setHint(T("common.selectSessionFirst"));
            return;
          }
          // A delegation is part of its parent's run, so the flag belongs on the parent.
          if (blockedByBinding(targets)) return;
          // pinned/todo are shortcut containers: this adds or deletes a pointer, the session
          // file is untouched in both directions.
          const container = flag === "favorite" ? FIXED.favorites : FIXED.todos;
          const currentValue = sessionsById.get(targets[0])?.[flag] === true;
          const next = !currentValue;
          const what = flag === "favorite" ? T("common.favorites") : T("common.toDo");
          mutate(async () => {
            for (const id of targets) {
              const existing = shortcutFor(container, id);
              if (next && !existing) {
                await apiSend("POST", "/shortcuts", { parent: container, kind: "session", targetId: id });
              } else if (!next && existing) {
                await apiSend("DELETE", `/shortcuts/${encodeURIComponent(existing)}`);
              }
            }
          }, next ? T("mutations.added", [what]) : T("mutations.removedFrom", [what]));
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
            setHint(T("common.selectSomethingActFirst"));
            return;
          }
          const container = flag === "favorite" ? FIXED.favorites : FIXED.todos;
          const what = flag === "favorite" ? T("common.favorites") : T("common.toDo");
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
          }, already ? T("mutations.removedFrom", [what]) : T("mutations.added", [what]));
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
          }, T("mutations.addedLibrary", [tag]));
        },
        [mutate, sessionsById],
      );

      const dropTag = useCallback(
        (tag) => {
          if (!tag) return;
          mutate(() => apiSend("DELETE", `/tags/${encodeURIComponent(tag)}`), T("mutations.removedLibrary", [tag]));
        },
        [mutate],
      );

      // Dropping a container is its own transaction (13g-hook-drag-and-drop.js).
      const { moveNodeTo, moveNodesTo, canDropHere, moveNodeHere } = useDragAndDrop({ mutate, tree, setHint });
