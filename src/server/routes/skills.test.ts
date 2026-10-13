// Spec 009 — routes /api/skills : 401 sans session, 400/404/409, settings bornés, rescan.
import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";

import Fastify from "fastify";

import { listAuditEvents } from "../db.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { skillsRoot } from "../skills/fs.ts";
import { registerSkillsRoutes } from "./skills.ts";

const app = Fastify({ logger: false });
registerSkillsRoutes(app, { isAuthed: () => true });
const denied = Fastify({ logger: false });
registerSkillsRoutes(denied, { isAuthed: () => false });

function seedFile(name: string, content: string): void {
  mkdirSync(join(skillsRoot(), name), { recursive: true });
  writeFileSync(join(skillsRoot(), name, "SKILL.md"), content);
}

before(async () => {
  await app.ready();
  await denied.ready();
});

after(async () => {
  await app.close();
  await denied.close();
});

type Json = Record<string, unknown>;
async function post(url: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const r = await app.inject({
    method: "POST",
    url,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, payload: body as Json }),
  });
  return { status: r.statusCode, json: r.json() as Json };
}
async function get(url: string): Promise<{ status: number; json: Json }> {
  const r = await app.inject({ method: "GET", url });
  return { status: r.statusCode, json: r.json() as Json };
}

test("401 sans session sur toutes les routes", async () => {
  for (const [method, url] of [
    ["GET", "/api/skills"], ["GET", "/api/skills/x"], ["POST", "/api/skills/rescan"], ["POST", "/api/skills/settings"],
    ["POST", "/api/skills/x/activate"], ["POST", "/api/skills/x/archive"], ["POST", "/api/skills/x/restore"], ["POST", "/api/skills/x/pin"],
  ] as const) {
    const r = await denied.inject({ method, url });
    assert.equal(r.statusCode, 401, `${method} ${url}`);
  }
});

test("rescan crée les nouveaux fichiers en draft (created_by user) et GET liste avec settings", async () => {
  // Le dossier de skills est partagé par les fichiers de test du même dossier : la
  // bibliothèque fournie (bundled.ts) peut déjà y avoir été copiée par un démarrage
  // d'app. Un premier balayage absorbe l'existant pour ne compter que nos fichiers.
  await post("/api/skills/rescan");
  seedFile("route-a", "---\nname: route-a\ndescription: A\nalwaysApply: true\n---\nCorps A\n");
  seedFile("route-bad", "---\nname: route-bad\n---\nsans description\n");
  const scan = await post("/api/skills/rescan");
  assert.equal(scan.status, 200);
  assert.equal(scan.json.created, 1);
  assert.equal(scan.json.invalid, 1);

  const list = await get("/api/skills");
  assert.equal(list.status, 200);
  const settings = list.json.settings as Json;
  assert.equal(settings.enabled, false, "gate OFF par défaut");
  assert.equal(settings.agent_write_enabled, false);
  assert.equal(settings.auto_archive_enabled, false);
  assert.equal(settings.stale_after_days, 30);
  assert.equal(settings.archive_after_days, 90);
  const skills = list.json.skills as Array<Json>;
  const a = skills.find((s) => s.name === "route-a")!;
  assert.equal(a.status, "draft");
  assert.equal(a.created_by, "user");
  assert.equal(a.always_apply, true);
  assert.equal("content" in a, false, "la liste ne sert pas le corps");
  const bad = skills.find((s) => s.name === "route-bad")!;
  assert.equal(bad.status, "invalid");
  assert.match(String(bad.invalid_reason), /description/);

  const filtered = await get("/api/skills?status=invalid");
  assert.ok((filtered.json.skills as Array<Json>).every((s) => s.status === "invalid"));
  assert.equal((await get("/api/skills?status=bizarre")).status, 400);
});

test("GET /api/skills/:name : fiche + content + references + versions ; 404 inconnu", async () => {
  const r = await get("/api/skills/route-a");
  assert.equal(r.status, 200);
  const skill = r.json.skill as Json;
  assert.equal(skill.content, "Corps A");
  assert.deepEqual(skill.references, []);
  assert.equal((skill.versions as Array<Json>).length, 1);
  assert.equal((await get("/api/skills/nope")).status, 404);
});

test("transitions : activate 404/409, archive 409 (archivée, épinglée, reason trop long → 400), restore 409, pin 400", async () => {
  assert.equal((await post("/api/skills/nope/activate")).status, 404);
  assert.equal((await post("/api/skills/route-bad/activate")).status, 409, "invalid non activable");
  assert.equal((await post("/api/skills/route-bad/archive")).status, 409, "invalid non archivable (archive → restore la ferait revenir)");
  assert.equal((await post("/api/skills/route-a/activate")).status, 200);
  assert.equal((await post("/api/skills/route-a/activate")).status, 409, "déjà active");
  assert.equal((await post("/api/skills/route-a/restore")).status, 409, "non archivée");

  assert.equal((await post("/api/skills/route-a/pin", { pinned: "oui" })).status, 400);
  assert.equal((await post("/api/skills/route-a/pin", { pinned: true })).status, 200);
  assert.equal((await post("/api/skills/route-a/archive", { reason: "x" })).status, 409, "épinglée");
  assert.equal((await post("/api/skills/route-a/pin", { pinned: false })).status, 200);
  assert.equal((await post("/api/skills/route-a/archive", { reason: "r".repeat(201) })).status, 400);
  const arch = await post("/api/skills/route-a/archive", { reason: "obsolète" });
  assert.equal(arch.status, 200);
  assert.equal((arch.json.skill as Json).status, "archived");
  assert.equal((await post("/api/skills/route-a/archive")).status, 409, "déjà archivée");
  const restored = await post("/api/skills/route-a/restore");
  assert.equal(restored.status, 200);
  assert.equal((restored.json.skill as Json).status, "active");
  // archive sans corps JSON (pas de content-type) passe aussi.
  assert.equal((await post("/api/skills/route-a/archive")).status, 200);
});

test("settings : booléens et jours 1-365, 400 hors bornes, audit skills.settings, registre resynchronisé", async () => {
  assert.equal((await post("/api/skills/settings", { enabled: "true" })).status, 400);
  assert.equal((await post("/api/skills/settings", { stale_after_days: 0 })).status, 400);
  assert.equal((await post("/api/skills/settings", { archive_after_days: 366 })).status, 400);
  assert.equal((await post("/api/skills/settings", { archive_after_days: 1.5 })).status, 400);
  assert.equal((await post("/api/skills/settings", {})).status, 400);
  assert.equal((await post("/api/skills/settings", { inconnu: true })).status, 400);

  const ok = await post("/api/skills/settings", { enabled: true, stale_after_days: 7, archive_after_days: 365, agent_write_enabled: true });
  assert.equal(ok.status, 200);
  const s = ok.json.settings as Json;
  assert.equal(s.enabled, true);
  assert.equal(s.stale_after_days, 7);
  assert.equal(s.archive_after_days, 365);
  assert.equal(s.agent_write_enabled, true);
  assert.equal(getEntry("skills.create")?.install_status, "ready", "gate ON ⇒ outil d'écriture enregistré");
  assert.equal(getEntry("skills.create")?.requires_confirm, true);

  const off = await post("/api/skills/settings", { enabled: false, agent_write_enabled: false, auto_archive_enabled: false });
  assert.equal(off.status, 200);
  assert.equal(getEntry("skills.create")?.install_status, "disabled", "gate OFF ⇒ outil désactivé, jamais supprimé");
  assert.ok(listAuditEvents(50).some((e) => e.kind === "skills.settings"));
});
