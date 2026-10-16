import { strict as assert } from "node:assert";
import { test } from "node:test";

import { draftStoreKey, loadDraft, saveDraft } from "./draft_store.ts";

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); }, removeItem: (k) => { m.delete(k); },
    clear: () => m.clear(), key: () => null, get length() { return m.size; },
  };
}

test("draftStoreKey : une clé par discussion, « nouvelle » avant le premier envoi", () => {
  assert.equal(draftStoreKey("c1"), "boby.draft.c1");
  assert.equal(draftStoreKey(null), "boby.draft.nouvelle");
});

test("saveDraft / loadDraft : gardé, relu, effacé quand vide", () => {
  const s = memory();
  assert.equal(loadDraft("k", s), "");
  saveDraft("k", "Relancer M. Lefèvre", s);
  assert.equal(loadDraft("k", s), "Relancer M. Lefèvre");
  saveDraft("k", "", s);
  assert.equal(s.getItem("k"), null);
});

test("stockage refusé : la saisie continue sans erreur", () => {
  const broken = { getItem: () => { throw new Error("refusé"); }, setItem: () => { throw new Error("quota"); }, removeItem: () => { throw new Error("refusé"); } };
  assert.equal(loadDraft("k", broken), "");
  assert.doesNotThrow(() => saveDraft("k", "texte", broken));
  assert.doesNotThrow(() => saveDraft("k", "", broken));
});
