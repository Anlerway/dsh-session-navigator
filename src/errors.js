/**
 * The one error-code table: a row is a code's HTTP status plus a Chinese and an English sentence, and both statusFor and
 * messageFor read that same row. Two spellings of one failure each get a row that normalizeCode folds into one lookup
 * key, and test/routes-contract.test.mjs pins every row so a new code cannot quietly become a 500.
 */

/**
 * @typedef {object} ErrorCode
 * @property {number} status HTTP status this code is answered with.
 * @property {string} zh sentence shown in a Chinese window.
 * @property {string} en sentence shown in an English window.
 */

/**
 * Every error code the host can answer with. zh / en reuse the panel's existing sentences (lib/client.js › describeError)
 * and codes the panel never named use the host's own wording, so messageFor never leaks a stack or English into a
 * Chinese window.
 *
 * @type {Record<string, ErrorCode>}
 */
export const ERROR_CODES = {
  // ── 400: the request itself is malformed; nothing was written ─────────────
  "bad-request": {
    status: 400,
    zh: "请求参数有误，请检查后重试",
    en: "The request was malformed; check it and try again",
  },
  "gateway/bad-request": {
    status: 400,
    zh: "DSH 拒绝了这个操作：参数不合法",
    en: "DSH refused the operation: the arguments are not valid",
  },
  "session/title-invalid": {
    status: 400,
    zh: "标题不可用：不能为空，也不能被 DSH 拒绝",
    en: "That title is not accepted: it cannot be blank",
  },
  "workspace/name-conflict": {
    status: 400,
    zh: "已有同名工作区",
    en: "A workspace with that name already exists",
  },
  "subagent-unsupported": {
    status: 400,
    zh: "子智能体跟随父会话，不能单独操作：请选择父会话",
    en: "Subagents follow their parent and cannot be acted on alone: pick the parent session",
  },
  // Purging data without the confirmation word, or with the wrong one: the request is malformed and nothing was deleted.
  "confirm-required": {
    status: 400,
    zh: "确认词不正确，什么都没有删除",
    en: "The confirmation word did not match; nothing was deleted",
  },
  // The path `borrowed` was given is not a runtime this plugin can launch, or it sits in its own data directory.
  "component-borrow-invalid": {
    status: 400,
    zh: "借用的运行时不可用：它不在别的插件里，或就在本插件的数据目录中",
    en: "That runtime cannot be borrowed: it is not another plugin\u2019s, or it sits inside this plugin\u2019s data directory",
  },

  // ── 404: the thing named does not exist (any more) ────────────────────────
  "session/not-found": {
    status: 404,
    zh: "这个会话不存在，或已经被永久删除",
    en: "This session does not exist, or was purged",
  },
  "session-not-found": {
    status: 404,
    zh: "这个会话不存在，或已经被永久删除",
    en: "This session does not exist, or was purged",
  },
  "SESSION_SEARCH_SESSION_NOT_FOUND": {
    status: 404,
    zh: "这个会话不存在，或已经被永久删除",
    en: "This session does not exist, or was purged",
  },
  // Search request rejected by DSH before it touched the index.
  "SESSION_SEARCH_INVALID_QUERY": {
    status: 400,
    zh: "搜索词不能为空，也不能包含空字符",
    en: "The search text must not be empty or contain NUL characters",
  },
  "SESSION_SEARCH_INVALID_FILTER": {
    status: 400,
    zh: "DSH 不接受这次搜索的范围或字段",
    en: "DSH rejected the search scope or fields",
  },
  "SESSION_SEARCH_INVALID_LIMIT": {
    status: 400,
    zh: "搜索条数上限无效，请使用 DSH 允许范围内的正整数",
    en: "The result limit must be a positive integer within the range DSH allows",
  },
  "workspace/not-found": {
    status: 404,
    zh: "目标工作区不存在，或它的目录已经失效",
    en: "That workspace is gone, or its folder no longer exists",
  },
  "workspace-not-found": {
    status: 404,
    zh: "目标工作区不存在，或它的目录已经失效",
    en: "That workspace is gone, or its folder no longer exists",
  },
  "node-not-found": {
    status: 404,
    zh: "这个位置已经不存在了，刷新后再试",
    en: "That place is gone \u2014 refresh and try again",
  },
  "trash-not-found": {
    status: 404,
    zh: "回收站里已经没有这个会话了",
    en: "That session is no longer in the trash",
  },
  // A media route asked for a file that was never uploaded: an ordinary 404, not the 500 of not-found (that one is a
  // file the plugin itself needs).
  "wallpaper-not-found": {
    status: 404,
    zh: "还没有设置自定义壁纸",
    en: "No custom wallpaper has been set",
  },
  "component-not-installed": {
    status: 404,
    zh: "独立弹窗需要先下载Electron 组件，已改用浮窗：设置 → 会话资源管理器 → Electron 组件",
    en: "The separate window needs the Electron component, so the panel is used instead: Settings → Session Navigator → Electron component",
  },

  // ── 409: the request was fine, the state it assumed was not ───────────────
  "target-exists": {
    status: 409,
    zh: "目标位置已有同名会话，未覆盖",
    en: "A session with that name is already there; nothing was overwritten",
  },
  "session-active": {
    status: 409,
    zh: "这个会话仍在 DSH 中打开；请先在 DSH 中关闭它，再移到回收站或永久删除",
    en: "This session is still open in DSH; close it in DSH before moving it to the trash or deleting it permanently",
  },
  "session-busy": {
    status: 409,
    zh: "会话目录还被别的进程占用，暂时移不动；稍等几秒再试一次",
    en: "Another process still holds the session folder, so it cannot be moved yet; try again in a moment",
  },
  "session-corrupt": {
    status: 409,
    zh: "这个会话的文件读不出来，DSH 也打不开它",
    en: "This session\u2019s files cannot be read; DSH cannot open it either",
  },
  "revision-conflict": {
    status: 409,
    zh: "数据已被其他窗口修改，已重新载入，请再试一次",
    en: "Another window changed the data; reloaded \u2014 please try again",
  },
  // Search service failures. The plugin no longer owns an index it could repair in their place.
  "SESSION_SEARCH_ABORTED": {
    status: 408,
    zh: "搜索已取消",
    en: "The search was cancelled",
  },
  "SESSION_SEARCH_CLOSED": {
    status: 503,
    zh: "DSH 的会话搜索服务已关闭，请稍后重试",
    en: "DSH's session search service is closed; try again later",
  },
  "SESSION_SEARCH_DISABLED": {
    status: 503,
    zh: "当前 DSH 没有启用会话正文搜索",
    en: "Session content search is not enabled in DSH",
  },
  "SESSION_SEARCH_INDEX_FAILED": {
    status: 503,
    zh: "DSH 的会话搜索索引暂时不可用，请稍后重试",
    en: "DSH's session search index is temporarily unavailable; try again later",
  },
  "SESSION_SEARCH_INVALID_CONFIG": {
    status: 500,
    zh: "DSH 的会话搜索配置无效",
    en: "DSH's session search configuration is invalid",
  },
  "SESSION_SEARCH_SOURCE_UNAVAILABLE": {
    status: 503,
    zh: "DSH 暂时读不到会话来源，请稍后重试",
    en: "DSH cannot read the session source right now; try again later",
  },
  // The tag library is full: the write is valid, but a slot has to be freed first.
  "tag-library-full": {
    status: 409,
    zh: "标签库满了，先删掉一个标签再来",
    en: "The tag library is full; remove a tag first",
  },
  "datadir-same": {
    status: 409,
    zh: "目标目录就是当前数据目录，不需要迁移",
    en: "The target is already the data directory; there is nothing to migrate",
  },
  "datadir-not-empty": {
    status: 409,
    zh: "目标目录不是空的，迁移没有开始",
    en: "The target directory is not empty; the migration did not start",
  },
  "migration-in-progress": {
    status: 409,
    zh: "数据目录正在迁移，暂时不能写入",
    en: "A data-directory migration is running; writes are paused",
  },
  // The data directory is a drive root or inside DSH's own tree, so the whole purge is refused rather than half done.
  "reset-refused": {
    status: 409,
    zh: "这个目录是磁盘根目录或 DSH 自己的目录，已拒绝清空",
    en: "That directory is a drive root or inside DSH\u2019s own tree, so the purge was refused",
  },
  "component-busy": {
    status: 409,
    zh: "Electron 组件正在下载或安装，等它结束再来",
    en: "The Electron component is busy downloading or installing; try again when it finishes",
  },
  "component-in-use": {
    status: 409,
    zh: "Electron 组件正在使用，先关掉独立窗口",
    en: "The Electron component is in use; close the separate window first",
  },
  "workspace/session-active": {
    status: 409,
    zh: "这个工作区里还有开着的会话，先关掉它们",
    en: "That workspace still has open sessions; close them first",
  },
  // DSH did not drop the session from its workspace list, so the move was rolled back and nothing changed.
  "registry-detach-failed": {
    status: 409,
    zh: "DSH 没有把这个会话从工作区列表里移除，删除已撤销",
    en: "DSH did not drop the session from its workspace list, so the delete was undone",
  },
  // The path in the workspace record and the one on disk are different strings, and DSH compares realpaths with `!==`
  // (workspace/src/entity.ts:152), so no header is accepted: the workspace record is what is wrong.
  "workspace-path-mismatch": {
    status: 409,
    zh: "目标工作区的路径和磁盘上的真实路径对不上，DSH 认不出这个目录；删掉这个工作区再重新添加一次即可",
    en: "That workspace’s stored path no longer matches the folder on disk, so DSH cannot accept it; remove the workspace and add it again",
  },
  // Having nothing to do is an answer, not a failed request.
  "nothing-pending": {
    status: 409,
    zh: "所有会话都已经有描述和标签了",
    en: "Every session already has a description and tags",
  },
  // No field ticked, or no generated result yet: both are configuration states, not a malformed request.
  "ai/no-fields": {
    status: 409,
    zh: "没有勾选任何要生成的字段",
    en: "No field was selected to generate",
  },
  "nothing-to-apply": {
    status: 409,
    zh: "没有可应用的内容：生成结果还是空的",
    en: "Nothing to apply: the generated fields are still empty",
  },

  // ── 507: the write was right, the volume had no room ──────────────────────
  "component-disk-full": {
    status: 507,
    zh: "磁盘空间不够，Electron 组件下载不完",
    en: "Not enough disk space to finish downloading the Electron component",
  },
  "disk-full": {
    status: 507,
    zh: "磁盘空间不够，写入没有完成",
    en: "The disk is full; the write did not complete",
  },

  // ── 501: this build has the route, not the capability behind it ────────────
  "capability-missing": {
    status: 501,
    zh: "这个 DSH 版本没有提供这项能力",
    en: "This DSH build does not provide that capability",
  },
  // The same holds for 501: the plugin can summarize, this profile has no model to summarize with.
  "llm-unavailable": {
    status: 501,
    zh: "没有可用的模型：先在设置里配置一个",
    en: "No model is available: configure one in Settings",
  },

  // ── 413: one batch is bounded ─────────────────────────────────────────────
  // A batch is bounded: a 500-session library must not queue a job that outlives the window that started it.
  "too-many": {
    status: 413,
    zh: "一次最多处理这么多会话，请分批",
    en: "Too many sessions in one batch; split it up",
  },

  // ── 401: the provider's credential is the thing to fix ────────────────────
  "llm/MISSING_CREDENTIAL": {
    status: 401,
    zh: "这个模型没有配置凭据",
    en: "No credential is configured for this model",
  },
  "llm/INVALID_CREDENTIAL": {
    status: 401,
    zh: "模型凭据无效",
    en: "The model credential is invalid",
  },
  "llm/AUTH": {
    status: 401,
    zh: "模型服务拒绝了这个凭据",
    en: "The model provider refused the credential",
  },

  // ── 429: the provider is throttling, not the plugin ───────────────────────
  "llm/RATE_LIMIT": {
    status: 429,
    zh: "模型正在限流，稍后再试",
    en: "The model provider is rate-limiting; try again later",
  },
  "llm/QUOTA": {
    status: 429,
    zh: "模型额度用完了",
    en: "The model quota is used up",
  },
  "llm/ACCOUNT_QUOTA": {
    status: 429,
    zh: "账号额度用完了",
    en: "The account quota is used up",
  },

  // ── 422: the request was understood, the answer cannot be used ────────────
  "llm/CONTEXT_WINDOW_EXCEEDED": {
    status: 422,
    zh: "这段会话比模型的上下文窗口还长",
    en: "This session is longer than the model\u2019s context window",
  },
  "llm/empty": {
    status: 422,
    zh: "模型没有返回任何内容",
    en: "The model returned nothing",
  },
  // Tools only, none of them given to it, not a word written: as unusable as an empty answer.
  "llm/tool-only": {
    status: 422,
    zh: "模型只调用了工具，没有写出内容",
    en: "The model only called tools and wrote nothing",
  },
  "llm/no-finish": {
    status: 422,
    zh: "模型没有正常结束这次回答",
    en: "The model did not finish its answer",
  },
  "nothing-to-summarize": {
    status: 422,
    zh: "没有可总结的内容",
    en: "There is nothing to summarize",
  },
  // The answer was not the requested object shape, twice in a row.
  "ai/bad-answer": {
    status: 422,
    zh: "模型返回的格式不对，不能用",
    en: "The model answered in a shape this plugin cannot use",
  },

  // ── 403 / 415: the request was not allowed to be a write at all ───────────
  "cross-site": {
    status: 403,
    zh: "这个写入来自别的网站，已拒绝",
    en: "The write came from another site and was refused",
  },
  "unsupported-media-type": {
    status: 415,
    zh: "写入请求必须使用 application/json",
    en: "Writes must be sent as application/json",
  },

  // ── 502: an upstream did not answer, not the plugin ───────────────────────
  "update-unreachable": {
    status: 502,
    zh: "连不上更新服务器，稍后再试",
    en: "The update server could not be reached; try again later",
  },
  "open-failed": {
    status: 502,
    zh: "系统没能打开这个位置",
    en: "The system could not open that location",
  },

  // ── 500: the plugin's own fault, said plainly ─────────────────────────────
  "move-incomplete": {
    status: 500,
    zh: "移动没有全部完成，没处理到的会话还在原处",
    en: "The move did not finish; the sessions it did not reach are unchanged",
  },
  "move-rollback-failed": {
    status: 500,
    zh: "移动失败，回滚也没能做完，请检查工作区目录",
    en: "The move failed and the rollback did not complete; check the workspace folders",
  },
  "trash-rollback-failed": {
    status: 500,
    zh: "删除没有完成，会话已经进了回收站，可以恢复",
    en: "The delete did not finish; the session is in the bin and can be restored",
  },

  // ── Official DSH deletion: the trash backup stays until DSH confirms removal ─
  // These failures describe a recoverable state: the original trash entry is kept for retry, restoration or reconciliation.
  "official-path-unsafe": {
    status: 500,
    zh: "回收站记录的原始会话位置不在 DSH 的会话目录内，已拒绝调用官方删除；回收站备份仍在",
    en: "The recorded original session location is outside DSH\u2019s sessions folder, so official deletion was refused; the trash backup is still there",
  },
  "official-delete-busy": {
    status: 409,
    zh: "另一个删除操作正在处理这个回收站条目，请等它结束再试",
    en: "Another deletion is already handling this trash entry; wait for it to finish and try again",
  },
  "official-copy-exists": {
    status: 409,
    zh: "DSH 的会话位置已有同名会话，没有调用删除；回收站备份仍在",
    en: "DSH already has a stored session at that location, so it was not deleted; the trash backup is still there",
  },
  "official-staging-conflict": {
    status: 409,
    zh: "原会话位置已有冲突的暂存副本或标记，没有覆盖；回收站备份仍在",
    en: "DSH\u2019s session location already has a conflicting staging copy or marker; nothing was overwritten and the trash backup is still there",
  },
  "official-staging-incomplete": {
    status: 500,
    zh: "暂存副本和回收站备份不一致，没有调用 DSH 删除；回收站备份仍在",
    en: "The staged copy does not match the trash backup, so DSH deletion was not requested; the trash backup is still there",
  },
  "official-delete-failed": {
    status: 500,
    zh: "DSH 没有完成永久删除；回收站备份仍在，可以重试或恢复",
    en: "DSH did not complete the permanent deletion; the trash backup is still there, so you can retry or restore it",
  },
  "official-delete-unconfirmed": {
    status: 500,
    zh: "DSH 没有确认删除根会话；回收站备份仍在，请重试或核对回收站",
    en: "DSH did not confirm deleting the root session; the trash backup is still there, so retry or reconcile the trash",
  },
  "official-delete-pending": {
    status: 409,
    zh: "官方删除尚未确认完成；回收站备份、暂存副本和记录都已保留，请重试或核对回收站",
    en: "DSH\u2019s deletion has not been confirmed; the trash backup, staged copy and journal were kept for retry or reconciliation",
  },
  "official-delete-journal": {
    status: 500,
    zh: "官方删除记录无法读取或写入；回收站备份仍在，请检查数据目录后重试或核对回收站",
    en: "The official deletion receipt could not be read or written; the trash backup is still there. Check the data folder, then retry or reconcile the trash",
  },
  "official-backup-delete-failed": {
    status: 500,
    zh: "DSH 已删除会话，但回收站备份未能移除；请重试删除或核对回收站",
    en: "DSH deleted the session, but its trash backup could not be removed; retry deletion or reconcile the trash entry",
  },

  // ── 500: internal faults, named so they are not anonymous ────────────────
  // The store, the component manager and the changelog reader throw when the disk disagrees with them; they are in the
  // table so messageFor can say why in the user's language, and the contract tests can tell an unmapped bug from a
  // deliberate server fault.
  "component-cancelled": {
    status: 500,
    zh: "Electron 组件的下载已取消",
    en: "The Electron component download was cancelled",
  },
  "component-checksum": {
    status: 500,
    zh: "Electron 组件下载后校验不通过，请重试",
    en: "The downloaded Electron component failed its checksum; try again",
  },
  "component-download-failed": {
    status: 500,
    zh: "Electron 组件下载失败",
    en: "The Electron component could not be downloaded",
  },
  "component-download-too-large": {
    status: 500,
    zh: "Electron 组件的下载体积超出预期，已停止",
    en: "The Electron component download exceeded the expected size and was stopped",
  },
  "component-extract-failed": {
    status: 500,
    zh: "Electron 组件解压失败",
    en: "The Electron component could not be unpacked",
  },
  "fork-failed": {
    status: 500,
    zh: "DSH 没有返回复制出来的会话",
    en: "DSH did not return the forked session",
  },
  "internal-error": {
    status: 500,
    zh: "插件内部出错，不是你的操作有问题",
    en: "The plugin failed internally; the request itself was fine",
  },
  "io-error": {
    status: 500,
    zh: "读写数据文件失败，请检查磁盘和权限",
    en: "A data file could not be read or written; check the disk and permissions",
  },
  "not-found": {
    status: 500,
    zh: "找不到需要的文件",
    en: "A required file is missing",
  },
  "sidecar-corrupt": {
    status: 500,
    zh: "数据文件内容已损坏，读不出来",
    en: "A data file is corrupt and cannot be parsed",
  },
  "sidecar-version": {
    status: 500,
    zh: "数据文件是更新版本写的，这个版本读不了",
    en: "A data file was written by a newer version than this build can read",
  },
  "too-large": {
    status: 500,
    zh: "文件太大，已拒绝读取",
    en: "The file is too large to read",
  },
  "ui-asset-missing": {
    status: 500,
    zh: "缺少独立窗口需要的文件",
    en: "A file the separate window needs is missing",
  },
  "webwallgl-download": {
    status: 502,
    zh: "WebWallGL 运行时下载失败，请检查网络后重试",
    en: "The WebWallGL runtime could not be downloaded; check the connection and try again",
  },
  "webwallgl-invalid": {
    status: 502,
    zh: "下载的 WebWallGL 运行时未通过完整性校验",
    en: "The downloaded WebWallGL runtime failed its integrity check",
  },
};

