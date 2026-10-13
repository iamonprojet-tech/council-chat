// Spec 009 — store : upsert idempotent, versions, matrice de transitions, rescan.
import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { listAuditEvents } from "../db.ts";
import { skillsRoot } from "./fs.ts";
import { rescanSkills } from "./scan.ts";
import {
  activateSkill,
  archiveSkill,
  getSkill,
  listSkills,
  listSkillVersions,
  markSkillInvalid,
  pinSkill,
  recordSkillInjection,
  recordSkillInvocation,
  recordSkillView,
  restoreSkill,
  upsertSkill,
} from "./store.ts";
import { validateSkill, type ValidatedSkill } from "./validate.ts";

const NOW = new Date("2026-10-13T10:00:00.000Z");

function valid(name: string, body = "Étape 1. Étape 2.", extra = ""): ValidatedSkill {
  const r = validateSkill(`---\nname: ${name}\ndescription: desc ${name}\n${extra}\n---\n${body}\n`, {});
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  return r.ok ? r.skill : (undefined as never);
}

function auditKinds(prefix = "skill."): string[] {
  return listAuditEvents(500).filter((e) => e.kind.startsWith(prefix)).map((e) => e.kind);
}

test("upsert : création en draft v1, idempotent par sha256, version +1 sur contenu nouveau", () => {
  const a = upsertSkill(valid("up-a"), { createdBy: "user" }, { now: NOW });
  assert.equal(a.outcome, "created");
  assert.equal(a.skill.status, "draft");
  assert.equal(a.skill.version, 1);
  assert.equal(a.skill.created_by, "user");
  assert.equal(a.skill.created_at, NOW.toISOString());

  const same = upsertSkill(valid("up-a"), { createdBy: "user" }, { now: NOW });
  assert.equal(same.outcome, "unchanged");
  assert.equal(same.skill.version, 1);
  assert.equal(listSkillVersions("up-a").length, 1);

  const changed = upsertSkill(valid("up-a", "Étape 1 révisée."), { createdBy: "user" }, { now: NOW });
  assert.equal(changed.outcome, "updated");
  assert.equal(changed.skill.version, 2);
  assert.equal(changed.skill.status, "draft", "statut inchangé pour un fichier");
  const versions = listSkillVersions("up-a");
  assert.deepEqual(versions.map((v) => v.version), [1, 2]);
  assert.equal(versions[0]!.author, "user");
  assert.equal(versions[1]!.content_sha256, changed.skill.content_sha256);
});

test("upsert par un agent : provenance sidecar, draft forcé même sur une skill active", () => {
  upsertSkill(valid("up-agent"), { createdBy: "user" }, { now: NOW });
  assert.equal(activateSkill("up-agent", { now: NOW }).ok, true);
  const r = upsertSkill(
    valid("up-agent", "Nouveau corps proposé par l'agent."),
    { createdBy: "agent", detail: "claude-opus", conversationId: "conv-1", runId: "run-1" },
    { now: NOW, forceDraft: true },
  );
  assert.equal(r.outcome, "updated");
  assert.equal(r.skill.status, "draft");
  assert.equal(r.skill.version, 2);
  // La provenance de création reste celle du fichier d'origine ; l'auteur de la version est l'agent.
  assert.equal(r.skill.created_by, "user");
  assert.equal(listSkillVersions("up-agent")[1]!.author, "agent:claude-opus");

  const created = upsertSkill(valid("up-agent-new"), { createdBy: "agent", detail: "gpt", conversationId: "c", runId: null }, { now: NOW });
  assert.equal(created.skill.created_by, "agent");
  assert.equal(created.skill.created_by_detail, "gpt");
  assert.equal(created.skill.conversation_id, "c");
  assert.equal(created.skill.run_id, null);
  assert.ok(!JSON.stringify(listAuditEvents(50).find((e) => e.kind === "skill.created")?.payload).includes("Étape"), "le corps n'est jamais audité");
});

