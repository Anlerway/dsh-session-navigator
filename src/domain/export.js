/**
 * dsh-session-navigator — export one session as a conversation. Content sits on different fields
 * per event type, tool calls appear both as a block and as an event, most `user/message`s are DSH's
 * injected context, and a surface op masks a span without deleting it; nothing said is dropped.
 */

/**
 * @typedef {object} ExportOptions
 * @property {"md" | "jsonl"} format
 * @property {boolean} [includeTools] tool calls in Markdown; on unless `false`
 * @property {boolean} [includeToolResults] tool output in Markdown; on unless `false`
 * @property {number} [toolResultLimit] characters of one result kept in Markdown
 * @property {boolean} [includeReasoning] reasoning blocks; off unless `true`
 */

/** The longest seq range one surface operation may claim. */
const MAX_MASKED_RANGE = 100_000;

/** Characters of one tool result kept in a Markdown export. */
const MD_RESULT_LIMIT = 4_000;

/** `data.source.kind` of a message a human actually typed. */
const HUMAN_SOURCE = "user";

/** `data.source.kind` values that carry DSH's condensation of earlier turns. */
const CHECKPOINT_SOURCES = new Set(["compact-checkpoint"]);

/**
 * Which seqs are still visible after every surface operation.
 *
 * DSH v4 logs write exactly one shape — `{op: "replace", startSeq, endSeq}`, usually a single seq
 * — and across 130 real logs it is the only op that ever appears. A later op can mask an earlier
 * one, so the result is a union. Ranges are not trusted: `endSeq` is capped, because
 * `{startSeq: 1, endSeq: 1000000000}` would otherwise iterate a billion times on the request thread.
 *
 * @param {any[]} events
 * @returns {Set<number>} seqs a later replace-style op overwrote
 */
export function maskedSeqs(events) {
  /** @type {Set<number>} */
  const masked = new Set();

  const addRange = (from, to) => {
    const start = Number(from);
    if (!Number.isFinite(start)) return;
    // A range that names only its start hides that one seq (requiring both ends computed NaN).
    const last = Number.isFinite(Number(to)) ? Number(to) : start;
    if (last < start) return;
    const end = Math.min(last, start + MAX_MASKED_RANGE - 1);
    for (let seq = start; seq <= end; seq += 1) masked.add(seq);
  };

  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const op = event.surfaceOp;
    // Every other surface op in those logs is the string "append", which masks nothing.
    if (op && typeof op === "object" && op.op === "replace") {
      addRange(op.startSeq, op.endSeq);
    }
  }
  return masked;
}

// Reported, not applied: a pruned event is still part of what was said, and hiding it is how an
// export ends up missing whole stretches of a long session. The count goes into the export header.
/**
 * @param {any[]} events
 * @returns {Set<number>}
 */
function prunedSeqs(events) {
  /** @type {Set<number>} */
  const pruned = new Set();
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    if (event.type !== "compaction/prune" && event.type !== "compaction/summary") continue;
    const data = event.data ?? {};
    if (Array.isArray(data.shadowedSeqs)) {
      for (const seq of data.shadowedSeqs) if (Number.isFinite(Number(seq))) pruned.add(Number(seq));
    }
    const range = data.shadowedRange;
    if (range && typeof range === "object") {
      // `{start, end}` is what the 61 real `compaction/prune` records carry.
      const from = Number(range.start ?? NaN);
      const to = Number(range.end ?? NaN);
      if (Number.isFinite(from) && Number.isFinite(to) && to >= from) {
        for (let seq = from; seq <= Math.min(to, from + MAX_MASKED_RANGE - 1); seq += 1) pruned.add(seq);
      }
    }
  }
  return pruned;
}

/**
 * Flatten one content block list into `{ text, reasoning, tools }`.
 *
 * @param {any} content
 * @returns {{ text: string, reasoning: string, tools: any[] }}
 */
export function blocksOf(content) {
  const parts = Array.isArray(content) ? content : typeof content === "string" ? [{ type: "text", text: content }] : [];
  let text = "";
  let reasoning = "";
  const tools = [];
  for (const block of parts) {
    if (!block || typeof block !== "object") continue;
    const type = block.type ?? "";
    if (type === "text") text += String(block.text ?? "");
    else if (type === "reasoning") reasoning += String(block.text ?? "");
    else if (type === "tool-call") tools.push(block);
    // Dropping everything else would make a message whose only blocks are images or tool results
    // vanish from both formats; whatever a block can say in words is kept, and an image leaves a
    // marker so the turn is visibly there.
    else if (typeof block.text === "string") text += block.text;
    else if (type === "image") text += "![图片]";
  }
  return { text, reasoning, tools };
}

