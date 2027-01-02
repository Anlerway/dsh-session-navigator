/**
 * Floating-panel search renders one ranked list across pinned, normal and archived groups:
 * folders, workspaces, session titles, tags, notes, then official content. Rows sharing a
 * rank keep the relative order they had before ranking.
 */
export function checkSearchPriority({ listPaneWith, findAll, hasClass, session, tree, evidenceScopes }) {
  const query = "needle";
  const base = Date.now();
  const priorityTree = {
    ...tree,
    nodes: {
      ...tree.nodes,
      "w-ws-1": { ...tree.nodes["w-ws-1"], name: "needle workspace", path: "C:\\needle" },
      "d-1": { ...tree.nodes["d-1"], name: "needle folder" },
    },
  };
  const prioritySession = (id, patch) => ({
    ...session, id, title: id, displayTitle: id, workspaceTitle: "project", cwd: "C:\\work",
    tags: [], note: "", pinned: false, archived: false, home: "w-ws-1",
    activityAt: base - 10_000, ...patch,
  });
  const sessions = [
    prioritySession("s-content", { title: "Reply body", pinned: true, activityAt: base }),
    prioritySession("s-note", { title: "Note holder", note: "needle note", activityAt: base - 1_000 }),
    prioritySession("s-tag", { title: "Tag holder", tags: ["needle-tag"], activityAt: base - 2_000 }),
    prioritySession("s-title", { title: "needle title", activityAt: base - 3_000 }),
    prioritySession("s-archived-title", { title: "needle archived", archived: true, activityAt: base - 4_000 }),
  ];
  const contentHits = {
    "s-content": { id: "s-content", sessionId: "s-content", field: "response", snippet: "needle in reply", match: { field: "response", seq: 42, time: 123, snippet: "needle in reply", highlights: [{ start: 0, end: 6 }] } },
  };
  const pane = listPaneWith({ sessions, tree: priorityTree, query, searchScopes: evidenceScopes, contentHits });
  const rows = findAll(pane, hasClass("se-sbtree-result"));
  const ids = rows.map((row) => row.props["data-id"]);
  const expected = ["d-1", "w-ws-1", "s-title", "s-archived-title", "s-tag", "s-note", "s-content"];
  if (JSON.stringify(ids) !== JSON.stringify(expected)) throw new Error("floating search must rank folders, workspaces, titles, tags, notes and content globally: " + ids.join(","));
  console.log("floating search priority ok:", ids.join(","));
}
