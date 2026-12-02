import assert from "node:assert/strict";
import { test } from "node:test";
import { manquants } from "../scripts/verifier-paquet.mjs";

test("une application sans son code est refusée", () => {
  assert.deepEqual(manquants([]).length, 5);
  assert.deepEqual(manquants(["/package.json", "/dist/main.cjs", "/dist/preload.cjs", "/pages/choose.html", "/pages/offline.html", "/assets"]), []);
});