// Two carriers, split by who wrote the event: the model's own messages keep their blocks in
// `data.message.content` (`assistant/message`, `tool/result`, `system/message`), while events DSH
// constructs — `user/message`, `tool/ptc-dispatch` — put them straight on `data.content`.
/**
 * @param {any} data
 * @returns {any[]}
 */
function contentBlocksOf(data) {
  const content = data?.message?.content ?? data?.content ?? null;
  if (Array.isArray(content)) return content;
  if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }];
  return [];
}

// Every one of 268,208 real events stamps itself with `time`; the 120 without a stamp are
// `session` headers, which never reach a turn.
/**
 * @param {any} event
 * @returns {number | null}
 */
function atOf(event) {
  const time = event?.time;
  return Number.isFinite(time) ? Number(time) : null;
}

// `tool/call.arguments` is always a JSON *string*; keeping the raw text as well means a log that
// holds malformed JSON still exports what it holds.
/**
 * @param {any} raw
 * @returns {{ raw: any, value: any }}
 */
function argumentsOf(raw) {
  if (typeof raw !== "string") return { raw, value: raw ?? null };
  try {
    return { raw, value: JSON.parse(raw) };
  } catch {
    return { raw, value: raw };
  }
}

// A blocked list reading the tool-call label forty times in a row says nothing about what the agent was
// doing; the command or path does.
/**
 * @param {any} args
 * @param {number} [limit]
 * @returns {string}
 */
function toolHint(args, limit = 72) {
  const value = args && typeof args === "object" ? args : null;
  if (!value) return "";
  for (const key of ["description", "command", "path", "file_path", "pattern", "query", "prompt", "url", "name"]) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim() !== "") return clip(candidate, limit);
  }
  for (const candidate of Object.values(value)) {
    if (typeof candidate === "string" && candidate.trim() !== "") return clip(candidate, limit);
  }
  return "";
}

/**
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
function clip(text, limit) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  const points = Array.from(flat);
  // By code point: `.slice` can split a surrogate pair and render as garbage.
  return points.length <= limit ? flat : `${points.slice(0, limit).join("")}…`;
}

/**
 * @param {string} role
 * @param {number | null} at
 * @param {number | null} seq
 * @returns {any}
 */
function blankTurn(role, at, seq) {
  return { role, at, seq, text: "", reasoning: "", images: 0, parts: [], tools: [] };
}

/**
 * Turn the event stream into the conversation, with the counters that let the export say what it
 * left out. Consecutive assistant messages belong to one turn: a step that only calls a tool has no
 * words of its own, and cutting a turn at every step turned one answer into a dozen empty headers.
 *
 * @param {any[]} events
 * @returns {{
 *   turns: any[],
 *   omitted: { system: number, developer: number, context: number, contextKinds: [string, number][], orphanResults: number },
 *   compacted: number,
 *   replaced: number,
 *   checkpoints: number,
 * }}
 */
