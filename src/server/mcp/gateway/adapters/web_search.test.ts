// Outil web.search : éteint tant que l'utilisateur ne l'a pas allumé, requête bornée, échec dit en clair.
import "../../../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { setSetting } from "../../../db.ts";
import { curatedSchemaFor } from "../../../agentic/curated_tool_schemas.ts";
import { AGENTIC_READ_SCOPES } from "../../../agentic/enable_servers.ts";
import { WEB_SEARCH_OFF, WebSearchAdapter } from "./web_search.ts";

afterEach(() => setSetting("answer.search_grounding.enabled", "false"));

test("éteint par défaut : aucune recherche n'est lancée, et le message dit où l'allumer", async () => {
  let calls = 0;
  const adapter = new WebSearchAdapter(async () => { calls++; return "x"; });
  const r = await adapter.call("web.search", { query: "météo" });
  assert.deepEqual(r, { ok: false, error: WEB_SEARCH_OFF });
  assert.equal(calls, 0);
  assert.match(WEB_SEARCH_OFF, /Réglages, Avancé/);
});

test("allumé : la requête est bornée, la réponse rendue avec son moteur", async () => {
  setSetting("answer.search_grounding.enabled", "true");
  const seen: string[] = [];
  const adapter = new WebSearchAdapter(async (q) => { seen.push(q); return "  Node.js 26 est sorti le 5 mai 2026 (nodejs.org).  "; });
  const r = await adapter.call("web.search", { query: `  ${"q".repeat(900)}  ` });
  assert.equal(r.ok, true);
  assert.equal(seen[0]!.length, 500);
  assert.deepEqual((r.data as { answer: string; engine: string }), { query: "q".repeat(500), answer: "Node.js 26 est sorti le 5 mai 2026 (nodejs.org).", engine: "codex" });
});

test("allumé : requête vide, réponse vide, panne et outil inconnu sont des échecs clairs", async () => {
  setSetting("answer.search_grounding.enabled", "true");
  assert.equal((await new WebSearchAdapter(async () => "x").call("web.search", { query: "   " })).ok, false);
  assert.match((await new WebSearchAdapter(async () => "  ").call("web.search", { query: "a" })).error ?? "", /rien rendu/);
  assert.match((await new WebSearchAdapter(async () => { throw new Error("Codex n'est pas connecté"); }).call("web.search", { query: "a" })).error ?? "", /Recherche web impossible : Codex n'est pas connecté/);
  assert.equal((await new WebSearchAdapter(async () => "x").call("web.autre", { query: "a" })).ok, false);
});

test("l'outil est déclaré pour les tâches autonomes : scope de lecture déjà accordé, paramètre unique", () => {
  const [spec] = new WebSearchAdapter(async () => "x").listTools();
  assert.equal(spec!.name, "web.search");
  assert.ok(spec!.requiredScopes!.every((s) => AGENTIC_READ_SCOPES.includes(s)));
  assert.deepEqual((curatedSchemaFor("web.search") as { required: string[] }).required, ["query"]);
});
