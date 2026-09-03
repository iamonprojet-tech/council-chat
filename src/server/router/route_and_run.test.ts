import { test } from "node:test";
import assert from "node:assert/strict";
import { routeAndRun } from "./route_and_run.ts";
import type { Emit } from "../protocol.ts";

const noEmit: Emit = () => {};

function spies() {
  let answer = 0;
  let act = 0;
  return {
    runAnswer: async () => { answer++; },
    runAct: async () => { act++; },
    get answer() { return answer; },
    get act() { return act; },
  };
}

test("routeAndRun : mode keyword, ACTION → GATED (filet sécu F3, pas d'auto-exec)", async () => {
  // Audit 2026-06-15 (F3) : en mode keyword (brain OFF, défaut), une action ne
  // doit PLUS partir direct en runEngine — elle est surfacée pour approbation et
  // le council répond à la place. Le moteur reste joignable via le mode "projet".
  const s = spies();
  const events: { type: string }[] = [];
  const r = await routeAndRun({
    text: "crée un fichier config.json et commit",
    emit: (e) => events.push(e), canAct: true, runAnswer: s.runAnswer, runAct: s.runAct,
  });
  assert.equal(r.kind, "answer"); // gated : pas d'exécution
  assert.equal(s.act, 0);         // l'action N'est PAS lancée
  assert.equal(s.answer, 1);      // le council répond à la place
  assert.ok(events.some((e) => e.type === "routing.requires_approval"));
});

test("routeAndRun : mode keyword, ACTION → runAnswer reçoit la décision matérialisée", async () => {
  // Le gate passe une décision (kind act, requires_approval) à runAnswer, pas null.
  let received: unknown = "untouched";
  await routeAndRun({
    text: "déploie le site et commit",
    emit: noEmit, canAct: true, runAct: async () => {},
    runAnswer: async (d) => { received = d; },
  });
  assert.ok(received && typeof received === "object", "décision matérialisée passée");
  assert.equal((received as { kind: string }).kind, "act");
  assert.equal((received as { requires_approval: boolean }).requires_approval, true);
});

test("routeAndRun : QUESTION → runAnswer", async () => {
  const s = spies();
  const r = await routeAndRun({
    text: "c'est quoi la différence entre SQLite et Postgres ?",
    emit: noEmit, canAct: true, runAnswer: s.runAnswer, runAct: s.runAct,
  });
  assert.equal(r.kind, "answer");
  assert.equal(s.answer, 1);
  assert.equal(s.act, 0);
});

test("routeAndRun : ACTION mais moteur indisponible → fallback runAnswer", async () => {
  const s = spies();
  const r = await routeAndRun({
    text: "déploie le site",
    emit: noEmit, canAct: false, runAnswer: s.runAnswer, runAct: s.runAct,
  });
  assert.equal(r.kind, "answer"); // ajusté car canAct=false
  assert.equal(s.answer, 1);
  assert.equal(s.act, 0);
});

// ---------- LE CERVEAU (flag ON, via deps injectés — pas de spawn CLI) ----------

const ON = { brainEnabled: () => true };

function decision(over: Record<string, unknown> = {}) {
  return async () => ({
    mode: "direct" as const, kind: "answer" as const, intent: "i", risk: "low" as const,
    experts: [], personas: [], tools: [], requires_approval: false,
    reason: "r", confidence: 0.9, ...over,
  });
}

test("routeAndRun : cerveau ON, décision answer → runAnswer + event classified", async () => {
  const s = spies();
  const events: { type: string }[] = [];
  const r = await routeAndRun(
    { text: "x", emit: (e) => events.push(e), canAct: true, runAnswer: s.runAnswer, runAct: s.runAct },
    { ...ON, routeBrain: decision({ mode: "debate", kind: "answer" }) },
  );
  assert.equal(r.kind, "answer");
  assert.equal(s.answer, 1);
  assert.equal(s.act, 0);
  assert.ok(events.some((e) => e.type === "routing.classified"));
});

test("routeAndRun : Boby borne une requête à une classification et un seul chemin", async () => {
  const s = spies();
  let classifications = 0;
  await routeAndRun(
    { text: "x", emit: noEmit, canAct: true, runAnswer: s.runAnswer, runAct: s.runAct },
    {
      ...ON,
      routeBrain: async () => {
        classifications++;
        return decision()();
      },
    },
  );
  assert.equal(classifications, 1);
  assert.equal(s.answer, 1);
  assert.equal(s.act, 0);
});

