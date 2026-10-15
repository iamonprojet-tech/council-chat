// POST /api/engine/evolve-self — l'intention « faire évoluer Boby » : validation
// de l'objectif (400), mêmes gardes de gouvernance que l'auto-audit (403/409),
// puis lancement réel jusqu'au 202 et à la pause d'approbation.
//
// Même montage que routes_audit_self.test.ts : faux dépôt « live » (git init +
// 1 commit), BOBY_SELF_REPO / BOBY_PROJECTS_ROOT redirigés vers un tmpdir, tous
// les connecteurs council tués → aucun appel IA, aucun Docker, aucun réseau. Ce
// qui est affirmé : le code HTTP, le mode renvoyé, la conversation, la ligne
// engine_runs (mode + objectif exact), le clone, le live intact, l'audit, et la
// non-régression de l'auto-audit.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";

const TMP = `/tmp/boby-engine-evolve-self-${process.pid}`;
const LIVE = resolve(TMP, "live");
const PROJECTS = resolve(TMP, "projects");
mkdirSync(LIVE, { recursive: true });
mkdirSync(PROJECTS, { recursive: true });
process.env.BOBY_DB_PATH = resolve(TMP, "db.sqlite");
process.env.BOBY_PROJECTS_ROOT = PROJECTS;
process.env.BOBY_SELF_REPO = LIVE;
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_AGENTIC_DRIVER = "openrouter";
delete process.env.OPENROUTER_API_KEY;

const { registerEngineRoutes } = await import("./routes.ts");
const { setSetting, getConversation, getProjectBySlug, listAuditEvents, db: dbEngine } =
  await import("../db.ts");
const { SELF_PROJECT_SLUG, releaseSelfAudit } = await import("./self_audit.ts");
const { listEngineRuns, _resetForTest } = await import("./store.ts");
const { getConnector, listConnectors, markConnectorInferenceSuccess, setKilled } =
  await import("../connectors/registry.ts");
const { setAutonomyHalt } = await import("../autonomy/halt.ts");

const GOAL =
  "Ajoute un compteur de caractères « précis » dans le panneau Moteur,\n" +
  "sans casser l'auto-audit ni toucher src/server/safety/.";

function git(...args: string[]): string {
  return execFileSync("git", args, {
    cwd: LIVE,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
}

const app = Fastify({ logger: false });
registerEngineRoutes(app, () => {});

before(async () => {
  git("init", "-q");
  writeFileSync(resolve(LIVE, "tracked.txt"), "v1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  for (const c of listConnectors()) setKilled(c.id, true);
  await app.ready();
});

/**
 * BOBY-AUDIT-0004 : une mission boby-self exige désormais AU MOINS un
 * participant à l'inférence validée (sans quoi elle est refusée en 409 au lieu
 * d'être présentée comme planifiée par le council). Pour continuer à exercer le
 * parcours complet SANS aucun appel IA, on rend le connecteur `mock`
 * — déterministe, hors réseau — éligible au council et on marque son inférence
 * comme validée. Le planner l'écarte ensuite explicitement (`p.id !== "mock"`),
 * donc le run bascule en exécution directe : c'est exactement le comportement
 * historique de ce test, mais franchement déclaré.
 */
function armerParticipantSansAppelIA(): void {
  const mock = getConnector("mock")!;
  setKilled(mock.id, false);
  (mock as { hideFromCouncil?: boolean }).hideFromCouncil = false;
  markConnectorInferenceSuccess(mock);
}

/** Remet le mock hors council : état par défaut du produit. */
function desarmerParticipant(): void {
  const mock = getConnector("mock")!;
  (mock as { hideFromCouncil?: boolean }).hideFromCouncil = true;
  setKilled(mock.id, true);
}

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

function armGovernance(): void {
  setSetting("engine.enabled", "true");
  setSetting("engine.plan_approval.enabled", "true");
}

function post(url: string, payload: unknown) {
  return app.inject({
    method: "POST",
    url,
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload: payload as Record<string, unknown>,
  });
}

const evolve = (payload: unknown) => post("/api/engine/evolve-self", payload);

/** Attend que le run de fond de la conversation atteigne une pause ou une fin. */
async function waitForRunSettled(conversationId: string) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const run = listEngineRuns(conversationId, "bibi", 1)[0];
    if (run && !["created", "planning"].includes(run.status)) return run;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("le run de fond n'a pas atteint de pause en 15 s");
}

/** Efface les runs pour rouvrir la fenêtre longue (countActiveForProject). */
function resetRuns(): void {
  _resetForTest();
  releaseSelfAudit();
}

test("évolution sans objectif → 400, aucun provisioning", async () => {
  armGovernance();
  const res = await evolve({});
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().ok, false);
  assert.match(res.json().error, /objectif/i);
  assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
});

test("objectif trop court (19 caractères) → 400", async () => {
  armGovernance();
  const res = await evolve({ goal: "a".repeat(19) });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /20/);
  assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
});

test("objectif trop long (4001 caractères) → 400", async () => {
  armGovernance();
  const res = await evolve({ goal: "a".repeat(4001) });
  assert.equal(res.statusCode, 400);
  assert.match(res.json().error, /4000/);
  assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
});

test("moteur désactivé → 403 avant provisioning", async () => {
  setSetting("engine.enabled", "false");
  setSetting("engine.plan_approval.enabled", "true");
  const res = await evolve({ goal: GOAL });
  assert.equal(res.statusCode, 403);
  assert.match(res.json().error, /engine\.enabled=false/);
  assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
});