test("matrice de transitions : activate / archive / restore / pin et 409 sur états interdits", () => {
  upsertSkill(valid("tr-a"), { createdBy: "user" }, { now: NOW });
  assert.deepEqual(activateSkill("tr-zzz"), { ok: false, status: 404, error: "skill inconnue : tr-zzz" });

  const act = activateSkill("tr-a", { now: NOW });
  assert.equal(act.ok && act.skill.status, "active");
  const again = activateSkill("tr-a", { now: NOW });
  assert.equal(!again.ok && again.status, 409);

  const notArchived = restoreSkill("tr-a", { now: NOW });
  assert.equal(!notArchived.ok && notArchived.status, 409);

  const pinned = pinSkill("tr-a", true, { now: NOW });
  assert.equal(pinned.ok && pinned.skill.pinned, true);
  const archPinned = archiveSkill("tr-a", "test", { now: NOW });
  assert.equal(!archPinned.ok && archPinned.status, 409);
  assert.match(!archPinned.ok ? archPinned.error : "", /épinglée/);

  pinSkill("tr-a", false, { now: NOW });
  const arch = archiveSkill("tr-a", "plus utile", { now: NOW });
  assert.equal(arch.ok && arch.skill.status, "archived");
  assert.equal(arch.ok && arch.skill.archived_at, NOW.toISOString());
  assert.equal(arch.ok && arch.skill.archive_reason, "plus utile");
  const archTwice = archiveSkill("tr-a", null, { now: NOW });
  assert.equal(!archTwice.ok && archTwice.status, 409);

  // archive conserve la ligne, le corps et les versions.
  assert.equal(getSkill("tr-a")?.body, "Étape 1. Étape 2.");
  assert.equal(listSkillVersions("tr-a").length, 1);

  const restored = restoreSkill("tr-a", { now: NOW });
  assert.equal(restored.ok && restored.skill.status, "active");
  assert.equal(restored.ok && restored.skill.archived_at, null);

  // archived → active aussi via activate.
  archiveSkill("tr-a", null, { now: NOW });
  assert.equal(activateSkill("tr-a", { now: NOW }).ok, true);
  assert.equal(pinSkill("tr-nope", true).ok, false);

  for (const k of ["skill.created", "skill.activated", "skill.pinned", "skill.archived", "skill.restored"]) {
    assert.ok(auditKinds().includes(k), k);
  }
});

test("invalid : jamais activable (409), motif conservé, idempotent par sha ; redevient draft une fois corrigée", () => {
  const first = markSkillInvalid("inv-a", "name : chaîne attendue", "a".repeat(64), { now: NOW });
  assert.equal(first.outcome, "created");
  assert.equal(first.skill.status, "invalid");
  assert.equal(first.skill.invalid_reason, "name : chaîne attendue");
  assert.equal(markSkillInvalid("inv-a", "autre", "a".repeat(64), { now: NOW }).outcome, "unchanged");
  const act = activateSkill("inv-a", { now: NOW });
  assert.equal(!act.ok && act.status, 409);
  assert.match(!act.ok ? act.error : "", /invalide/);

  const fixed = upsertSkill(valid("inv-a"), { createdBy: "user" }, { now: NOW });
  assert.equal(fixed.skill.status, "draft");
  assert.equal(fixed.skill.invalid_reason, null);
  assert.ok(auditKinds().includes("skill.rejected"));
});

test("télémétrie : compteurs, last_used_at, et tout usage ramène stale → active", () => {
  upsertSkill(valid("tele-a"), { createdBy: "user" }, { now: NOW });
  activateSkill("tele-a", { now: NOW });
  const later = new Date("2026-10-14T10:00:00.000Z");
  recordSkillInjection(["tele-a"], later);
  recordSkillInvocation("tele-a", later);
  recordSkillView("tele-a", later);
  const s = getSkill("tele-a")!;
  assert.equal(s.inject_count, 1);
  assert.equal(s.invoke_count, 1);
  assert.equal(s.view_count, 1);
  assert.equal(s.last_used_at, later.toISOString());
  assert.equal(s.last_invoked_at, later.toISOString());
});