test("routeAndRun : cerveau ON → la décision (experts) est passée à runAnswer (PR#2)", async () => {
  let received: unknown = "untouched";
  const r = await routeAndRun(
    {
      text: "x", emit: noEmit, canAct: true, runAct: async () => {},
      runAnswer: async (d) => { received = d; },
    },
    { ...ON, routeBrain: decision({ kind: "answer", experts: ["architect"] }) },
  );
  assert.equal(r.kind, "answer");
  assert.ok(received && typeof received === "object");
  assert.deepEqual((received as { experts: string[] }).experts, ["architect"]);
});

test("routeAndRun : flag OFF → runAnswer reçoit null (pas de cerveau)", async () => {
  let received: unknown = "untouched";
  await routeAndRun({
    text: "c'est quoi X ?", emit: noEmit, canAct: true, runAct: async () => {},
    runAnswer: async (d) => { received = d; },
  });
  assert.equal(received, null);
});

// Fail-closed LOCAL (Codex M-1) : sous le cerveau, TOUT act est gated, MÊME si la
// décision dit requires_approval:false (route_and_run n'a pas confiance dans le
// flag — il est l'enforceur indépendant). Une décision act+requires_approval:false
// ne peut pas exister via parseBrainDecision (qui force true), mais on garantit le
// fail-closed même contre une décision injectée/mis-routée.
test("routeAndRun : cerveau ON, act AVEC requires_approval:false → quand même gated (fail-closed)", async () => {
  const s = spies();
  const events: { type: string }[] = [];
  const r = await routeAndRun(
    { text: "x", emit: (e) => events.push(e), canAct: true, runAnswer: s.runAnswer, runAct: s.runAct },
    { ...ON, routeBrain: decision({ kind: "act", risk: "low", requires_approval: false }) },
  );
  assert.equal(r.kind, "answer"); // gated : pas d'exécution
  assert.equal(s.act, 0);
  assert.equal(s.answer, 1);
  assert.ok(events.some((e) => e.type === "routing.requires_approval"));
});

test("routeAndRun : cerveau ON, act + requires_approval → NON exécuté (filet sécu)", async () => {
  const s = spies();
  const events: { type: string }[] = [];
  const r = await routeAndRun(
    { text: "déploie en prod", emit: (e) => events.push(e), canAct: true, runAnswer: s.runAnswer, runAct: s.runAct },
    { ...ON, routeBrain: decision({ kind: "act", risk: "high", requires_approval: true, intent: "déployer" }) },
  );
  assert.equal(r.kind, "answer"); // dégradé : pas d'exécution
  assert.equal(s.act, 0); // l'action N'est PAS lancée
  assert.equal(s.answer, 1); // le council répond à la place
  assert.ok(events.some((e) => e.type === "routing.requires_approval"));
});

test("routeAndRun : cerveau ON, routeBrain throw → fallback keyword AVEC filet (act gated, C-1)", async () => {
  const s = spies();
  const events: { type: string }[] = [];
  const r = await routeAndRun(
    { text: "crée un fichier et commit", emit: (e) => events.push(e), canAct: true, runAnswer: s.runAnswer, runAct: s.runAct },
    { ...ON, routeBrain: async () => { throw new Error("LLM KO"); } },
  );
  // Le keyword détecte l'action MAIS le filet s'applique au fallback : pas d'exécution.
  assert.equal(r.kind, "answer");
  assert.equal(s.act, 0); // l'act NE fuit PAS par le chemin de repli
  assert.equal(s.answer, 1);
  assert.ok(events.some((e) => e.type === "routing.requires_approval"));
});

test("routeAndRun : cerveau ON, routeBrain throw sur une QUESTION → runAnswer normal", async () => {
  const s = spies();
  const r = await routeAndRun(
    { text: "c'est quoi un sandbox ?", emit: noEmit, canAct: true, runAnswer: s.runAnswer, runAct: s.runAct },
    { ...ON, routeBrain: async () => { throw new Error("LLM KO"); } },
  );
  assert.equal(r.kind, "answer");
  assert.equal(s.answer, 1);
  assert.equal(s.act, 0);
});
