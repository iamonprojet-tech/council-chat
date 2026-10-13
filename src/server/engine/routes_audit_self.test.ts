// POST /api/engine/audit-self — la porte de gouvernance de l'auto-audit, puis le
// lancement réel jusqu'au 202.
//
// Le lancement n'est PAS mockable de l'extérieur : il faut franchir les quatre
// gardes (gouvernance, kill-switch autonomie, anti-concurrence longue, verrou
// court) puis provisionner un vrai clone git. On monte donc un faux dépôt
// « live » (git init + 1 commit) et on redirige BOBY_SELF_REPO /
// BOBY_PROJECTS_ROOT vers un tmpdir : aucun Docker, aucun réseau, aucune
// approche de la prod. Ce qui est affirmé ici, ce sont les conséquences
// observables : le code HTTP, le message de refus, et l'existence en base de la
// conversation, du projet boby-self et du clone.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";

// Isolation OBLIGATOIRE avant tout import (incident 5-juin) : BOBY_PROJECTS_ROOT
// est lu à l'import de projects/workspace.ts, il ne peut donc pas être posé plus
// tard. Driver agentique volontairement indisponible (openrouter sans clé) pour
// que le runEngine lancé en arrière-plan meure immédiatement, sans réseau.
const TMP = `/tmp/boby-engine-audit-self-${process.pid}`;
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
const { setSetting, getConversation, getProjectBySlug } = await import("../db.ts");
const { SELF_PROJECT_SLUG } = await import("./self_audit.ts");
const { getConnector, listConnectors, markConnectorInferenceSuccess, setKilled } =
  await import("../connectors/registry.ts");

/**
 * BOBY-AUDIT-0004 : une mission boby-self exige au moins un participant à
 * l'inférence validée. On arme le connecteur `mock` (déterministe, hors réseau)
 * pour exercer le parcours complet SANS aucun appel IA — le planner l'écarte
 * ensuite explicitement, donc le run bascule en exécution directe.
 */
function armerParticipantSansAppelIA(): void {
  const mock = getConnector("mock")!;
  setKilled(mock.id, false);
  (mock as { hideFromCouncil?: boolean }).hideFromCouncil = false;
  markConnectorInferenceSuccess(mock);
}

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
  // Faux dépôt « live » de boby : le clone du self-audit part de là.
  git("init", "-q");
  writeFileSync(resolve(LIVE, "tracked.txt"), "v1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  // Aucun connecteur council actif → le runEngine de fond ne sort jamais du process.
  for (const c of listConnectors()) setKilled(c.id, true);
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

function auditSelf(payload: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: "/api/engine/audit-self",
    headers: { "x-boby-user": "bibi", "content-type": "application/json" },
    payload,
  });
}

test("moteur désactivé → 403, aucun provisioning", async () => {
  setSetting("engine.enabled", "false");
  setSetting("engine.plan_approval.enabled", "true");
  const res = await auditSelf();

  assert.equal(res.statusCode, 403);
  assert.equal(res.json().ok, false);
  assert.match(res.json().error, /engine\.enabled=false/);
  // Refus AVANT tout provisioning : pas de projet boby-self créé.
  assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
});

test("juge humain désarmé (plan_approval OFF) → 403", async () => {
  setSetting("engine.enabled", "true");
  setSetting("engine.plan_approval.enabled", "false");
  const res = await auditSelf();

  assert.equal(res.statusCode, 403);
  assert.equal(res.json().ok, false);
  assert.match(res.json().error, /juge humain requis/);
  assert.equal(getProjectBySlug(SELF_PROJECT_SLUG), null);
});

test("gouvernance armée → 202, clone isolé provisionné et mission lancée", async () => {
  armerParticipantSansAppelIA();
  setSetting("engine.enabled", "true");
  setSetting("engine.plan_approval.enabled", "true");
  const res = await auditSelf({ goal: "relire le module de routage moteur" });

  assert.equal(res.statusCode, 202);
  const body = res.json();
  assert.equal(body.ok, true);

  // La conversation 'projet' existe réellement et cible le projet provisionné.
  const conv = getConversation(body.conversation_id);
  assert.ok(conv, "conversation créée");
  assert.equal(conv!.mode, "projet");
  assert.equal(conv!.project_id, body.project_id);

  // Le projet boby-self est enregistré et son clone contient le code live…
  const project = getProjectBySlug(SELF_PROJECT_SLUG);
  assert.ok(project, "projet boby-self enregistré");
  assert.equal(project!.id, body.project_id);
  assert.ok(
    existsSync(resolve(PROJECTS, SELF_PROJECT_SLUG, "repo", "tracked.txt")),
    "clone isolé peuplé depuis le dépôt live",
  );
  // …et le dépôt live n'a PAS été touché.
  assert.equal(git("status", "--porcelain"), "");
});
