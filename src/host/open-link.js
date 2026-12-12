/**
 * Open a project page in the browser from the host: the panel inherits the host
 * page's popup rules and the detached window denies `window.open`. The target is
 * an allowlist, not a free URL — the routes carry no token, so anything else is a 400.
 */

import { spawn } from "node:child_process";

import { REPO_URL } from "../constants.js";
import { codedError } from "../store/sidecar.js";
import { psQuote } from "./fsutil.js";

/**
 * Every link this route may open; star and the repository are one page on
 * purpose — GitHub has no "star this" URL, and the repo page holds the button.
 */
export const LINK_TARGETS = Object.freeze({
  repo: REPO_URL,
  star: REPO_URL,
  issues: `${REPO_URL}/issues`,
  releases: `${REPO_URL}/releases`,
});

/** How long one opener strategy may take before its answer stops mattering. */
const ATTEMPT_TIMEOUT_MS = 4_000;

/**
 * Opener strategies for one platform, in order: Windows a bare ShellExecute (`rundll32`) then `Start-Process`, darwin `open`, Linux `xdg-open` then `gio`.
 * @param {string} platform
 * @param {string} url
 * @returns {{ command: string, args: string[] }[]}
 */
function strategiesFor(platform, url) {
  if (platform === "win32") {
    return [
      { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] },
      // `Start-Process` rather than `cmd /c start`: the latter re-parses the URL
      // and treats `&` as a command separator.
      {
        command: "powershell.exe",
        args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", `Start-Process '${psQuote(url)}'`],
      },
    ];
  }
  if (platform === "darwin") return [{ command: "open", args: [url] }];
  return [
    { command: "xdg-open", args: [url] },
    { command: "gio", args: ["open", url] },
  ];
}

/**
 * Run one opener detached with no stdio; the exit code is the answer, since a strategy that merely started proves nothing.
 * @param {{ command: string, args: string[] }} strategy
 * @param {typeof spawn} spawnImpl
 * @returns {Promise<{ ok: true } | { ok: false, reason: string }>}
 *
 */
function attempt(strategy, spawnImpl) {
  const { command, args } = strategy;
  return new Promise((resolve) => {
    let child = null;
    let settled = false;
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        child?.unref?.();
      } catch {
        /* already gone */
      }
      resolve(outcome);
    };
    const fail = (reason) => settle({ ok: false, reason: `${command}: ${reason}` });
    const timer = setTimeout(() => {
      // Still running after four seconds. That is not a failure to report: a
      // slow shell is no reason to complain over a page that did open, and a
      // second strategy would open it twice.
      settle({ ok: true });
    }, ATTEMPT_TIMEOUT_MS);
    if (typeof timer.unref === "function") timer.unref();

    try {
      child = spawnImpl(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    } catch (error) {
      fail(error?.message ?? String(error));
      return;
    }
    child.once("error", (error) => fail(error?.message ?? String(error)));
    child.once("exit", (code, signal) => {
      if (code === 0) settle({ ok: true });
      else fail(signal ? `killed by ${signal}` : `exited ${code}`);
    });
  });
}

/**
 * Hand a URL to the platform's default browser. Every strategy is tried in turn;
 * if none succeeds the error names the URL so the panel can show it to the user.
 *
 * @param {string} url
 * @param {{ spawnImpl?: typeof spawn, platform?: string }} [options] injected for tests
 * @returns {Promise<void>}
 */
export async function openInBrowser(url, options = {}) {
  const spawnImpl = typeof options.spawnImpl === "function" ? options.spawnImpl : spawn;
  const platform = typeof options.platform === "string" ? options.platform : process.platform;
  const reasons = [];
  for (const strategy of strategiesFor(platform, url)) {
    const outcome = await attempt(strategy, spawnImpl);
    if (outcome.ok) return;
    reasons.push(outcome.reason);
  }
  throw codedError("open-failed", `cannot open ${url} (${reasons.join("; ")})`);
}

/**
 * Open one of the allowlisted pages.
 *
 * @param {unknown} target one of `LINK_TARGETS`
 * @param {{ open?: (url: string) => Promise<void> }} [options] injected opener (tests)
 * @returns {Promise<{ target: string, url: string, opened: true }>}
 */
export async function openLink(target, options = {}) {
  const key = String(target ?? "");
  const url = Object.prototype.hasOwnProperty.call(LINK_TARGETS, key) ? LINK_TARGETS[key] : null;
  if (!url) {
    throw codedError("bad-request", `unknown link target: ${key || "(none)"}`);
  }
  const open = typeof options.open === "function" ? options.open : openInBrowser;
  await open(url);
  return { target: key, url, opened: true };
}