test("listSkills trie par statut puis nom, filtre par statut", () => {
  upsertSkill(valid("list-b"), { createdBy: "user" }, { now: NOW });
  upsertSkill(valid("list-a"), { createdBy: "user" }, { now: NOW });
  activateSkill("list-b", { now: NOW });
  const all = listSkills();
  const idx = (n: string) => all.findIndex((s) => s.name === n);
  assert.ok(idx("list-b") < idx("list-a"), "active avant draft");
  assert.ok(listSkills("active").every((s) => s.status === "active"));
  assert.ok(listSkills("active").some((s) => s.name === "list-b"));
});

test("rescan : fichier nouveau ⇒ draft user ; identique ⇒ aucune écriture ; modifié ⇒ v+1 ; hors format ⇒ invalid", () => {
  const root = skillsRoot();
  mkdirSync(join(root, "scan-ok"), { recursive: true });
  writeFileSync(join(root, "scan-ok", "SKILL.md"), "---\nname: scan-ok\ndescription: ok\n---\ncorps\n");
  mkdirSync(join(root, "scan-bad"), { recursive: true });
  writeFileSync(join(root, "scan-bad", "SKILL.md"), "---\nname: autre-nom\ndescription: ok\n---\ncorps\n");
  mkdirSync(join(root, "sans-skill"), { recursive: true });
  writeFileSync(join(root, "sans-skill", "README.md"), "pas une skill");

  const first = rescanSkills({ now: NOW });
  assert.equal(first.scanned, 2);
  assert.equal(first.created, 1);
  assert.equal(first.invalid, 1);
  assert.equal(getSkill("scan-ok")?.status, "draft");
  assert.equal(getSkill("scan-ok")?.created_by, "user");
  assert.match(getSkill("scan-bad")?.invalid_reason ?? "", /dossier/);

  const second = rescanSkills({ now: NOW });
  assert.equal(second.created, 0);
  assert.equal(second.updated, 0);
  assert.equal(second.unchanged, 2);

  writeFileSync(join(root, "scan-ok", "SKILL.md"), "---\nname: scan-ok\ndescription: ok\n---\ncorps modifié\n");
  const third = rescanSkills({ now: NOW });
  assert.equal(third.updated, 1);
  assert.equal(getSkill("scan-ok")?.version, 2);
});

test("aucun DELETE sur les tables skills dans src/server/skills", () => {
  const dir = new URL(".", import.meta.url);
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".ts") || f.endsWith(".test.ts")) continue;
    const src = readFileSync(new URL(f, dir), "utf8");
    assert.equal(src.includes("DELETE FROM skill"), false, f);
  }
});

test("invalid : l'archivage ne contourne pas l'invalidité (409) ; seule une revalidation réussie en sort", () => {
  upsertSkill(valid("inv-b"), { createdBy: "user" }, { now: NOW });
  activateSkill("inv-b", { now: NOW });
  const broken = markSkillInvalid("inv-b", "frontmatter non fermé (`---` final manquant)", "b".repeat(64), { now: NOW });
  assert.equal(broken.skill.status, "invalid");
  assert.equal(broken.skill.body, "Étape 1. Étape 2.", "l'ancien corps reste en base…");
  const arch = archiveSkill("inv-b", "cache-moi", { now: NOW });
  assert.equal(!arch.ok && arch.status, 409, "…mais ne redevient jamais injectable via archive → restore / activate");
  assert.match(!arch.ok ? arch.error : "", /invalide/);
  assert.equal(getSkill("inv-b")?.status, "invalid");
  assert.equal(getSkill("inv-b")?.archived_at, null);
  assert.equal(restoreSkill("inv-b", { now: NOW }).ok, false);
  assert.equal(activateSkill("inv-b", { now: NOW }).ok, false);
  // Fichier corrigé ⇒ draft (activation par Bibi), motif effacé ; l'archivage redevient possible.
  const fixed = upsertSkill(valid("inv-b", "Corps corrigé."), { createdBy: "user" }, { now: NOW });
  assert.equal(fixed.skill.status, "draft");
  assert.equal(fixed.skill.invalid_reason, null);
  assert.equal(archiveSkill("inv-b", null, { now: NOW }).ok, true);
});
