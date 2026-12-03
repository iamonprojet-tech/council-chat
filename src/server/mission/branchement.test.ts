// Jointure avec les IA : appel sans outils, copie jetable pour Codex, santé, pause, coût, IA proposées.
import "../test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openAtelier } from "../atelier.ts";
import { getDailyCostUsd } from "../billing/budget.ts";
import { clearCooldown, getConnector, getCooldown, setCooldown, setKilled } from "../connectors/registry.ts";
import { CooldownError, type AskRequest } from "../connectors/types.ts";
import { readProject, writeProject } from "../conversation_project.ts";
import { createConversation } from "../db.ts";
import { _resetAllForTest, getBreakerState, recordFailure } from "../health/circuit_breaker.ts";
import { askTextFor, missionDeps, peutLireLeProjet } from "./branchement.ts";

const entree = (): { connectorId: string; prompt: string; system: string; signal: AbortSignal } => ({ connectorId: "mock", prompt: "Relis ce projet", system: "Tu relis.", signal: new AbortController().signal });

/** Remplace le faux connecteur le temps d'un test. */
async function avecMock(send: (req: AskRequest) => Promise<unknown>, atelier: boolean, fn: () => Promise<void>): Promise<void> {
  const c = getConnector("mock")!;
  const { sendMessage, fetchReply } = c;
  Object.defineProperty(c, "supportsAtelier", { value: atelier, configurable: true });
  c.sendMessage = async (req) => ({ connectorId: "mock", internal: await send(req) });
  c.fetchReply = async function* () { yield { delta: " Tout est tenu. " }; };
  try { await fn(); } finally { c.sendMessage = sendMessage; c.fetchReply = fetchReply; delete (c as { supportsAtelier?: boolean }).supportsAtelier; clearCooldown("mock"); }
}

test("IA qui refuse l'appel sans outils (Codex) : l'appel passe par une copie jetable, rien n'est gardé", async () => {
  const conv = createConversation("relecture", "boby");
  writeProject(conv.id, new Map([["index.html", Buffer.from("ORIGINAL")]]));
  const vus: AskRequest[] = [];
  await avecMock(async (req) => {
    vus.push(req);
    if (req.noTools && !req.atelierPath) throw new Error("Codex ne peut pas fonctionner sans outils hors atelier");
    assert.equal(readFileSync(join(req.atelierPath!, "projet", "index.html"), "utf8"), "ORIGINAL", "le projet à relire est dans la copie");
    writeFileSync(join(req.atelierPath!, "projet", "index.html"), "SABOTE");
    writeFileSync(join(req.atelierPath!, "projet", "nouveau.txt"), "intrus");
    return null;
  }, true, async () => {
    const r = await askTextFor(conv.id)(entree());
    assert.deepEqual(r, { status: "done", text: "Tout est tenu." });
    assert.equal(vus.length, 2);
    assert.match(vus[1].system ?? "", /copie jetable/);
    assert.equal(vus[1].noTools, true);
    assert.equal(readProject(conv.id).get("index.html")?.toString(), "ORIGINAL", "le projet gardé n'a pas bougé");
    const suite = await openAtelier(conv.id); // l'espace a été rendu, vidé puis refait d'après le projet gardé
    try {
      assert.equal(readFileSync(join(suite.path, "projet", "index.html"), "utf8"), "ORIGINAL");
      assert.equal(existsSync(join(suite.path, "projet", "nouveau.txt")), false);
    } finally { suite.release(); }
  });
});

test("IA qui accepte l'appel sans outils (Claude) : aucun espace de travail ; IA sans espace qui refuse : erreur", async () => {
  const conv = createConversation("relecture", "boby");
  const vus: AskRequest[] = [];
  await avecMock(async (req) => { vus.push(req); return null; }, true, async () => {
    assert.equal((await askTextFor(conv.id)(entree())).status, "done");
    assert.equal(vus[0].atelierPath, undefined);
  });
  await avecMock(async () => { throw new Error("Codex ne peut pas fonctionner sans outils hors atelier"); }, false, async () => {
    assert.equal((await askTextFor(conv.id)(entree())).status, "error");
  });
});

test("santé, pause et coût : comme un tour ordinaire", async () => {
  const conv = createConversation("relecture", "boby");
  _resetAllForTest();
  await avecMock(async () => null, false, async () => {
    const avant = getDailyCostUsd();
    assert.equal((await askTextFor(conv.id)(entree())).status, "done");
    assert.ok(getDailyCostUsd() > avant, "le coût de l'appel est compté");
  });
  await avecMock(async () => { throw new Error("panne"); }, false, async () => {
    assert.equal((await askTextFor(conv.id)(entree())).status, "error");
    assert.equal(getBreakerState("mock").consecutiveFailures, 1, "l'échec est compté par le disjoncteur");
  });
  await avecMock(async () => { throw new CooldownError("mock", "rate-limit", Date.now() + 60_000); }, false, async () => {
    assert.equal((await askTextFor(conv.id)(entree())).status, "cooldown");
    assert.ok(getCooldown("mock") > 0, "l'IA est mise en pause");
    assert.equal((await askTextFor(conv.id)(entree())).status, "cooldown", "et n'est plus rappelée");
  });
});