export function collectTurns(events) {
  const masked = maskedSeqs(events);
  // Reported only: `masked` filters nothing out (see the module comment) — it marks where to write
  // the "replaced by a summary" note.
  const pruned = prunedSeqs(events);
  /** @type {any[]} */
  const turns = [];
  /** @type {Map<string, any>} */
  const byCallId = new Map();
  /** @type {Map<string, number>} */
  const contextKinds = new Map();
  const omitted = { system: 0, developer: 0, context: 0, contextKinds: /** @type {[string, number][]} */ ([]), orphanResults: 0 };
  let compacted = 0;
  let replaced = 0;
  let checkpoints = 0;
  /** True while walking a span a later surface operation replaced. */
  let inReplaced = false;
  /** @type {any} */
  let current = null;

  const startAssistant = (at, seq) => {
    const turn = blankTurn("assistant", at, seq);
    turns.push(turn);
    current = turn;
    return turn;
  };
  const assistantTurn = (at, seq) => (current && current.role === "assistant" ? current : startAssistant(at, seq));
  const addText = (turn, text) => {
    const value = typeof text === "string" ? text : "";
    if (value.trim() === "") return;
    turn.parts.push({ kind: "text", text: value });
  };
  const addTool = (turn, source) => {
    // A `tool/call` event names the call `callId`; the same call as a block inside an assistant
    // message names it `id`. No log uses a third spelling.
    const callId = source?.callId ?? source?.id ?? null;
    if (typeof callId === "string" && callId !== "" && byCallId.has(callId)) return byCallId.get(callId);
    const args = argumentsOf(source?.arguments ?? null);
    const entry = {
      kind: "tool",
      callId: typeof callId === "string" && callId !== "" ? callId : null,
      name: String(source?.name ?? "tool"),
      raw: args.raw,
      args: args.value,
      result: null,
      isError: false,
    };
    turn.parts.push(entry);
    turn.tools.push(entry);
    if (entry.callId) byCallId.set(entry.callId, entry);
    return entry;
  };

  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const seq = Number.isFinite(event.seq) ? Number(event.seq) : null;
    // A replaced event was condensed into a later checkpoint; it was not deleted, and it is still
    // part of what was said, so it stays behind one note that marks where the original record
    // gives way to DSH's compression of it.
    if (seq !== null && masked.has(seq)) {
      replaced += 1;
      if (!inReplaced) {
        inReplaced = true;
        current = null;
        const note = blankTurn("note", atOf(event), seq);
        note.parts.push({ kind: "text", text: "以下片段后来被上下文压缩摘要替换；原始记录仍保留在此。" });
        turns.push(note);
      }
    } else {
      inReplaced = false;
    }
    if (seq !== null && pruned.has(seq)) compacted += 1;

    const type = event.type ?? "";
    const data = event.data ?? {};
    const at = atOf(event);

    if (type === "user/message") {
      const kind = typeof data.source?.kind === "string" ? data.source.kind : "";
      // A checkpoint is DSH's own condensation of everything before it: machine written, but the
      // only remaining record of that span in the model's context, so it is exported and labelled.
      if (CHECKPOINT_SOURCES.has(kind)) {
        const turn = blankTurn("checkpoint", at, seq);
        const text = blocksOf(contentBlocksOf(data)).text;
        if (text.trim() !== "") turn.parts.push({ kind: "text", text });
        turns.push(turn);
        current = null;
        checkpoints += 1;
        continue;
      }
      // No `source` at all means an older log, where every user message was the user. Anything else
      // that is not `user` is DSH talking to itself: runtime context, timestamps, skill catalogues.
      if (kind !== "" && kind !== HUMAN_SOURCE) {
        omitted.context += 1;
        contextKinds.set(kind, (contextKinds.get(kind) ?? 0) + 1);
        continue;
      }
      const blocks = contentBlocksOf(data);
      const turn = blankTurn("user", at, seq);
      const { text } = blocksOf(blocks);
      for (const block of blocks) if (block && typeof block === "object" && block.type === "image") turn.images += 1;
      if (text.trim() !== "") turn.parts.push({ kind: "text", text });
      turns.push(turn);
      current = null;
      continue;
    }

    if (type === "assistant/message") {
      const turn = assistantTurn(at, seq);
      for (const block of contentBlocksOf(data)) {
        if (!block || typeof block !== "object") continue;
        const kind = block.type ?? "";
        if (kind === "text") addText(turn, String(block.text ?? ""));
        else if (kind === "reasoning") turn.reasoning += String(block.text ?? "");
        else if (kind === "tool-call") addTool(turn, block);
        else if (typeof block.text === "string") addText(turn, block.text);
        else if (kind === "image") turn.images += 1;
      }
      continue;
    }

    // The same call, once as a block (above) and once as its own event: the event is where a build
    // that streams blocks leaves the final arguments.
    if (type === "tool/call") {
      addTool(assistantTurn(at, seq), data);
      continue;
    }

    if (type === "tool/result") {
      // The result carries its call id on the message, not on the event.
      const callId = data.message?.toolCallId ?? null;
      const entry = typeof callId === "string" ? byCallId.get(callId) : null;
      const result = blocksOf(contentBlocksOf(data)).text;
      if (entry) {
        entry.result = result;
        entry.isError = data.message?.isError === true;
      } else if (result.trim() !== "") {
        // A result whose call was pruned away or written by another build: keep the output on a
        // turn of its own rather than dropping real content.
        const turn = assistantTurn(at, seq);
        turn.parts.push({ kind: "tool", callId: null, name: "(未知工具)", raw: null, args: null, result, isError: data.message?.isError === true });
        turn.tools.push(turn.parts[turn.parts.length - 1]);
        omitted.orphanResults += 1;
      }
      continue;
    }

    if (type === "system/message") omitted.system += 1;
    else if (type === "developer/message") omitted.developer += 1;
  }

  for (const turn of turns) {
    turn.text = turn.parts
      .filter((part) => part.kind === "text")
      .map((part) => part.text)
      .join("\n\n");
    turn.reasoning = turn.reasoning.trim();
  }
  omitted.contextKinds = [...contextKinds.entries()].sort((a, b) => b[1] - a[1]);
  return { turns, omitted, compacted, replaced, checkpoints };
}

