/**
 * The warm PowerShell child (see src/host/reveal-agent.js) is a daemon, and a
 * daemon with piped stdio holds the event loop open: a process that merely answered
 * GET /library would never exit. One unref per handle keeps the suite from stalling.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const AGENT = pathToFileURL(join(HERE, "..", "src", "host", "reveal-agent.js")).href;

/** PowerShell only exists on Windows; the agent is never started elsewhere. */
const windows = process.platform === "win32";

test("a warmed reveal agent does not keep its parent process alive", { skip: !windows && "reveal-agent.js only spawns on Windows" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "se-reveal-agent-"));
  const script = join(dir, "warm.mjs");
  writeFileSync(
    script,
    [
      `import { warmRevealAgent } from ${JSON.stringify(AGENT)};`,
      `warmRevealAgent("Write-Output '#R:none#'");`,
      `console.log("warmed");`,
    // No process.exit: the check is that the event loop drains on its own.
    ].join("\n"),
    "utf8",
  );

  /** @type {{ code: number | null, signal: string | null, stdout: string, stderr: string, timedOut: boolean }} */
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 20_000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });

  rmSync(dir, { recursive: true, force: true });

  assert.equal(result.timedOut, false, "the warm-up held the process open for 20s; the agent's child and pipes must be unref'd");
  assert.equal(result.code, 0, "the warm-up exited with " + result.code + ": " + result.stderr);
  assert.match(result.stdout, /warmed/, "the script did not reach its own last line");
});

test("one request is one line, and a returned guard leaves the agent alive", { skip: !windows && "reveal-agent.js only spawns on Windows" }, async () => {
  const { revealWithAgent } = await import("../src/host/reveal-agent.js");
  // The guard shape the Windows reveal script uses: answer, then `return`. A
  // second request proves the process is still the same warm one — with `exit`
  // there the agent would be gone and this would reject.
  const script = "if ($true) { '#R:behind#'; return }";
  assert.equal(await revealWithAgent(script, join("C:", "work", "alpha"), ""), "behind");
  assert.equal(await revealWithAgent(script, join("C:", "work", "beta"), ""), "behind");
});
