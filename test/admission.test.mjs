/**
 * The API route keeps the host's `required` admission: the in-app panel presents DSH's session cookie, and the
 * detached window presents one the Host minted for it, accepted by the Connection authentication provider the plugin
 * registers. These tests cover the provider's accept/refuse decisions and the wiring that hands it the credential.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  ADMISSION_COOKIE,
  cookieValue,
  createApiToken,
  isApiRequest,
  matchesAdmissionToken,
  registerAdmission,
} from "../src/host/admission.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

test("one cookie value, and a name sent twice is no identity", () => {
  assert.equal(cookieValue("a=1; dsh-se-session=abc; b=2", "dsh-se-session"), "abc");
  assert.equal(cookieValue(" dsh-se-session = abc ", "dsh-se-session"), "abc");
  assert.equal(cookieValue("dsh-se-session=abc=", "dsh-se-session"), "abc=");
  assert.equal(cookieValue("a=1; dsh-se-session=; b=2", "dsh-se-session"), undefined);
  assert.equal(
    cookieValue("a=1; dsh-se-session=abc; dsh-se-session=abc", "dsh-se-session"),
    undefined,
    "a duplicate name is refused even when both copies agree",
  );
  assert.equal(cookieValue("dsh-se-session", "dsh-se-session"), undefined);
  assert.equal(cookieValue("", "dsh-se-session"), undefined);
  assert.equal(cookieValue(undefined, "dsh-se-session"), undefined);
});

test("each plugin load mints its own credential, and only the exact value matches", () => {
  const first = createApiToken();
  const second = createApiToken();
  assert.match(first, /^[0-9a-f]{48}$/);
  assert.notEqual(first, second);
  assert.equal(matchesAdmissionToken(first, first), true);
  assert.equal(matchesAdmissionToken(first, second), false);
  assert.equal(matchesAdmissionToken(first, first.slice(0, 47)), false, "a prefix is not the credential");
  assert.equal(matchesAdmissionToken(first, `${first}0`), false, "a longer value is not the credential");
  assert.equal(matchesAdmissionToken(first, ""), false);
  assert.equal(matchesAdmissionToken(first, undefined), false);
  assert.equal(matchesAdmissionToken("", ""), false);
});

test("only a target inside the API prefix belongs to this credential", () => {
  assert.equal(isApiRequest("http://127.0.0.1:5000/session-navigator/api/version"), true);
  assert.equal(isApiRequest("http://127.0.0.1:5000/session-navigator/api"), true);
  assert.equal(isApiRequest("/session-navigator/api/ui?lang=zh"), true);
  assert.equal(isApiRequest("http://127.0.0.1:5000/session-navigator/api-evil/version"), false);
  assert.equal(isApiRequest("http://127.0.0.1:5000/session-navigator/api/../other"), false);
  assert.equal(isApiRequest("http://127.0.0.1:5000/session-navigator/other"), false);
  assert.equal(isApiRequest("http://127.0.0.1:5000/"), false);
  assert.equal(isApiRequest("not a url"), false);
  assert.equal(isApiRequest(""), false);
  assert.equal(isApiRequest(undefined), false);
});

test("the provider admits only a request carrying the exact cookie, as an owner peer", () => {
  const token = "a".repeat(48);
  const peers = [];
  const providers = [];
  const connection = {
    createPeer(options) {
      const peer = { options };
      peers.push(peer);
      return peer;
    },
  };
  const authentication = {
    register(provider) {
      providers.push(provider);
      return () => Promise.resolve();
    },
  };
  const logs = [];
  const registered = registerAdmission(
    {
      get(name) {
        if (name === "connection") return connection;
        return name === "connection:authentication" ? authentication : undefined;
      },
    },
    { token, log: (level, message) => logs.push([level, message]) },
  );
  assert.equal(registered, true);
  assert.equal(providers.length, 1);
  assert.deepEqual(peers[0].options, { principal: { kind: "owner" } });
  const { authenticate } = providers[0];
  const api = "http://127.0.0.1:5000/session-navigator/api/version";
  assert.equal(authenticate({ url: api, headers: { cookie: `other=1; ${ADMISSION_COOKIE}=${token}` } }), peers[0]);
  assert.equal(authenticate({ url: api, headers: new Headers({ cookie: `${ADMISSION_COOKIE}=${token}` }) }), peers[0]);
  assert.equal(authenticate({ url: api, headers: { Cookie: `${ADMISSION_COOKIE}=${token}` } }), peers[0]);
  assert.equal(authenticate({ url: api, headers: { cookie: `${ADMISSION_COOKIE}=${"b".repeat(48)}` } }), undefined);
  assert.equal(authenticate({ url: api, headers: { cookie: `${ADMISSION_COOKIE}=${token.slice(0, 47)}` } }), undefined);
  assert.equal(
    authenticate({
      url: api,
      headers: { cookie: `${ADMISSION_COOKIE}=${token}; ${ADMISSION_COOKIE}=${token}` },
    }),
    undefined,
  );
  assert.equal(authenticate({ url: api, headers: {} }), undefined);
  assert.equal(authenticate({ headers: {} }), undefined);
  assert.equal(authenticate({}), undefined);
  assert.equal(authenticate({ url: "http://127.0.0.1:5000/session-navigator/other", headers: { cookie: `${ADMISSION_COOKIE}=${token}` } }), undefined);
  assert.equal(authenticate({ url: "http://127.0.0.1:5000/session-navigator/api/../other", headers: { cookie: `${ADMISSION_COOKIE}=${token}` } }), undefined);
  assert.equal(authenticate({ headers: { cookie: `${ADMISSION_COOKIE}=${token}` } }), undefined, "a request without a target is refused");
  assert.deepEqual(logs, []);
});

test("without a Connection authentication service nothing is registered and the reason is logged", () => {
  const logs = [];
  const missing = registerAdmission(
    { get() { return undefined; } },
    { token: "t", log: (level, message) => logs.push([level, message]) },
  );
  assert.equal(missing, false);
  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "warn");
  assert.match(logs[0][1], /Connection authentication/);

  const refused = [];
  const failing = registerAdmission(
    {
      get(name) {
        if (name === "connection") return { createPeer() { throw new Error("connection disposed"); } };
        return { register() { throw new Error("must not be reached"); } };
      },
    },
    { token: "t", log: (level, message) => refused.push([level, message]) },
  );
  assert.equal(failing, false);
  assert.equal(refused.length, 1);
  assert.equal(refused[0][0], "warn");
  assert.match(refused[0][1], /connection disposed/);
  assert.equal(registerAdmission({ get() { return undefined; } }, { token: "" }), false, "no credential, no provider");
});

test("the Host route keeps the default admission and registers the cookie provider on the Connection", () => {
  const host = read("../src/index.js");
  const start = host.indexOf("webServer.register({");
  assert.ok(start >= 0);
  assert.doesNotMatch(host.slice(start, start + 200), /\bauth\s*:/, "no auth policy on the API route");
  assert.doesNotMatch(host, /auth:\s*["']anonymous["']/);
  assert.match(host, /ctx\.inject\?\.\(\["connection", "connection:authentication"\], \(connectionCtx\) => \{/);
  assert.doesNotMatch(host, /connection\.authentication/, "0.4 associates services with colon keys");
  assert.match(host, /registerAdmission\(connectionCtx, \{[\s\S]*?token: apiToken/);
  assert.match(host, /createDetachedController\(\{[\s\S]*?apiToken,/);
});

test("the helper stores the same cookie name the provider parses", () => {
  const main = read("../src/detached/main.cjs");
  const launcher = read("../src/detached/launcher.js");
  const name = /const API_COOKIE = "([^"]+)";/.exec(main)?.[1];
  assert.equal(name, ADMISSION_COOKIE);
  assert.match(main, /await session\.defaultSession\.cookies\.set\(\{/);
  assert.match(main, /path: "\/session-navigator\/api"/);
  assert.match(main, /httpOnly: true/);
  assert.match(main, /sameSite: "strict"/);
  assert.match(main, /await installApiCookie\(\);[\s\S]*?createWindow\(\);/);
  assert.match(launcher, /DSH_SE_API_TOKEN: options\.apiToken \?\? ""/);
});