test("IA proposées : ni le faux connecteur, ni une IA en pause ou coupée", () => {
  const ids = (): string[] => missionDeps(() => {}, "x").participants().map((p) => p.id);
  assert.ok(!ids().includes("mock"));
  assert.ok(ids().includes("claude"));
  setCooldown("claude", Date.now() + 60_000);
  try { assert.ok(!ids().includes("claude")); } finally { clearCooldown("claude"); }
  setKilled("claude", true);
  try { assert.ok(!ids().includes("claude")); } finally { setKilled("claude", false); }
  clearCooldown("claude");
});

test("M10 : disjoncteur ouvert en cours de mission : l'IA n'est plus appelée", async () => {
  const conv = createConversation("relecture", "boby");
  _resetAllForTest();
  let appels = 0;
  await avecMock(async () => { appels++; return null; }, false, async () => {
    for (let i = 0; i < 3; i++) recordFailure("mock", new Error("panne"));
    assert.equal(getBreakerState("mock").state, "open");
    assert.equal((await askTextFor(conv.id)(entree())).status, "cooldown");
    assert.equal(appels, 0);
  });
  _resetAllForTest();
});

test("R7 : une IA qui garde ses outils ou cherche sur le web ne lit jamais le projet ; Claude, Codex et celles à atelier le peuvent", async () => {
  for (const [id, kind, atelier, attendu] of [["claude", "cli", true, true], ["codex", "cli", true, true], ["kimi", "cli", false, true], ["agy", "cli", false, false], ["opencode", "cli", false, false], ["perplexity", "api", false, false], ["autre_api", "api", false, true]] as const) {
    assert.equal(peutLireLeProjet({ id, kind, supportsAtelier: atelier }), attendu, id);
  }
  // Même garde sur l'appel : une IA aux outils ouverts n'est jamais appelée, et le conducteur retombe sur la constructrice seule.
  const conv = createConversation("relecture", "boby");
  let appels = 0;
  await avecMock(async () => { appels++; return null; }, false, async () => {
    const c = getConnector("mock")!; const kind = Object.getOwnPropertyDescriptor(c, "kind")!;
    Object.defineProperty(c, "kind", { value: "cli", configurable: true });
    try { assert.equal((await askTextFor(conv.id)(entree())).status, "error"); } finally { Object.defineProperty(c, "kind", kind); }
    assert.equal(appels, 0);
  });
});

test("R21 : une IA constructrice en pause ou coupée par le disjoncteur met le tour en pause, jamais en échec", async () => {
  const { missionBuildTurn } = await import("../orchestrator.ts");
  const conv = createConversation("construction", "boby");
  const tour = () => missionBuildTurn({ connectorId: "claude", conversationId: conv.id, prompt: "Construis", system: "", signal: new AbortController().signal }, () => {});
  _resetAllForTest();
  setCooldown("claude", Date.now() + 60_000);
  try { assert.equal((await tour()).status, "cooldown", "limite atteinte avant l'appel"); } finally { clearCooldown("claude"); }
  for (let i = 0; i < 3; i++) recordFailure("claude", new Error("panne"));
  try { assert.equal(getBreakerState("claude").state, "open"); assert.equal((await tour()).status, "cooldown", "disjoncteur ouvert"); } finally { _resetAllForTest(); }
  assert.equal((await missionBuildTurn({ connectorId: "inconnu", conversationId: conv.id, prompt: "x", system: "", signal: new AbortController().signal }, () => {})).status, "error", "une IA inconnue reste une erreur");
});

test("R22 : un tour de construction d'un projet confié ne reçoit pas la règle « photo ou vidéo » du chat", async () => {
  const { missionBuildTurn } = await import("../orchestrator.ts");
  const conv = createConversation("construction", "boby");
  const prompt = "Critères : Les images s'affichent ; photos de la carte. Construis la page.";
  const systemes: string[] = [];
  await avecMock(async (req) => { systemes.push(req.system ?? ""); return null; }, true, async () => {
    const tour = await missionBuildTurn({ connectorId: "mock", conversationId: conv.id, prompt, system: "Tu construis.", signal: new AbortController().signal }, () => {});
    assert.equal(tour.status, "done");
  });
  assert.equal(systemes.length, 1);
  assert.doesNotMatch(systemes[0]!, /boby-media/);
});