/** The status a code has no row for. */
const FALLBACK_STATUS = 500;

/**
 * Fold the two spellings into one lookup key, so a third spelling or an upper-case call still lands on the right row. The
 * result is for the table only (lower case, hyphens) and is never handed back to a client.
 *
 * @param {unknown} code
 * @returns {string} the folded key, or "" when there is no code at all
 */
export function normalizeCode(code) {
  const text = typeof code === "string" ? code.trim() : "";
  if (text === "") return "";
  return text.replaceAll("/", "-").toLowerCase();
}

/**
 * The lookup by folded key, built once; on a key collision the first row wins — throwing here would stop the plugin from
 * loading at all.
 *
 * @type {Map<string, ErrorCode>}
 */
const ROW_BY_KEY = new Map(Object.entries(ERROR_CODES).map(([code, entry]) => [normalizeCode(code), entry]));

/**
 * @param {unknown} code
 * @returns {ErrorCode | undefined}
 */
function rowFor(code) {
  if (typeof code !== "string") return undefined;
  const exact = ERROR_CODES[code];
  if (exact) return exact;
  return ROW_BY_KEY.get(normalizeCode(code));
}

/**
 * The HTTP status for a code: only codes a client can act on are not 500, everything else counts as a server fault.
 *
 * @param {string} code
 * @returns {number}
 */
export function statusFor(code) {
  return rowFor(code)?.status ?? FALLBACK_STATUS;
}

/**
 * The sentence for a code in the caller's UI language; a code without a row uses fallback (the host's own wording,
 * usually more specific), so an unknown code still says why instead of something generic.
 *
 * @param {string} code
 * @param {string} [fallback]
 * @param {"zh" | "en"} [lang] defaults to Chinese, the plugin primary language
 * @returns {string}
 */
export function messageFor(code, fallback, lang = "zh") {
  const entry = rowFor(code);
  if (entry) return lang === "en" ? entry.en : entry.zh;
  const text = typeof fallback === "string" ? fallback.trim() : "";
  if (text !== "") return text;
  return lang === "en" ? "The action failed - please try again" : "操作失败，请重试";
}
