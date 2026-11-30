// 2.3 — Tests de la résolution décorrélée des reviewers + lignées.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-review-")), "test.sqlite");

const { resolveReviewers, getConfiguredReviewers, connectorLineage, availableReviewers, LINEAGE } = await import("./council_review.ts");
const { setSetting } = await import("../db.ts");
const { stripKimiTrailer } = await import("./council-runner.ts");

describe("connectorLineage", () => {
  it("mappe les ids de connecteurs vers leur lignée", () => {
    assert.equal(connectorLineage("claude"), "anthropic");
    assert.equal(connectorLineage("codex"), "openai");
    assert.equal(connectorLineage("gpt-5"), "openai");
    assert.equal(connectorLineage("gemini-3-pro"), "google");
    assert.equal(connectorLineage("agy"), "google");
    assert.equal(connectorLineage("kimi-k2"), "moonshot");
    assert.equal(connectorLineage("grok"), "grok", "id inconnu = sa propre lignée");
  });
  it("mappe les ALIAS modèles vers la bonne lignée (régression Codex HIGH)", () => {
    assert.equal(connectorLineage("sonnet-4.6"), "anthropic");
    assert.equal(connectorLineage("opus"), "anthropic");
    assert.equal(connectorLineage("haiku-4-5"), "anthropic");
    assert.equal(connectorLineage("o3-mini"), "openai");
    assert.equal(connectorLineage("4o"), "openai");
  });
  it("un planner 'sonnet' ne paraît PAS disjoint d'un reviewer claude (le bug fixé)", () => {
    const r = resolveReviewers({ plannerLineages: [connectorLineage("sonnet-4.6")], configured: ["claude"] });
    // claude == anthropic == sonnet → corrélé → doit injecter une autre lignée
    assert.ok(r.reviewers.some((a) => LINEAGE[a] !== "anthropic"), "doit injecter une lignée ≠ anthropic");
  });
});

describe("availableReviewers", () => {
  it("ne sonde pas le binaire d'un reviewer désactivé", () => {
    const calls: string[] = [];
    setSetting("killswitch:gemini", "1");
    try {
      const available = availableReviewers((path) => { calls.push(path); return true; });
      assert.ok(!available.includes("gemini"));
      assert.ok(!calls.includes(process.env.BOBY_GEMINI_BIN ?? "/usr/bin/gemini"));
      assert.ok(available.includes("claude"));
    } finally {
      setSetting("killswitch:gemini", "0");
    }
  });
  it("ne retient que les bins présents (existsSync injecté)", () => {
    // endsWith : un nom nu est cherché dans chaque dossier du PATH, dont le chemin peut lui-même contenir « claude ».
    const only = availableReviewers((p: string) => p.endsWith("claude") || p.endsWith("codex"));
    assert.deepEqual(only.sort(), ["claude", "codex"]);
  });
  it("un reviewer installé mais déconnecté de son compte n'est pas retenu, et revient après une réponse réussie", async () => {
    const r = await import("../connectors/registry.ts");
    const kimi = r.getConnector("kimi")!;
    assert.ok(availableReviewers(() => true).includes("kimi"), "santé inconnue : retenu");
    r.markConnectorInferenceFailure(kimi, new Error("kimi CLI : not logged in."));
    try {
      const available = availableReviewers(() => true);
      assert.ok(!available.includes("kimi"));
      assert.ok(available.includes("claude") && available.includes("codex"));
    } finally {
      r.markConnectorInferenceSuccess(kimi);
    }
    assert.ok(availableReviewers(() => true).includes("kimi"));
  });
  it("aucun bin → liste vide", () => {
    assert.deepEqual(availableReviewers(() => false), []);
  });
});

describe("resolveReviewers — décorrélation", () => {
  it("planner claude+codex → INJECTE une lignée disjointe (gemini)", () => {
    const r = resolveReviewers({
      plannerLineages: ["anthropic", "openai"],
      configured: ["claude", "codex"],
    });
    assert.ok(r.reviewers.includes("gemini"), "doit injecter gemini (Google, disjoint)");
    assert.equal(r.correlated, false);
    assert.ok(r.lineages.includes("google"));
  });

  it("pool déjà décorrélé (contient gemini) → pas d'injection superflue", () => {
    const r = resolveReviewers({
      plannerLineages: ["anthropic", "openai"],
      configured: ["claude", "gemini"],
    });
    assert.deepEqual(r.reviewers, ["claude", "gemini"]);
    assert.equal(r.correlated, false);
  });

  it("planner couvre TOUTES les lignées dispo → correlated:true (escalade humaine)", () => {
    const r = resolveReviewers({
      plannerLineages: ["anthropic", "openai", "google", "moonshot"],
      configured: ["claude", "codex"],
      available: ["claude", "codex", "gemini", "kimi"],
    });
    assert.equal(r.correlated, true, "aucune lignée disjointe possible");
  });

  it("aucune lignée planner connue (planner vide) → comportement par défaut, non corrélé", () => {
    const r = resolveReviewers({ configured: ["claude", "codex"] });
    assert.deepEqual(r.reviewers, ["claude", "codex"]);
    assert.equal(r.correlated, false, "sans info planner, on n'impose rien");
  });

  it("respecte la disponibilité (gemini absent → injecte kimi)", () => {
    const r = resolveReviewers({
      plannerLineages: ["anthropic", "openai"],
      configured: ["claude", "codex"],
      available: ["claude", "codex", "kimi"], // pas de gemini
    });
    assert.ok(r.reviewers.includes("kimi"), "fallback sur kimi (Moonshot)");
    assert.equal(r.correlated, false);
  });

  it("déduplique les reviewers", () => {
    const r = resolveReviewers({ configured: ["claude", "claude", "codex"] });
    assert.deepEqual(r.reviewers, ["claude", "codex"]);
  });
});

describe("getConfiguredReviewers", () => {
  it("défaut = claude+codex (prod inchangé)", () => {
    assert.deepEqual(getConfiguredReviewers(), ["claude", "codex"]);
  });
  it("lit + filtre le réglage", () => {
    setSetting("council.review.agents", "claude, gemini , kimi, BOGUS");
    assert.deepEqual(getConfiguredReviewers(), ["claude", "gemini", "kimi"]);
    setSetting("council.review.agents", "rien-de-valide");
    assert.deepEqual(getConfiguredReviewers(), ["claude", "codex"], "fallback si vide");
  });
});

describe("LINEAGE", () => {
  it("4 lignées distinctes", () => {
    assert.equal(new Set(Object.values(LINEAGE)).size, 4);
  });
});

describe("stripKimiTrailer", () => {
  it("retire le pied de page 'To resume this session'", () => {
    const raw = '```json\n{"verdict":"BLOCK"}\n```\n\nTo resume this session: kimi -r abc-123-def';
    const out = stripKimiTrailer(raw);
    assert.ok(!/resume this session/.test(out));
    assert.match(out, /"verdict":"BLOCK"/);
  });
  it("ne touche pas une sortie sans trailer", () => {
    const raw = '{"verdict":"PASS"}';
    assert.equal(stripKimiTrailer(raw), raw);
  });
});
