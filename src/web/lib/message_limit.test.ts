import { strict as assert } from "node:assert";
import { test } from "node:test";
import { MAX_MESSAGE_CHARS } from "../../server/limits.ts";
import { isOverMessageLimit, messageLimitNote } from "./message_limit.ts";

test("la limite est celle du serveur, calculée sur le texte rogné, sans toucher aux commandes", () => {
  assert.equal(isOverMessageLimit("a".repeat(MAX_MESSAGE_CHARS)), false);
  assert.equal(isOverMessageLimit(` ${"a".repeat(MAX_MESSAGE_CHARS)} `), false);
  assert.equal(isOverMessageLimit("a".repeat(MAX_MESSAGE_CHARS + 1)), true);
  assert.equal(isOverMessageLimit("/" + "a".repeat(MAX_MESSAGE_CHARS + 1)), false);
});

test("le message dit la limite et rassure sur le texte", () => {
  const note = messageLimitNote("a".repeat(MAX_MESSAGE_CHARS + 5));
  assert.match(note.replace(/\s/g, " "), /16 000/);
  assert.match(note, /Votre texte reste ici/);
});
