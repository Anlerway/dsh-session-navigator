/** Shared constants: the client needs `API_PREFIX`, the host registers its routes under it, and fixed tree node ids appear on both sides. */

/** HTTP prefix the host registers on `ctx.webServer`. */
export const API_PREFIX = "/session-navigator/api";

/** Plugin id: used by DSH's loader and its client module loader. */
export const PLUGIN_ID = "dsh-session-navigator";

/** Public project page: the update check derives its GitHub API URL from it, and the settings page's Star / Issue links and the README point at it; a second hardcoded copy would be a project link that rots. */
export const REPO_URL = "https://github.com/Anlerway/dsh-session-navigator";

/** Fixed tree node ids: never moved, never deleted; the rest of the tree is user content. */
export const FIXED_NODES = Object.freeze({
  root: "f-root",
  /** All sessions — every live session, read-only; the root node itself holds no sessions. */
  all: "f-all",
  favorites: "f-favorites",
  todos: "f-todos",
  trash: "f-trash",
  ungrouped: "f-ungrouped",
});

/** Id prefix used when DSH's own workspaces are projected into nodes. */
export const WORKSPACE_NODE_PREFIX = "w-";
