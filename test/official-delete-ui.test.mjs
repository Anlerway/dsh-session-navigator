/**
 * The bin's mutation copy keeps partial and unconfirmed official deletions visible. These pure helpers are the
 * exact functions the panel hooks call; the hooks only add the clipboard side effect.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { loadClientBundle } from "./support/client-bundle.mjs";

const { test: api } = loadClientBundle({
  expose: ["mutationErrorText", "binFailureText", "purgeFailureText", "purgeSuccessText"],
});
const t = (key, params) => params ? key + "(" + params.join(",") + ")" : key;
const describe = (error) => api.mutationErrorText(error, t);

test("official deletion failures use their own actionable copy, not the raw host sentence", () => {
  const cases = [
    ["official-delete-pending", "mutations.officialDeletionUnconfirmedBackupRestorable"],
    ["official-delete-unconfirmed", "mutations.officialDeletionUnconfirmedBackupRestorable"],
    ["official-delete-failed", "mutations.officialDeletionFailedBackupKept"],
    ["official-delete-journal", "mutations.officialDeletionReceiptNotRecordedBackupKept"],
    ["official-backup-delete-failed", "mutations.officialDeletionConfirmedBackupRemains"],
  ];
  for (const [code, key] of cases) {
    assert.equal(api.mutationErrorText({ code, message: "s1: raw host detail" }, t), key, code);
  }
  assert.equal(api.mutationErrorText({ code: "unknown-host-code", message: "  raw detail  " }, t), "raw detail");
  assert.equal(api.mutationErrorText({ code: "io-error", message: "" }, t), "mutations.actionFailedPleaseTry");
  assert.equal(api.mutationErrorText(undefined, t), "mutations.actionFailedPleaseTry");
});

test("a failure hint counts only session-addressed errors and describes the first one", () => {
  assert.equal(api.binFailureText("delete", { errors: [] }, describe, t), null);
  assert.equal(api.binFailureText("delete", { recordsError: "notes locked" }, describe, t), null);
  assert.equal(api.binFailureText("delete", { errors: [{ code: "io-error", message: "no session" }] }, describe, t), null);
  const payload = {
    errors: [
      { sessionId: "s1", code: "official-delete-failed", message: "raw" },
      { sessionId: "s2", code: "official-delete-pending", message: "raw" },
    ],
  };
  assert.equal(
    api.binFailureText("common.restore", payload, describe, t),
    "mutations.failedSessionS(2,common.restore,mutations.officialDeletionFailedBackupKept)",
  );
});

test("a partial purge reports the failed sessions first and still mentions plugin records left behind", () => {
  const payload = { errors: [{ sessionId: "s1", code: "official-delete-unconfirmed", message: "raw" }], recordsError: "notes locked" };
  assert.equal(
    api.purgeFailureText("common.deletePermanently", payload, describe, t),
    "mutations.failedSessionS(1,common.deletePermanently,mutations.officialDeletionUnconfirmedBackupRestorable) mutations.recordsCleanupFailed(notes locked)",
  );
  assert.equal(api.purgeFailureText("common.deletePermanently", { errors: [], recordsError: "notes locked" }, describe, t), null);
  assert.equal(
    api.purgeFailureText("common.deletePermanently", { errors: [{ sessionId: "s1", code: "official-delete-failed" }] }, describe, t),
    "mutations.failedSessionS(1,common.deletePermanently,mutations.officialDeletionFailedBackupKept)",
  );
});

test("only a wholly official successful batch gets DSH wording; a records warning is always appended", () => {
  const official = { purged: ["root", "child"], official: ["root", "child"], errors: [] };
  assert.equal(api.purgeSuccessText("done", "official done", official, t), "official done");
  assert.equal(
    api.purgeSuccessText("done", "official done", { ...official, recordsError: "notes locked" }, t),
    "official done mutations.recordsCleanupFailed(notes locked)",
  );
  assert.equal(api.purgeSuccessText("done", "official done", { purged: ["a", "b"], official: ["a"], errors: [] }, t), "done");
  assert.equal(api.purgeSuccessText("done", "official done", { purged: ["a"], official: [], errors: [] }, t), "done");
  assert.equal(api.purgeSuccessText("done", "official done", {}, t), "done");
  assert.equal(
    api.purgeSuccessText("done", "official done", { purged: ["a"], official: ["a"], recordsError: "notes locked" }, t),
    "official done mutations.recordsCleanupFailed(notes locked)",
  );
});