test("juge humain désarmé (plan_approval OFF) → 403 avant provisioning", async () => {
  setSetting("engine.enabled", "true");
  setSetting("engine.plan_approval.enabled", "false");
  const res = await evolve({ goal: GOAL });
  assert.equal(res.statusCode, 403);
  assert.match(res.json().error, /juge humain requis/);
  assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
});

test("autonomie suspendue (autonomy.halt) → 403 avant provisioning", async () => {
  armGovernance();
  setAutonomyHalt(true, "test");
  try {
    const res = await evolve({ goal: GOAL });
    assert.equal(res.statusCode, 403);
    assert.match(res.json().error, /autonomie suspendue/);
    assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
  } finally {
    setAutonomyHalt(false, "test");
  }
});

test("auto-audit historique non régressé → 202, mode=audit", async () => {
  armerParticipantSansAppelIA();
  armGovernance();
  const res = await post("/api/engine/audit-self", {});
  assert.equal(res.statusCode, 202);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, "audit");
  const conv = getConversation(body.conversation_id);
  assert.equal(conv?.title, "Auto-audit de boby");
  const run = await waitForRunSettled(body.conversation_id);
  assert.equal(run.mode, "audit");
  resetRuns();
});

test("objectif correct → 202, mode=evolution, mission persistée sur le clone isolé", async () => {
  armerParticipantSansAppelIA();
  armGovernance();
  const auditBefore = listAuditEvents(500).filter((e) => e.kind === "engine.evolve_self").length;
  const res = await evolve({ goal: GOAL });

  assert.equal(res.statusCode, 202);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.mode, "evolution");

  // Conversation 'projet' créée, titre reconnaissable, ciblant le projet boby-self.
  const conv = getConversation(body.conversation_id);
  assert.ok(conv, "conversation créée");
  assert.equal(conv!.mode, "projet");
  assert.equal(conv!.project_id, body.project_id);
  assert.match(conv!.title, /Évolution de boby/);

  // Projet isolé + clone peuplé ; live intact.
  const project = getProjectBySlug(SELF_PROJECT_SLUG);
  assert.equal(project?.id, body.project_id);
  assert.ok(existsSync(resolve(PROJECTS, SELF_PROJECT_SLUG, "repo", "tracked.txt")), "clone isolé peuplé");
  assert.equal(git("status", "--porcelain"), "");

  // Mission persistée : mode + objectif exact, et pause d'approbation atteinte
  // sans participant council (aucun appel IA).
  const run = await waitForRunSettled(body.conversation_id);
  assert.equal(run.mode, "evolution");
  assert.equal(run.goal, GOAL);
  assert.equal(run.project_id, body.project_id);
  assert.equal(run.status, "awaiting_plan_approval");

  // Événement d'audit distinct — sans le texte de l'objectif (cross-review HIGH :
  // texte externe libre dans une chaîne ancrée en WORM), seulement son empreinte.
  const events = listAuditEvents(500).filter((e) => e.kind === "engine.evolve_self");
  assert.equal(events.length, auditBefore + 1);
  assert.equal(events[0].payload.conversation_id, body.conversation_id);
  assert.equal(events[0].payload.mode, "evolution");
  assert.equal(events[0].payload.goal, undefined);
  assert.equal(events[0].payload.goal_sha256, createHash("sha256").update(GOAL).digest("hex"));
  assert.equal(events[0].payload.goal_length, GOAL.length);
  assert.ok(!JSON.stringify(events[0].payload).includes("compteur de caractères"), "objectif absent de l'audit");
});

test("mission concurrente (run en attente sur boby-self) → 409", async () => {
  armerParticipantSansAppelIA();
  armGovernance();
  const res = await evolve({ goal: GOAL });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().ok, false);
  resetRuns();
});

test("deux lancements simultanés → un seul 202, l'autre 409 (verrou court)", async () => {
  armerParticipantSansAppelIA();
  armGovernance();
  const [a, b] = await Promise.all([evolve({ goal: GOAL }), evolve({ goal: GOAL })]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [202, 409]);
  const ok = a.statusCode === 202 ? a : b;
  await waitForRunSettled(ok.json().conversation_id);
  resetRuns();
});

test("aucun participant à l'inférence validée → 409, jamais un plan council fantôme", async () => {
  // BOBY-AUDIT-0004 : avant correctif, la mission partait quand même, la phase
  // plan était silencieusement sautée et l'utilisateur se voyait proposer
  // d'approuver une « exécution directe » présentée comme planifiée.
  desarmerParticipant();
  resetRuns();
  armGovernance();
  const res = await evolve({ goal: GOAL });
  assert.equal(res.statusCode, 409);
  const body = res.json() as {
    code: string;
    council_available: boolean;
    candidates: { id: string; validation_path: string }[];
  };
  assert.equal(body.code, "NO_COUNCIL_PARTICIPANTS");
  assert.equal(body.council_available, false);
  // Un chemin de validation BORNÉ est proposé (une sonde par connecteur, jamais
  // « Tester tous » qui engloberait un connecteur sous kill switch).
  for (const candidat of body.candidates) {
    assert.match(candidat.validation_path, /^\/api\/connectors\/[a-z0-9_-]+\/health$/);
  }
  // Aucune mission n'a été créée : le refus intervient AVANT tout lancement.
  const total = dbEngine
    .prepare("SELECT COUNT(*) AS n FROM engine_runs")
    .get() as { n: number };
  assert.equal(total.n, 0, "aucune mission ne doit être créée quand le council est indisponible");
});
