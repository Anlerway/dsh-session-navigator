/**
 * "Is there a newer release?" — npm registry JSON, version ordering, and the one request.
 * `fetch` is injected, so the suite never talks to npm.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  checkUpdate,
  compareVersions,
  pluginVersion,
  resetUpdateCache,
} from "../src/host/update.js";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
const LATEST_URL = `https://registry.npmjs.org/${pkg.name}/latest`;

/** A fetch that answers once with a status and JSON body, and counts calls. */
function stubFetch(status, payload) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      status,
      json: async () => {
        if (payload instanceof Error) throw payload;
        return payload;
      },
    };
  };
  return { fetchImpl, calls };
}

test.beforeEach(() => {
  resetUpdateCache();
});

test("pluginVersion is the version in package.json, not a second copy", () => {
  assert.equal(pluginVersion(), pkg.version);
});

test("compareVersions orders releases the way a human reads them", () => {
  assert.equal(compareVersions("1.0.0", "1.0.0"), 0);
  assert.equal(compareVersions("v1.0.0", "1.0.0"), 0, "a leading v is presentation, not semantics");
  assert.equal(compareVersions("1.0.1", "1.0.0"), 1);
  assert.equal(compareVersions("0.9.9", "1.0.0"), -1);
  assert.equal(compareVersions("1.10.0", "1.9.0"), 1, "numeric, not lexicographic");
  assert.equal(compareVersions("1.0", "1.0.0"), 0, "a missing segment is a zero");
  // A prerelease sorts before the release it leads to: an rc must not be advertised as
  // newer than the release the user already runs.
  assert.equal(compareVersions("1.0.0-rc.1", "1.0.0"), -1);
  assert.equal(compareVersions("1.0.0", "1.0.0-rc.1"), 1);
});

test("the registry latest version is compared with this build, and the answer is cached", async () => {
  // One patch above whatever this checkout ships: a literal number here would stop
  // being "newer" the release after this was written.
  const newer = pkg.version.replace(/(\d+)$/, (_, n) => String(Number(n) + 1));
  const { fetchImpl, calls } = stubFetch(200, { name: pkg.name, version: newer });
  const before = Date.now();
  const first = await checkUpdate({ fetchImpl });
  const after = Date.now();
  assert.deepEqual(first, {
    current: pkg.version,
    latest: newer,
    hasUpdate: true,
    checkedAt: first.checkedAt,
  });
  assert.ok(first.checkedAt >= before && first.checkedAt <= after);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, LATEST_URL);
  assert.equal(calls[0].init.headers.accept, "application/json");
  assert.match(calls[0].init.headers["user-agent"], /^dsh-session-navigator\//);
  assert.ok(calls[0].init.signal instanceof AbortSignal);

  // Second press inside the TTL: no second request, the very same answer.
  assert.strictEqual(await checkUpdate({ fetchImpl }), first);
  assert.equal(calls.length, 1);

  // ...unless the caller forces it.
  const forced = await checkUpdate({ fetchImpl, force: true });
  assert.equal(calls.length, 2);
  assert.notStrictEqual(forced, first);
  assert.equal(forced.latest, newer);
});

test("the running version, or an older one, is not an update", async () => {
  for (const [published, latest] of [["v" + pkg.version, pkg.version], ["v0.0.1", "0.0.1"]]) {
    resetUpdateCache();
    const result = await checkUpdate({ fetchImpl: stubFetch(200, { version: published }).fetchImpl });
    assert.equal(result.latest, latest);
    assert.equal(result.hasUpdate, false);
  }
});

test("a package with no published version is not an error", async () => {
  const missing = await checkUpdate({ fetchImpl: stubFetch(404).fetchImpl });
  assert.equal(missing.latest, null);
  assert.equal(missing.hasUpdate, false);
});

test("unreachable, refused and unexpected answers are reported as failures", async () => {
  await assert.rejects(
    () => checkUpdate({ fetchImpl: async () => { throw new Error("getaddrinfo ENOTFOUND"); } }),
    (error) => error.code === "update-unreachable" && /cannot reach npm registry/.test(error.message),
  );

  const cases = [
    [500, { version: "9.9.9" }, /HTTP 500/],
    [302, { version: "9.9.9" }, /HTTP 302/],
    [200, new Error("invalid json"), /not JSON/],
    [200, null, /without a version/],
    [200, {}, /without a version/],
    [200, { version: "" }, /without a version/],
    [200, { version: 42 }, /without a version/],
  ];
  for (const [status, payload, message] of cases) {
    resetUpdateCache();
    await assert.rejects(
      () => checkUpdate({ fetchImpl: stubFetch(status, payload).fetchImpl }),
      (error) => error.code === "update-unreachable" && message.test(error.message),
    );
  }
});
