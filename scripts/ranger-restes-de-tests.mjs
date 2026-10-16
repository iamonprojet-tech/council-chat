#!/usr/bin/env node
// Rangement RÉVERSIBLE des restes d'essais : archive (archived_at), ne supprime rien.
//
//   node scripts/ranger-restes-de-tests.mjs --db /chemin/council.sqlite            # à blanc : liste seulement
//   node scripts/ranger-restes-de-tests.mjs --db /chemin/council.sqlite --appliquer # archive
//   node scripts/ranger-restes-de-tests.mjs --db /chemin/council.sqlite --annuler   # restaure ce que ce script a archivé
//
// Règles (toutes listées ici, aucune autre) :
//  P1 projet dont le nom est un nom d'essai : test-memory-N, inject-proj, Eval run …, smokes de PR,
//     FooDup, AUDIT-<uuid>, « Qualification production … », « Engine — Test de bout en bout … »,
//     « Engine — MISSION PROJET DE TEST … », « Engine — Crée un fichier … à la racine »
//     (et seulement ceux-là : « Engine — creer moi le jeu … » est un vrai projet et reste).
//  C1 discussion VIDE (aucun message) de plus de 1 h, titre « Conseil … » (créée sans envoi).
//  Un projet P1 qui porte une discussion non vide (du travail réel, même nommé comme un test) n'est
//  PAS archivé : il est seulement signalé (« à confirmer »).
//  R1 demande « attend votre accord » (run agentique needs_confirm) de plus de 30 jours : passée en
//     « abandonnée » (aborted) avec la raison écrite ; restauration possible (--annuler la remet en attente).
// Le projet « boby (self-audit) » n'est PAS archivé (créé par la fonction « Améliorer boby », son
// identifiant fixe doit rester libre) ; ses discussions vides le sont par C1.
// Chaque modification est journalisée dans la table settings (clé `rangement_tests_journal`).
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const dbPath = opt("--db");
if (!dbPath) { console.error("Indiquez --db /chemin/council.sqlite"); process.exit(2); }
const appliquer = args.includes("--appliquer");
const annuler = args.includes("--annuler");

const P1 = /^test-memory|^inject-proj|^Eval run|^PR\d+[ -]|^PostMerge|smoke|^FooDup$|^x$|_E2E|^AUDIT-[0-9a-f-]{36}$|^Qualification production |^Engine — (Test de bout en bout|MISSION PROJET DE TEST|Crée un fichier .*à la racine)/i;
const JOURNAL = "rangement_tests_journal";
const now = new Date().toISOString();
const db = new DatabaseSync(dbPath);
const lire = () => { try { return JSON.parse(db.prepare("SELECT value FROM settings WHERE key=?").get(JOURNAL)?.value ?? "[]"); } catch { return []; } };
const ecrire = (j) => db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JOURNAL, JSON.stringify(j));

// Tout ou rien : les modifications et leur journal d'annulation s'écrivent dans une seule transaction.
const transaction = (fn) => { db.exec("BEGIN IMMEDIATE"); try { fn(); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; } };

if (annuler) {
  const j = lire();
  if (!appliquer) { console.log(`À blanc : ${j.length} élément(s) seraient restaurés.`); process.exit(0); }
  transaction(() => { for (const e of j) {
    if (e.t === "projet") db.prepare("UPDATE projects SET archived_at=NULL WHERE id=? AND archived_at=?").run(e.id, e.at);
    if (e.t === "discussion") db.prepare("UPDATE conversations SET archived_at=NULL WHERE id=? AND archived_at=?").run(e.id, e.at);
    if (e.t === "demande") db.prepare("UPDATE agentic_runs SET status='needs_confirm', error=NULL, finished_at=NULL WHERE id=? AND status='aborted' AND error=?").run(e.id, e.raison);
  }
  ecrire([]); });
  console.log(`${j.length} élément(s) restauré(s).`);
  process.exit(0);
}

const tous = db.prepare("SELECT id,name FROM projects WHERE archived_at IS NULL").all().filter((p) => P1.test(p.name));
const porteDuTravail = (id) => db.prepare("SELECT 1 FROM conversations c WHERE c.project_id=? AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id) LIMIT 1").get(id) !== undefined;
const projets = tous.filter((p) => !porteDuTravail(p.id));
const aConfirmer = tous.filter((p) => porteDuTravail(p.id));
const vides = db.prepare(`SELECT c.id,c.title,c.project_id FROM conversations c WHERE c.archived_at IS NULL AND c.title LIKE 'Conseil%'
  AND c.created_at < ? AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id)`).all(new Date(Date.now() - 3_600_000).toISOString());
const convs = new Map(vides.map((c) => [c.id, c]));
const limite = new Date(Date.now() - 30 * 86_400_000).toISOString();
const demandes = db.prepare("SELECT id,goal,created_at FROM agentic_runs WHERE status='needs_confirm' AND updated_at < ?").all(limite);

console.log(`${appliquer ? "APPLIQUÉ" : "À BLANC"} — ${projets.length} projet(s), ${convs.size} discussion(s), ${demandes.length} demande(s) périmée(s)`);
for (const p of aConfirmer) console.log(`  à confirmer ${p.id.slice(0, 8)}  ${p.name.slice(0, 70)}  (porte des discussions non vides : non archivé)`);
for (const p of projets) console.log(`  projet      ${p.id.slice(0, 8)}  ${p.name.slice(0, 70)}`);
for (const c of convs.values()) console.log(`  discussion  ${c.id.slice(0, 8)}  ${c.title.slice(0, 70)}`);
for (const d of demandes) console.log(`  demande     ${d.id.slice(0, 8)}  depuis ${d.created_at.slice(0, 10)}  ${d.goal.slice(0, 60)}`);
if (!appliquer) { console.log("Rien n'a été modifié. Ajoutez --appliquer pour archiver."); process.exit(0); }

const raison = "demande périmée (plus de 30 jours sans réponse), abandonnée par le rangement";
transaction(() => {
  const journal = lire();
  for (const p of projets) { db.prepare("UPDATE projects SET archived_at=? WHERE id=?").run(now, p.id); journal.push({ t: "projet", id: p.id, at: now }); }
  for (const c of convs.values()) { db.prepare("UPDATE conversations SET archived_at=? WHERE id=?").run(now, c.id); journal.push({ t: "discussion", id: c.id, at: now }); }
  for (const d of demandes) { db.prepare("UPDATE agentic_runs SET status='aborted', error=?, finished_at=? WHERE id=?").run(raison, now, d.id); journal.push({ t: "demande", id: d.id, raison }); }
  ecrire(journal);
});
console.log("Terminé. Pour annuler : --annuler --appliquer.");
