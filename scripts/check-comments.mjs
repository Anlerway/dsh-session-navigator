#!/usr/bin/env node
/**
 * Comment-budget gate (v1.1): rules live in RULES, prose spec in docs/comment-style.md.
 * Reports only, never rewrites; the answer is delete or shorten, not rephrase to pass.
 * Exit: 0 no error, 1 errors (warnings too under --strict), 2 bad argument.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SKIP_DIRS = new Set(["node_modules", ".git", ".tmp", "lib", "release", "vendor", "archive"]);
const EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
/** Han/Kana/Hangul: comments must be English-only, so any of these is a violation. */
const CJK = /[\u3400-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;

const RULES = [
  { id: "header-too-long", level: "error", hint: "文件头最多 5 行；把细节留在注释指向的模块里" },
  { id: "block-too-long", level: "error", hint: "内部函数最多 5 行注释；带 @param/@returns 的文档块按公共 API 计" },
  { id: "unowned-marker", level: "error", hint: "写上责任人 NAME(owner)、@owner 或 issue 编号" },
  { id: "meta", level: "error", hint: "作者、日期、修改记录交给 Git" },
  { id: "template", level: "error", hint: "删掉复述参数名的 @param/@returns 填充" },
  { id: "code-out", level: "error", hint: "注释掉的代码用 Git 保存" },
  { id: "non-english", level: "error", hint: "注释一律英文；中文只出现在文档和字符串里" },
  { id: "line-by-line", level: "warning", hint: "连续逐行注释；合并成一段或删除" },
  { id: "density", level: "warning", hint: "注释密度超过 1:10；优先重构代码或合并注释" },
];

/** Walk .js/.mjs/.cjs under dir, skipping generated and vendored trees. */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) walk(full, out);
    else if (info.isFile() && EXTENSIONS.has(extname(name))) out.push(full);
  }
  return out;
}

/**
 * `//` inside strings and regexes is not a comment, so scan char by char instead of by line.
 * @param {string} text
 * @returns {object[]}
 */
function scanComments(text) {
  const comments = [];
  const n = text.length;
  let index = 0;
  let line = 1;
  const advance = (to) => {
    while (index < to && index < n) {
      if (text[index] === "\n") line += 1;
      index += 1;
    }
  };
  const endOfLine = (from) => {
    let at = from;
    while (at < n && text[at] !== "\n") at += 1;
    return at;
  };
  const endOfBlock = (from) => {
    let at = from;
    while (at < n && !(text[at] === "*" && text[at + 1] === "/")) at += 1;
    return Math.min(at + 2, n);
  };
  const afterChar = new Set("(,=:[!&|?{};+-*%<>~^".split(""));
  const afterWord = new Set([
    "await", "case", "delete", "do", "else", "in", "instanceof", "new", "of",
    "return", "throw", "typeof", "void", "yield",
  ]);
  let previous = "";
  let word = "";
  const opensRegex = () => {
    if (previous === "") return true;
    if (afterChar.has(previous)) return true;
    return /[A-Za-z0-9_$]/.test(previous) && afterWord.has(word);
  };

  if (text.startsWith("#!")) advance(endOfLine(0));

  while (index < n) {
    const ch = text[index];
    if (ch === "/" && text[index + 1] === "/") {
      const start = line;
      const end = endOfLine(index);
      const body = text.slice(index, end);
      advance(end);
      comments.push({ kind: "line", start, end: start, body });
      continue;
    }
    if (ch === "/" && text[index + 1] === "*") {
      const start = line;
      const end = endOfBlock(index + 2);
      const body = text.slice(index, end);
      advance(end);
      comments.push({ kind: "block", start, end: line, body });
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      index += 1;
      while (index < n && text[index] !== quote) {
        if (text[index] === "\\") index += 1;
        if (text[index] === "\n") line += 1;
        index += 1;
      }
      index += 1;
      previous = quote;
      word = "";
      continue;
    }
    if (ch === "/" && opensRegex()) {
      let at = index + 1;
      let closed = false;
      while (at < n && text[at] !== "\n") {
        if (text[at] === "\\") {
          at += 2;
          continue;
        }
        if (text[at] === "/") {
          closed = true;
          break;
        }
        at += 1;
      }
      if (closed) {
        index = at + 1;
        while (index < n && /[a-z]/i.test(text[index])) index += 1;
        previous = "/";
        word = "";
        continue;
      }
    }
    if (ch === "\n") {
      line += 1;
      index += 1;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      word = (/[A-Za-z0-9_$]/.test(text[index - 1] ?? "") ? word : "") + ch;
      previous = ch;
      index += 1;
      continue;
    }
    if (!/\s/.test(ch)) {
      previous = ch;
      word = "";
    }
    index += 1;
  }
  return comments;
}

