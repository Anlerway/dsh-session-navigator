/**
 * Annotation keys must be session ids: `__proto__` silently writes the object
 * prototype (the patch vanishes while the route reports success), and any other
 * stray string mints an entry no session will ever read.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { isAnnotationId, patchAnnotation } from "../src/domain/annotations.js";

test("an id that is not a session id cannot become an annotation key", () => {
  for (const id of ["__proto__", "constructor", "prototype", "", "  ", "a b", "a/b"]) {
    assert.equal(isAnnotationId(id), false, `${JSON.stringify(id)} must be refused`);
  }
  assert.equal(isAnnotationId("session-c312bb10-0f03-4d1c-a6f3-140f7725d4ab"), true);
  assert.equal(isAnnotationId("agent-7"), true);
});

test("a prototype key leaves the document untouched instead of writing through it", () => {
  /** @type {any} */
  const document = { sessions: {} };
  assert.equal(patchAnnotation(document, "__proto__", { favorite: true }), null);
  assert.equal(/** @type {any} */ (Object.prototype).favorite, undefined);
  assert.equal(Object.keys(document.sessions).length, 0);
});