/**
 * Turn the event stream into ordered turns.
 *
 * @param {any[]} events
 * @returns {any[]}
 */
export function turnsOf(events) {
  return collectTurns(events).turns;
}

/**
 * @param {any} value
 * @returns {string}
 */
function stamp(value) {
  if (!Number.isFinite(value) || value <= 0) return "";
  const date = new Date(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// An export that silently drops 1400 injected context messages looks identical to one that lost
// them to a bug; saying the counts out loud is what makes the difference checkable.
/**
 * @param {{ system: number, developer: number, context: number, contextKinds: [string, number][], orphanResults: number }} omitted
 * @param {number} compacted
 * @param {number} replaced
 * @param {number} checkpoints
 * @returns {string[]}
 */
function omissionFacts(omitted, compacted, replaced, checkpoints) {
  const facts = [];
  if (omitted.context > 0) {
    const kinds = omitted.contextKinds
      .slice(0, 6)
      .map(([kind, count]) => `${kind} ${count}`)
      .join("、");
    facts.push(`- 已省略上下文注入：${omitted.context} 条（${kinds}${omitted.contextKinds.length > 6 ? "、…" : ""}）`);
  }
  if (omitted.system > 0) facts.push(`- 已省略系统提示：${omitted.system} 条`);
  if (omitted.developer > 0) facts.push(`- 已省略工具清单变更：${omitted.developer} 条`);
  if (checkpoints > 0) facts.push(`- 上下文压缩摘要：${checkpoints} 段（由 DSH 生成，非用户原话）`);
  if (replaced > 0) facts.push(`- 被压缩摘要替换的片段：${replaced} 个事件（原始记录仍按顺序保留在本导出中）`);
  if (compacted > 0) facts.push(`- 曾被剪出上下文：${compacted} 个事件（内容仍在）`);
  return facts;
}

/**
 * Render a session as Markdown: the title a heading, every turn a labelled section, tool calls
 * collapsible detail blocks. Tool output is cut at `toolResultLimit` characters per result — a real
 * session holds megabytes of command output, and a file nobody can scroll is not an export.
 *
 * @param {{ header: any, events: any[] }} artifact
 * @param {{ title?: string } & ExportOptions} options
 * @returns {string}
 */
export function toMarkdown(artifact, options) {
  const { turns, omitted, compacted, replaced, checkpoints } = collectTurns(artifact?.events ?? []);
  const header = artifact?.header ?? {};
  const title = options?.title || header.title || header.cwd || header.id || "session";
  const includeTools = options?.includeTools !== false;
  const includeResults = options?.includeToolResults !== false;
  const includeReasoning = options?.includeReasoning === true;
  const resultLimit = Number.isFinite(options?.toolResultLimit) ? Math.max(0, Number(options?.toolResultLimit)) : MD_RESULT_LIMIT;

  const userTurns = turns.filter((turn) => turn.role === "user").length;
  const assistantTurns = turns.filter((turn) => turn.role === "assistant").length;
  const toolCalls = turns.reduce((sum, turn) => sum + turn.tools.length, 0);

  const lines = [];
  lines.push(`# ${String(title).replace(/\r?\n/g, " ")}`);
  lines.push("");
  const facts = [];
  if (header.id) facts.push(`- 会话 id：\`${header.id}\``);
  if (header.cwd) facts.push(`- 工作目录：\`${header.cwd}\``);
  if (Number.isFinite(header.createdAt)) facts.push(`- 创建时间：${stamp(header.createdAt)}`);
  facts.push(`- 用户消息：${userTurns} 条 · 助手回合：${assistantTurns} 段 · 工具调用：${toolCalls} 次`);
  facts.push(...omissionFacts(omitted, compacted, replaced, checkpoints));
  lines.push(...facts);
  lines.push("");
  lines.push("---");
  lines.push("");

  for (const turn of turns) {
    if (turn.role === "note") {
      lines.push(`> ⚠ ${turn.text.trim()}`);
      lines.push("");
      continue;
    }
    const label = turn.role === "user" ? "用户" : turn.role === "checkpoint" ? "上下文压缩摘要" : "助手";
    const when = stamp(turn.at);
    lines.push(`## ${label}${when ? ` · ${when}` : ""}`);
    lines.push("");
    if (turn.role === "checkpoint") {
      lines.push("_（本段由 DSH 自动生成，不是用户原话）_");
      lines.push("");
    }
    if (includeReasoning && turn.reasoning) {
      lines.push("> 思考");
      for (const line of turn.reasoning.split(/\r?\n/)) lines.push(`> ${line}`);
      lines.push("");
    }
    for (const part of turn.parts) {
      if (part.kind === "text") {
        lines.push(part.text.trim());
        lines.push("");
        continue;
      }
      if (!includeTools) continue;
      const hint = toolHint(part.args);
      lines.push(`<details><summary>工具调用 · ${part.name}${hint ? ` — ${hint}` : ""}</summary>`);
      lines.push("");
      const shown = part.args === null || part.args === undefined ? part.raw : part.args;
      lines.push("~~~json");
      lines.push(typeof shown === "string" ? shown : (JSON.stringify(shown, null, 2) ?? "null"));
      lines.push("~~~");
      lines.push("");
      if (includeResults && typeof part.result === "string" && part.result !== "") {
        const body = part.result;
        const points = Array.from(body);
        const cut = points.length > resultLimit;
        lines.push(part.isError ? "**输出（错误）**" : "**输出**");
        lines.push("");
        lines.push("~~~");
        lines.push(cut ? points.slice(0, resultLimit).join("") : body);
        lines.push("~~~");
        if (cut) lines.push(`_（已截断：共 ${points.length} 字符，完整输出见 JSONL 导出）_`);
        lines.push("");
      }
      lines.push("</details>");
      lines.push("");
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Render a session as JSONL: one turn per line, plus a header line. This is not the raw log — it is
 * the *conversation*, which is what a JSONL consumer wants to re-ingest, with every tool call's full
 * arguments and full output kept.
 *
 * @param {{ header: any, events: any[] }} artifact
 * @param {ExportOptions} [options]
 * @returns {string}
 */
export function toJsonl(artifact, options) {
  const { turns, omitted, compacted, replaced, checkpoints } = collectTurns(artifact?.events ?? []);
  const header = artifact?.header ?? {};
  const includeTools = options?.includeTools !== false;
  const includeReasoning = options?.includeReasoning === true;
  const lines = [
    JSON.stringify({
      type: "session",
      id: header.id ?? null,
      title: header.title ?? null,
      cwd: header.cwd ?? null,
      createdAt: header.createdAt ?? null,
      turns: turns.filter((turn) => turn.role !== "note").length,
      tools: turns.reduce((sum, turn) => sum + turn.tools.length, 0),
      omitted: { ...omitted, compacted, replaced, checkpoints },
    }),
  ];
  for (const turn of turns) {
    // The replaced-span note is a reading aid for the Markdown file; a JSONL consumer wants
    // messages, and the counts above already tell it the story.
    if (turn.role === "note") continue;
    lines.push(
      JSON.stringify({
        type: "message",
        role: turn.role,
        at: turn.at,
        text: turn.text,
        ...(includeReasoning && turn.reasoning ? { reasoning: turn.reasoning } : {}),
        ...(includeTools && turn.tools.length > 0
          ? {
              tools: turn.tools.map((tool) => ({
                name: tool.name,
                arguments: tool.args ?? tool.raw,
                ...(typeof tool.result === "string" && tool.result !== "" ? { result: tool.result } : {}),
                ...(tool.isError ? { isError: true } : {}),
              })),
            }
          : {}),
      }),
    );
  }
  return lines.join("\n") + "\n";
}

/**
 * A filesystem-safe file name for one export.
 *
 * @param {any} header
 * @param {string} title
 * @param {"md" | "jsonl"} format
 * @returns {string}
 */
export function exportFileName(header, title, format) {
  const cleaned = String(title || header?.title || header?.id || "session")
    .replace(/[\\/:*?"<>|\r\n]+/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  // Truncate by code point, not by UTF-16 unit: `.slice(0, 80)` cut an emoji in half and left a
  // lone surrogate, which the download route's `encodeURIComponent` rejected as a 500.
  const base = Array.from(cleaned).slice(0, 80).join("") || "session";
  return `${base}.${format === "jsonl" ? "jsonl" : "md"}`;
}
