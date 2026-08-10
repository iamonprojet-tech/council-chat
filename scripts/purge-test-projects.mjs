#!/usr/bin/env node
// Purge des projets de test accumulés en base (audit UI 2026-08-10, P2 #13).
//
// Le smoke écrivait dans la base de production faute d'isolation (corrigé par
// `scripts/run-smoke.mjs`) : 111 lignes de projets « test-memory-1/2 »,
// « inject-proj », smokes de PR et runs moteur y sont restées, toutes affichées
// « En attente » dans l'écran Projets.
//
// DRY-RUN PAR DÉFAUT — la suppression exige `--apply`, une décision humaine.
//
//   node scripts/purge-test-projects.mjs                    # liste seulement
//   node scripts/purge-test-projects.mjs --apply            # supprime
//   node scripts/purge-test-projects.mjs --db /chemin.sqlite
//
// Ne touche QUE les projets dont le nom matche un motif de test ET qui n'ont
// ni workflow lié ni mémoire attachée. Tout projet portant du travail réel est
// conservé, même si son nom ressemble à un nom de test.

import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";

// Mêmes motifs que le filtre de l'écran Projets (ProjectDashboard.tsx), plus
// les smokes de PR qui n'y figuraient pas.
const TEST_PATTERNS = [
  /^test-memory/i,
  /^inject-proj/i,
  /^Eval run/i,
  /Crée (à|un) la racine/i,
  /VERIF_LIVE/i,
  /DEMO\.md/i,
  /^PR\d+[ -]/i,
  /^PostMerge/i,
  /smoke/i,
  /^FooDup$/,
  // Artefacts de run moteur : « Engine — Crée un fichier X à la racine … ».
  // Le motif `Crée (à|un) la racine` hérité de l'UI ne matchait aucun d'eux
  // (le texte réel est « Crée un fichier … à la racine »).
  /^Engine —/i,
  /à la racine/i,
];

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const dbIndex = args.indexOf("--db");
const dbPath = resolve(
  dbIndex >= 0 && args[dbIndex + 1] ? args[dbIndex + 1] : "data/council.sqlite",
);

const db = new DatabaseSync(dbPath);
// SQLite désactive les clés étrangères par défaut : sans ce PRAGMA, les
// ON DELETE CASCADE / SET NULL déclarés au schéma ne se déclenchent pas et la
// suppression laisserait des lignes orphelines.
db.exec("PRAGMA foreign_keys = ON");

const isTestName = (name) => TEST_PATTERNS.some((re) => re.test(name ?? ""));

const projects = db.prepare("SELECT id, name, status, last_workflow_id FROM projects").all();

// Un projet référencé où que ce soit porte du travail réel : on ne le supprime
// pas, quel que soit son nom. Conservateur par construction.
const referenced = new Map();
const noteRefs = (label, sql) => {
  for (const row of db.prepare(sql).all()) {
    if (!row.project_id) continue;
    const list = referenced.get(row.project_id) ?? [];
    list.push(label);
    referenced.set(row.project_id, list);
  }
};
noteRefs("mémoire", "SELECT DISTINCT project_id FROM memory_items WHERE project_id IS NOT NULL");
noteRefs("workflow", "SELECT DISTINCT project_id FROM project_workflows");
noteRefs("patch", "SELECT DISTINCT project_id FROM patch_proposals WHERE project_id IS NOT NULL");
noteRefs("ordre de travail", "SELECT DISTINCT project_id FROM work_orders WHERE project_id IS NOT NULL");
noteRefs("conversation", "SELECT DISTINCT project_id FROM conversations WHERE project_id IS NOT NULL");

const doomed = [];
const kept = [];
for (const p of projects) {
  if (!isTestName(p.name)) continue;
  const refs = referenced.get(p.id);
  if (refs || p.last_workflow_id) {
    kept.push({ ...p, why: refs ? refs.join(", ") : "workflow lié" });
    continue;
  }
  doomed.push(p);
}

console.log(`Base           : ${dbPath}`);
console.log(`Projets totaux : ${projects.length}`);
console.log(`À supprimer    : ${doomed.length}`);
console.log(`Conservés (nom de test mais travail rattaché) : ${kept.length}`);

const byName = new Map();
for (const p of doomed) byName.set(p.name, (byName.get(p.name) ?? 0) + 1);
for (const [name, count] of [...byName.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${String(count).padStart(4)} × ${name}`);
}
for (const p of kept) console.log(`  CONSERVÉ : ${p.name} — ${p.why}`);

if (!apply) {
  console.log("\nDRY-RUN — rien n'a été supprimé. Relance avec --apply pour appliquer.");
  process.exit(0);
}

const del = db.prepare("DELETE FROM projects WHERE id = ?");
let removed = 0;
db.exec("BEGIN");
try {
  for (const p of doomed) {
    del.run(p.id);
    removed++;
  }
  db.exec("COMMIT");
} catch (err) {
  db.exec("ROLLBACK");
  console.error("Échec — transaction annulée, aucune ligne supprimée :", err);
  process.exit(1);
}

console.log(`\n${removed} projet(s) supprimé(s).`);
