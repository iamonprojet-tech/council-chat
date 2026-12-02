// PREMIER import — force un BOBY_DB_PATH jetable AVANT db.ts (cf. force_test_db).
import "../test_helpers/force_test_db.ts";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isFastPoolEnabled,
  getFastPoolMembers,
  wantsFullCouncil,
  applyFastPool,
  fastPoolNotice,
} from "./fast_pool.ts";
import { setSetting } from "../db.ts";
import type { Connector } from "../connectors/types.ts";

const C = (id: string): Connector => ({ id } as unknown as Connector);
const POOL = [C("codex"), C("kimi"), C("minimax"), C("deepseek_api"), C("grok_api"), C("claude"), C("gemini")];

test("isFastPoolEnabled — défaut OFF, ON sur 'true'", () => {
  setSetting("council.fast_pool.enabled", "false");
  assert.equal(isFastPoolEnabled(), false);
  setSetting("council.fast_pool.enabled", "true");
  assert.equal(isFastPoolEnabled(), true);
  setSetting("council.fast_pool.enabled", "false");
});

test("getFastPoolMembers — défaut + CSV custom + vide", () => {
  setSetting("council.fast_pool.members", "");
  assert.deepEqual(getFastPoolMembers(), ["codex", "kimi", "deepseek_api"]);
  setSetting("council.fast_pool.members", "codex, kimi ,grok_api");
  assert.deepEqual(getFastPoolMembers(), ["codex", "kimi", "grok_api"]);
  setSetting("council.fast_pool.members", "   ");
  assert.deepEqual(getFastPoolMembers(), ["codex", "kimi", "deepseek_api"]);
  setSetting("council.fast_pool.members", "");
});

test("getFastPoolMembers — minimax (IA retirée) ignoré dans une valeur stockée", () => {
  setSetting("council.fast_pool.members", "codex, minimax ,kimi");
  assert.deepEqual(getFastPoolMembers(), ["codex", "kimi"]);
  // Une valeur stockée qui ne contenait QUE minimax retombe sur le défaut.
  setSetting("council.fast_pool.members", "minimax");
  assert.deepEqual(getFastPoolMembers(), ["codex", "kimi", "deepseek_api"]);
  setSetting("council.fast_pool.members", "");
});

test("wantsFullCouncil — marqueurs full vs requête normale", () => {
  assert.equal(wantsFullCouncil("donne-moi le council complet"), true);
  assert.equal(wantsFullCouncil("interroge tous les modèles"), true);
  assert.equal(wantsFullCouncil("full council please"), true);
  assert.equal(wantsFullCouncil("toutes les IA"), true);
  assert.equal(wantsFullCouncil("toutes les IAs"), true);
  assert.equal(wantsFullCouncil("interroge tous les agents"), true);
  assert.equal(wantsFullCouncil("trouve le meilleur framework"), false);
  assert.equal(wantsFullCouncil("complete cette fonction"), false);
});

test("applyFastPool — désactivé ⇒ pool inchangé", () => {
  setSetting("council.fast_pool.enabled", "false");
  const r = applyFastPool(POOL, "n'importe quoi");
  assert.equal(r.reduced, false);
  assert.equal(r.participants.length, POOL.length);
});

test("applyFastPool — activé + requête normale ⇒ réduit au sous-pool", () => {
  setSetting("council.fast_pool.enabled", "true");
  setSetting("council.fast_pool.members", "");
  const r = applyFastPool(POOL, "trouve le meilleur framework");
  assert.equal(r.reduced, true);
  assert.deepEqual(r.participants.map((c) => c.id).sort(), ["codex", "deepseek_api", "kimi"]);
  setSetting("council.fast_pool.enabled", "false");
});

test("applyFastPool — Direct, Boby, Projet et Tâche autonome gardent la liste autoritative", () => {
  setSetting("council.fast_pool.enabled", "true");
  setSetting("council.fast_pool.members", "codex,kimi");
  for (const mode of ["direct", "boby", "projet", "agentique"] as const) {
    const result = applyFastPool(POOL, "requête normale", mode);
    assert.equal(result.reduced, false, mode);
    assert.deepEqual(result.participants, POOL, mode);
  }
  setSetting("council.fast_pool.enabled", "false");
  setSetting("council.fast_pool.members", "");
});

test("applyFastPool — activé + 'council complet' ⇒ full (pas de réduction)", () => {
  setSetting("council.fast_pool.enabled", "true");
  const r = applyFastPool(POOL, "council complet sur cette question");
  assert.equal(r.reduced, false);
  assert.equal(r.participants.length, POOL.length);
  setSetting("council.fast_pool.enabled", "false");
});

test("applyFastPool — membres absents des participants ⇒ filet anti-pool-vide (garde tout)", () => {
  setSetting("council.fast_pool.enabled", "true");
  setSetting("council.fast_pool.members", "inexistant1,inexistant2");
  const r = applyFastPool([C("claude"), C("gemini")], "trouve un truc");
  assert.equal(r.reduced, false);
  assert.equal(r.participants.length, 2); // jamais 0
  setSetting("council.fast_pool.enabled", "false");
  setSetting("council.fast_pool.members", "");
});

test("fastPoolNotice — nomme les IA retirées, le juge remplacé et le moyen de tout consulter", () => {
  const N = (id: string, displayName: string): Connector => ({ id, displayName } as unknown as Connector);
  const all = [N("claude", "Claude"), N("codex", "Codex"), N("kimi", "Kimi"), N("grok", "Grok")];
  const msg = fastPoolNotice(all, [all[1]!, all[2]!], "claude");
  assert.match(msg, /Claude, Grok ne répondent pas/);
  assert.match(msg, /seuls Codex, Kimi/);
  assert.match(msg, /Claude n'est donc pas le juge/);
  assert.match(msg, /conseil complet/);
  assert.doesNotMatch(fastPoolNotice(all, [all[0]!, all[1]!, all[2]!], "codex"), /juge/);
});
