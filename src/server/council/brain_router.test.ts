import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseBrainDecision,
  extractFirstJsonObject,
  intentRouteToDecision,
  routeBrain,
  buildExpertLens,
  type RouterDecision,
} from "./brain_router.ts";
import type { ToolDriver } from "../agentic/driver.ts";

function mkDecision(over: Partial<RouterDecision> = {}): RouterDecision {
  return {
    mode: "debate", kind: "answer", intent: "i", risk: "low",
    experts: [], personas: [], tools: [], requires_approval: false,
    reason: "r", confidence: 0.9, ...over,
  };
}

function mockDriver(content: string): ToolDriver {
  return {
    model: "mock",
    complete: async () => ({ content, thinking: "", tool_calls: [], finish_reason: "stop" }),
  };
}
function throwingDriver(): ToolDriver {
  return {
    model: "mock",
    complete: async () => {
      throw new Error("boom");
    },
  };
}

// ---------- extractFirstJsonObject ----------
test("extractFirstJsonObject : objet équilibré, accolade DANS une string ignorée", () => {
  const s = 'bla {"a":"x}y","b":{"c":1}} fin';
  assert.equal(extractFirstJsonObject(s), '{"a":"x}y","b":{"c":1}}');
});
test("extractFirstJsonObject : aucun objet → null", () => {
  assert.equal(extractFirstJsonObject("pas de json ici"), null);
});

// ---------- parseBrainDecision ----------
test("parse : décision valide complète", () => {
  const d = parseBrainDecision(
    JSON.stringify({
      mode: "debate", kind: "answer", intent: "comparer", risk: "low",
      experts: ["architect", "security-auditor"], personas: ["adversarial"],
      tools: ["deep_search.query"], requires_approval: false, reason: "r", confidence: 0.8,
    }),
  );
  assert.ok(d);
  assert.equal(d.mode, "debate");
  assert.equal(d.kind, "answer");
  assert.deepEqual(d.experts, ["architect", "security-auditor"]);
  assert.deepEqual(d.tools, ["deep_search.query"]);
  assert.equal(d.requires_approval, false);
  assert.equal(d.confidence, 0.8);
});
test("parse : enums invalides coercés vers défauts sûrs (risk fail-closed = medium)", () => {
  const d = parseBrainDecision(JSON.stringify({ mode: "inventé", kind: "build", risk: "ultra" }));
  assert.ok(d);
  assert.equal(d.mode, "direct");
  assert.equal(d.kind, "answer");
  assert.equal(d.risk, "medium"); // fail-closed : risk invalide surclassé
});
test("parse : experts inconnus filtrés (whitelist anti-injection)", () => {
  const d = parseBrainDecision(
    JSON.stringify({ mode: "boss", kind: "answer", experts: ["architect", "../../etc/passwd", "nope"] }),
  );
  assert.deepEqual(d!.experts, ["architect"]);
});
test("parse : confidence clampée 0..1, défaut 0.5 si non-numérique", () => {
  assert.equal(parseBrainDecision('{"confidence":5}')!.confidence, 1);
  assert.equal(parseBrainDecision('{"confidence":-3}')!.confidence, 0);
  assert.equal(parseBrainDecision('{"confidence":"x"}')!.confidence, 0.5);
});
test("parse : texte non-JSON → null (déclenche fallback keyword)", () => {
  assert.equal(parseBrainDecision("désolé je ne peux pas"), null);
});
test("parse : JSON noyé dans de la prose → extrait quand même", () => {
  const d = parseBrainDecision('Voici: {"mode":"discussion","kind":"answer"} voilà');
  assert.equal(d!.mode, "discussion");
});

// ---------- rider sécu (appliqué EN CODE, pas seulement dans le prompt) ----------
test("rider : act + risk medium ⇒ requires_approval forcé même si le LLM dit false", () => {
  const d = parseBrainDecision(
    JSON.stringify({ mode: "direct", kind: "act", risk: "medium", requires_approval: false }),
  );
  assert.equal(d!.requires_approval, true);
});
test("rider : act + risk high ⇒ requires_approval forcé", () => {
  const d = parseBrainDecision(
    JSON.stringify({ mode: "direct", kind: "act", risk: "high", requires_approval: false }),
  );
  assert.equal(d!.requires_approval, true);
});
test("rider : answer + risk low ⇒ pas d'approbation", () => {
  const d = parseBrainDecision(JSON.stringify({ mode: "direct", kind: "answer", risk: "low" }));
  assert.equal(d!.requires_approval, false);
});
test("rider : act + risk low + LLM requires_approval FALSE ⇒ FORCÉ true (egress interim : tout act gated)", () => {
  const d = parseBrainDecision(
    JSON.stringify({ mode: "direct", kind: "act", risk: "low", requires_approval: false }),
  );
  assert.equal(d!.requires_approval, true);
});

// ---------- routeBrain ----------
test("routeBrain : driver renvoie JSON valide → décision parsée", async () => {
  const d = await routeBrain("compare X et Y", {
    driver: mockDriver(JSON.stringify({ mode: "debate", kind: "answer", risk: "low" })),
  });
  assert.equal(d.mode, "debate");
});
test("routeBrain : driver renvoie du bruit → fallback keyword (act gated même en fallback)", async () => {
  const d = await routeBrain("déploie le site", { driver: mockDriver("je ne sais pas") });
  assert.equal(d.kind, "act"); // keyword détecte "déploie"
  assert.equal(d.risk, "low"); // décision keyword neutre
  assert.equal(d.requires_approval, true); // le filet ne fuit pas par le fallback
});
test("routeBrain : driver null → fallback keyword, aucune erreur", async () => {
  const d = await routeBrain("c'est quoi X ?", { driver: null });
  assert.equal(d.kind, "answer");
});
test("routeBrain : driver throw → propage (route_and_run le capture)", async () => {
  await assert.rejects(() => routeBrain("x", { driver: throwingDriver() }));
});

// ---------- buildExpertLens (PR#2) ----------
test("buildExpertLens : null → undefined (aucune injection)", () => {
  assert.equal(buildExpertLens(null), undefined);
});
test("buildExpertLens : aucun expert → undefined", () => {
  assert.equal(buildExpertLens(mkDecision({ experts: [] })), undefined);
});
test("buildExpertLens : experts valides → bloc avec displayName + systemPrompt", () => {
  const lens = buildExpertLens(mkDecision({ experts: ["architect", "security-auditor"] }));
  assert.ok(lens);
  assert.match(lens, /Experts mobilisés par le routeur/);
  assert.match(lens, /## Architecte/);
  assert.match(lens, /## Auditeur Sécurité/);
});

// ---------- intentRouteToDecision ----------
test("intentRouteToDecision : act → approbation requise ; answer → non", () => {
  const act = intentRouteToDecision({ mode: "direct", kind: "act", reason: "r", confidence: 0.5 });
  assert.equal(act.risk, "low");
  assert.equal(act.requires_approval, true); // act gated même en fallback
  assert.equal(act.intent, "direct");
  const ans = intentRouteToDecision({ mode: "debate", kind: "answer", reason: "r", confidence: 0.5 });
  assert.equal(ans.requires_approval, false);
});
