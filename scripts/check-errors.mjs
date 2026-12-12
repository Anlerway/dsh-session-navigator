#!/usr/bin/env node
/**
 * The error-code gate: a constructed code must exist in the table. It scans every `codedError(...)` argument in src
 * (both ternary arms) and every `error.code = "..."` assignment; a missing row is silent — statusFor falls to 500 and
 * messageFor throws English at a Chinese window. The reverse is not checked: `llm/*` spellings come from DSH itself.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ERROR_CODES } from "../src/errors.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const asJson = process.argv.includes("--json");

/** Comments become spaces of the same length, so line numbers stay put and a `codedError("x")` inside one is no site. */
function maskComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/[^\n]*/g, (line, lead) => lead + " ".repeat(line.length - lead.length));
}

/** Is a literal shaped like an error code: lower-case ASCII, `/` `-` `.` segments, or exactly a row of the table. */
function isCode(value) {
  if (value.length === 0 || value.length > 64) return false;
  if (/^[a-z][a-z0-9]*(?:[/.-][A-Za-z0-9_-]+)+$/.test(value)) return true;
  return Object.hasOwn(ERROR_CODES, value);
}

/** From `codedError(` to its matching close paren, spanning lines and skipping strings. */
function callSpan(text, start) {
  let depth = 1;
  let index = start;
  while (index < text.length && depth > 0) {
    const ch = text[index];
    if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      index += 1;
      while (index < text.length && text[index] !== quote) {
        if (text[index] === "\\") index += 1;
        index += 1;
      }
    }
    index += 1;
  }
  return index;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === "\n") line += 1;
  return line;
}

function jsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".git", "lib"].includes(entry.name)) continue;
      out.push(...jsFiles(path));
    } else if (entry.name.endsWith(".js")) {
      out.push(path);
    }
  }
  return out;
}

const files = jsFiles(join(ROOT, "src"));
/** @type {Map<string, string>} */
const produced = new Map();
const problems = [];

for (const file of files) {
  const raw = readFileSync(file, "utf8");
  const masked = maskComments(raw);
  const where = relative(ROOT, file).split("\\").join("/");

  let from = 0;
  while (true) {
    const at = masked.indexOf("codedError(", from);
    if (at < 0) break;
    const inner = masked.slice(at, callSpan(masked, at + "codedError(".length));
    for (const match of inner.matchAll(/"([^"\\]*)"|'([^'\\]*)'/g)) {
      const value = match[1] ?? match[2];
      if (!isCode(value)) continue;
      produced.set(value, where + ":" + lineOf(masked, at));
      if (!Object.hasOwn(ERROR_CODES, value)) problems.push(where + ":" + lineOf(masked, at) + " constructs " + value + ", which has no row in src/errors.js");
    }
    from = at + 1;
  }

  for (const match of masked.matchAll(/\.code\s*=\s*"([^"\\]*)"/g)) {
    const value = match[1];
    if (!isCode(value)) continue;
    produced.set(value, where + ":" + lineOf(masked, match.index));
    if (!Object.hasOwn(ERROR_CODES, value)) problems.push(where + ":" + lineOf(masked, match.index) + " assigns " + value + ", which has no row in src/errors.js");
  }
}

// If the scan itself matches nothing, the gate is only a green light with nothing behind it.
if (produced.size < 40) problems.push("the scan found only " + produced.size + " constructed codes; it is probably not reading src/");

if (asJson) {
  console.log(JSON.stringify({ ok: problems.length === 0, codes: [...produced.keys()].sort(), problems }, null, 2));
} else if (problems.length > 0) {
  for (const problem of problems) console.log("error: " + problem);
  console.log("check-errors: " + problems.length + " problem(s), " + produced.size + " code(s) constructed");
} else {
  console.log("check-errors: " + produced.size + " constructed code(s), every one has a row in src/errors.js");
}
process.exit(problems.length === 0 ? 0 : 1);
