#!/usr/bin/env node
/**
 * The dead-code gate, over the two things a machine decides exactly: an unused import (never named again off its line)
 * and an unused export (no other file under src/test/scripts references it). src/client is skipped — its fragments end
 * up in one scope inside lib/client.js, so "no call site here" is a false positive; name/inject/apply are exempt.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const asJson = process.argv.includes("--json");

/** Entry symbols the host picks up by name, so no source file ever references them. */
const ENTRY_EXPORTS = new Set(["name", "inject", "apply", "Config"]);

const problems = [];

/** Comments become spaces of the same length, so an `import ... from ...` written inside one counts as no import. */
function maskComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/[^\n]*/g, (line, lead) => lead + " ".repeat(line.length - lead.length));
}

function jsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (["node_modules", ".git", "lib"].includes(entry.name)) continue;
      out.push(...jsFiles(path));
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs")) {
      out.push(path);
    }
  }
  return out;
}

const rel = (file) => relative(ROOT, file).split("\\").join("/");
const srcFiles = jsFiles(join(ROOT, "src"));
const corpusFiles = [...srcFiles, ...jsFiles(join(ROOT, "test")), ...jsFiles(join(ROOT, "scripts"))];
const texts = new Map(corpusFiles.map((file) => [file, readFileSync(file, "utf8")]));

// ── Rule A: unused imports ───────────────────────────────────────────────────
let importCount = 0;
for (const file of srcFiles) {
  const text = maskComments(texts.get(file));
  for (const match of text.matchAll(/^import\s+([^;]*?)\s+from\s+"[^"]*";?/gm)) {
    const clause = match[1];
    const locals = [];
    const braces = clause.match(/\{([^}]*)\}/);
    if (braces) {
      for (const part of braces[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/).pop();
        if (name) locals.push(name);
      }
    }
    const head = clause.split("{")[0];
    for (const part of head.split(",")) {
      const name = part.trim().replace(/^\*\s*as\s+/, "");
      if (name && name !== "*") locals.push(name);
    }
    const rest = text.replace(match[0], " ".repeat(match[0].length));
    for (const local of locals) {
      importCount += 1;
      const used = new RegExp("\\b" + local.replace(/\$/g, "\\$") + "\\b").test(rest);
      if (!used) problems.push(rel(file) + " imports " + local + ", which the file never uses");
    }
  }
}

// ── Rule B: exports nothing outside references ───────────────────────────────
let exportCount = 0;
for (const file of srcFiles) {
  if (rel(file).startsWith("src/client/")) continue;
  const text = maskComments(texts.get(file));
  const names = new Set();
  for (const match of text.matchAll(/^export\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(match[1]);
  for (const match of text.matchAll(/^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/gm)) names.add(match[1]);
  for (const match of text.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name && name !== "default") names.add(name);
    }
  }
  for (const name of names) {
    exportCount += 1;
    if (ENTRY_EXPORTS.has(name) && rel(file) === "src/index.js") continue;
    const pattern = new RegExp("\\b" + name.replace(/\$/g, "\\$") + "\\b");
    let referenced = false;
    for (const other of corpusFiles) {
      if (other === file) continue;
      if (pattern.test(texts.get(other))) { referenced = true; break; }
    }
    if (!referenced) problems.push(rel(file) + " exports " + name + ", which nothing outside the file references");
  }
}

// Reading nothing back is not a pass.
if (srcFiles.length < 100) problems.push("only " + srcFiles.length + " source files scanned; the walk is probably broken");
if (importCount < 300) problems.push("only " + importCount + " imported names seen; the import parser is probably broken");

if (asJson) {
  console.log(JSON.stringify({ ok: problems.length === 0, files: srcFiles.length, imports: importCount, exports: exportCount, problems }, null, 2));
} else if (problems.length > 0) {
  for (const problem of problems) console.log("error: " + problem);
  console.log("check-deadcode: " + problems.length + " problem(s) across " + srcFiles.length + " files");
} else {
  console.log("check-deadcode: " + srcFiles.length + " files, " + importCount + " imports, " + exportCount + " exports, nothing unreferenced");
}
process.exit(problems.length === 0 ? 0 : 1);
