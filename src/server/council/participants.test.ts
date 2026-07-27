import { strict as assert } from "node:assert";
import { test } from "node:test";

import { normalizeParticipantIds } from "./participants.ts";

test("les participants sont dédupliqués en conservant leur ordre", () => {
  assert.deepEqual(
    normalizeParticipantIds(["claude", "codex", "claude", "kimi", "codex"]),
    ["claude", "codex", "kimi"],
  );
});

test("le nombre de participants reçus est borné", () => {
  const ids = Array.from({ length: 40 }, (_, index) => `agent-${index}`);
  assert.equal(normalizeParticipantIds(ids).length, 16);
});

test("les identifiants vides sont ignorés", () => {
  assert.deepEqual(normalizeParticipantIds(["", "  ", "claude"]), ["claude"]);
});

test("un payload non typé ne peut pas faire tomber l'orchestrateur", () => {
  assert.deepEqual(
    normalizeParticipantIds(["claude", 42, null, {}, "kimi"]),
    ["claude", "kimi"],
  );
});