/** A comment block counts as API documentation when it carries tags or sits on an exported symbol. */
function isApiDoc(lines, comment, commentsByEnd) {
  const text = comment.body;
  if (/@(?:typedef|template|type|callback|enum)\b/.test(text)) return true;
  // `@param`/`@returns`/`@throws` are type inputs the checker (`checkJs`) consumes, not prose to
  // trim, so such a block gets the API-doc budget: no line limit and no density charge.
  if (/@(?:param|returns?|throws)\b/.test(text)) return true;
  if (comment.kind !== "block") return false;
  for (let at = comment.end; at < lines.length; at += 1) {
    const next = lines[at];
    if (next.trim() === "") continue;
    if (commentsByEnd.has(at + 1)) continue;
    return /^\s*(?:export\b|"[A-Z]+\s+\/)/.test(next);
  }
  return false;
}

const OWNS_MARKER = /^\s*(?:\([^)\n]+\)|\[[^\]\n]+\]|@[A-Za-z0-9_.-]+|:\s*(?:#\d+|https?:\/\/\S+)|—\s*\S+)/u;
const TEMPLATE_PARAM = /@param\s+\{?[^}\s]*\}?\s+(\w+)\s+\1\b|@returns?\s+\{?[^}]*\}?\s*(?:返回值|结果|Return value|The result|结果值)\s*$/i;
const META = /@(author|date|since|version|created)\b|作者[:：]|创建日期|修改记录|变更历史|Changelog:/i;

/**
 * @param {string} file absolute path
 * @returns {object[]} violations
 */
function checkFile(file) {
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const comments = scanComments(text);
  const commentLines = new Set();
  const ends = new Set();
  for (const comment of comments) {
    for (let at = comment.start; at <= comment.end; at += 1) commentLines.add(at);
    ends.add(comment.end);
  }
  const relativePath = relative(ROOT, file).replaceAll("\\", "/");
  const violations = [];
  const report = (line, rule, snippet) => {
    const spec = RULES.find((entry) => entry.id === rule);
    violations.push({ file: relativePath, line, rule, level: spec?.level ?? "error", text: snippet, hint: spec?.hint ?? "" });
  };

  // Public-API docs are exempt from the line limit and from the density budget.
  const apiDocs = new Set();
  for (const comment of comments) if (isApiDoc(lines, comment, ends)) apiDocs.add(comment);
  // The header is the first comment in the file (one shebang line may precede it).
  const header = comments[0]?.start === 1 || comments[0]?.start === 2 ? comments[0] : null;

  for (const comment of comments) {
    const length = comment.end - comment.start + 1;
    if (comment === header) {
      if (length > 5) report(comment.start, "header-too-long", `header ${length} lines`);
    } else if (length > 5 && !apiDocs.has(comment)) {
      report(comment.start, "block-too-long", `${length}-line block`);
    }
    if (/\b(TODO|FIXME|HACK)\b/.test(comment.body)) {
      const rest = comment.body.replace(/.*?\b(?:TODO|FIXME|HACK)\b/s, "");
      if (!OWNS_MARKER.test(rest)) report(comment.start, "unowned-marker", comment.body.split("\n")[0].trim());
    }
    if (CJK.test(comment.body)) report(comment.start, "non-english", comment.body.split("\n")[0].trim().slice(0, 80));
    if (META.test(comment.body)) report(comment.start, "meta", META.exec(comment.body)[0]);
    if (TEMPLATE_PARAM.test(comment.body)) report(comment.start, "template", TEMPLATE_PARAM.exec(comment.body)[0]);
    if (comment.kind === "line") {
      const statement = comment.body.replace(/^\/\/+\s?/, "").trim();
      if (LOOKS_LIKE_CODE.test(statement) && !/[\u4e00-\u9fff]/.test(statement)) {
        report(comment.start, "code-out", statement.slice(0, 80));
      }
    }
  }

  // Line-by-line: how many `//` comments sit right above code within a 12-line window.
  const annotating = [];
  for (const comment of comments) {
    if (comment.kind !== "line" || !/^\s*\/\/\s*\S/.test(comment.body)) continue;
    let at = comment.end + 1;
    while (at <= lines.length && lines[at - 1].trim() === "") at += 1;
    if (at <= lines.length && !commentLines.has(at)) annotating.push(comment.start);
  }
  for (let at = 3; at <= annotating.length; at += 1) {
    if (annotating[at - 1] - annotating[at - 3] <= 12) report(annotating[at - 1], "line-by-line", lines[annotating[at - 1] - 1].trim().slice(0, 80));
  }

  let code = 0;
  for (let at = 1; at <= lines.length; at += 1) {
    if (!commentLines.has(at) && lines[at - 1].trim() !== "") code += 1;
  }
  let budgeted = commentLines.size;
  for (const comment of apiDocs) budgeted -= comment.end - comment.start + 1;
  const density = code > 0 ? budgeted / code : 0;
  if (density > 0.1) report(0, "density", `${(density * 100).toFixed(0)}% (${budgeted}/${code})`);

  return violations;
}

