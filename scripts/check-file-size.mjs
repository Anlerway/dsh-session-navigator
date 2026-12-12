#!/usr/bin/env node
/**
 * A per-file line budget: every hand-written source file has a ceiling, going over fails the run, and an exemption that
 * no longer needs its headroom must be gone (the table only shrinks). 1000 lines, the same number dsh-ops uses: a
 * thousand-line file is read by nobody as a whole and tests assert a few spots, so risk grows with the count.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_LIMIT = 1000;
const FRAGMENT_LIMIT = 2000;

/** The exemption table: path → { limit, reason, until }. `until` names the stage that removes the entry; without one it
 * is permanent and the reason has to carry it. It only shrinks: once a file is under DEFAULT_LIMIT the entry goes. */
const EXEMPTIONS = new Map([
  ["lib/client.js", {
    limit: Infinity,
    reason: "由 src/client/ 的分片拼接生成的产物，不手写（分片数见 manifest）",
    until: "长期（产物）",
  }],
  ["test/render-smoke.mjs", {
    limit: 1700,
    reason: "单文件冒烟脚本，不导出符号、不被任何人 import",
    until: "长期（脚本）",
  }],
]);

const CODE_DIRS = ["src", "test", "scripts"];
const SKIP_DIRS = new Set(["node_modules", "client", ".git"]);

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const limitFlag = args.indexOf("--limit");
const baseLimit = limitFlag === -1 ? DEFAULT_LIMIT : Number(args[limitFlag + 1]);

if (!Number.isFinite(baseLimit) || baseLimit < 100) {
  console.error("check-file-size: --limit needs a number >= 100");
  process.exit(2);
}

/** Collect the files to check: .js / .mjs / .cjs only, skipping artefacts and dependencies. */
function collect(dir, out) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) {
      if (!SKIP_DIRS.has(name)) collect(full, out);
      continue;
    }
    if (!/\.(m?js|cjs)$/.test(name)) continue;
    out.push(full);
  }
}

const files = [];
for (const dir of CODE_DIRS) collect(join(ROOT, dir), files);

/** Count lines, and count a final line with no trailing newline too (unlike `wc -l`, nothing is dropped here). */
function countLines(path) {
  const text = readFileSync(path, "utf8");
  if (!text) return 0;
  let lines = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) lines += 1;
  if (text.charCodeAt(text.length - 1) !== 10) lines += 1;
  return lines;
}

const over = [];
const stale = [];
let scanned = 0;

for (const full of files) {
  const path = relative(ROOT, full).split(sep).join("/");
  const lines = countLines(full);
  scanned += 1;
  const exempt = EXEMPTIONS.get(path);
  const limit = exempt ? exempt.limit : baseLimit;
  if (lines > limit) {
    over.push({
      path,
      lines,
      limit,
      reason: exempt ? exempt.reason : `超过 ${limit} 行预算`,
      until: exempt?.until ?? "应拆分",
    });
  } else if (exempt && lines <= baseLimit && exempt.limit !== Infinity) {
    stale.push({ path, lines, limit: exempt.limit, reason: exempt.reason });
  }
}

// Fragments have their own 2000-line ceiling: a fragment is the unit of concatenation, and one too coarse to read has
// lost the point of splitting it.
const fragments = [];
const fragDir = join(ROOT, "src", "client");
try {
  for (const name of readdirSync(fragDir)) {
    if (!name.endsWith(".js")) continue;
    const lines = countLines(join(fragDir, name));
    fragments.push({ path: `src/client/${name}`, lines });
    if (lines > FRAGMENT_LIMIT) {
      over.push({
        path: `src/client/${name}`,
        lines,
        limit: FRAGMENT_LIMIT,
        reason: "分片过大",
        until: `拆到 ${FRAGMENT_LIMIT} 行以内`,
      });
    }
  }
} catch {
  // A checkout without src/client (say a git archive subset) does not affect this gate.
}

if (asJson) {
  console.log(JSON.stringify({
    ok: over.length === 0 && stale.length === 0,
    scanned,
    baseLimit,
    fragments: fragments.length,
    over,
    stale,
  }, null, 2));
} else {
  for (const item of over) {
    console.log(`  OVER  ${item.path}  ${item.lines} 行 > ${item.limit}`);
    console.log(`        理由：${item.reason}；去路：${item.until}`);
  }
  for (const item of stale) {
    console.log(`  STALE ${item.path}  已回到 ${item.lines} 行（豁免上限 ${item.limit}），删除该条豁免`);
  }
  const biggest = [...files]
    .map((f) => ({ path: relative(ROOT, f).split(sep).join("/"), lines: countLines(f) }))
    .sort((a, b) => b.lines - a.lines)
    .slice(0, 3);
  console.log(
    `check-file-size: ${scanned} file(s), ${fragments.length} fragment(s), limit ${baseLimit}, ` +
    `${over.length} over, ${stale.length} stale (top: ${biggest.map((b) => `${b.path} ${b.lines}`).join(", ")})`,
  );
}

process.exit(over.length === 0 && stale.length === 0 ? 0 : 1);