/** Statement-shaped line comments: `// if (!user) return x;`, `// await save();`. */
const LOOKS_LIKE_CODE =
  /^(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|^(?:if|for|while|switch|return|throw|await|yield|function|class|export|import|try|catch)\b.*(?:[;{(]|=>)|^[A-Za-z_$][\w$.]*\s*=\s*[^;]+;$|^[A-Za-z_$][\w$.]*\([^)]*\)\s*;$/;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  const help = ["node scripts/check-comments.mjs [--strict] [--json] [PATH...]", "", "  --strict  warning 也按失败计", "  --json    JSON 输出", ""];
  for (const rule of RULES) help.push(`  ${rule.level.padEnd(7)} ${rule.id} — ${rule.hint}`);
  process.stdout.write(`${help.join("\n")}\n`);
  process.exit(0);
}
const unknownFlag = args.find((arg) => arg.startsWith("-") && !["--strict", "--json"].includes(arg));
if (unknownFlag) {
  process.stderr.write(`未知参数：${unknownFlag}（--help 查看用法）\n`);
  process.exit(2);
}
const json = args.includes("--json");
const strict = args.includes("--strict");
const explicit = args.filter((arg) => !arg.startsWith("--"));

/** Each argument may be a file, a directory, or missing (the read rule reports it). */
const expand = (path) => {
  const full = path.match(/^[A-Za-z]:|^\//) ? path : join(ROOT, path);
  return existsSync(full) && statSync(full).isDirectory() ? walk(full) : [full];
};
const files = explicit.length > 0 ? explicit.flatMap(expand) : walk(ROOT);
let violations = [];
for (const file of files) {
  try {
    violations = violations.concat(checkFile(file));
  } catch (error) {
    violations.push({ file, line: 0, rule: "read", level: "error", text: String(error?.message ?? error), hint: "" });
  }
}
violations.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));

const errors = violations.filter((entry) => entry.level === "error");
const warnings = violations.filter((entry) => entry.level === "warning");
if (json) {
  process.stdout.write(JSON.stringify({ errors: errors.length, warnings: warnings.length, violations }, null, 2) + "\n");
} else {
  for (const entry of violations) {
    process.stdout.write(`${entry.file}:${entry.line}: ${entry.rule} — ${entry.text}\n`);
  }
  process.stdout.write(`注释规范：${errors.length} error / ${warnings.length} warning，扫描 ${files.length} 个文件\n`);
}
process.exitCode = errors.length > 0 || (strict && warnings.length > 0) ? 1 : 0;
