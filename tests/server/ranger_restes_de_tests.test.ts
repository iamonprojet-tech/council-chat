import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";

const SCRIPT = join(import.meta.dirname, "../../scripts/ranger-restes-de-tests.mjs");

test("rangement : à blanc ne change rien, appliquer archive, annuler restaure, le travail réel reste", () => {
  const dir = mkdtempSync(join(tmpdir(), "boby-rangement-"));
  const path = join(dir, "t.sqlite");
  try {
    const db = new DatabaseSync(path);
    db.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, archived_at TEXT);
      CREATE TABLE conversations(id TEXT PRIMARY KEY, title TEXT, project_id TEXT, created_at TEXT, archived_at TEXT);
      CREATE TABLE messages(id TEXT PRIMARY KEY, conversation_id TEXT);
      CREATE TABLE agentic_runs(id TEXT PRIMARY KEY, goal TEXT, status TEXT, created_at TEXT, updated_at TEXT, error TEXT, finished_at TEXT);
      INSERT INTO projects VALUES ('p1','inject-proj',NULL),('p2','Chantier Garnier',NULL),('p3','Eval run 2026-05-24',NULL);
      INSERT INTO conversations VALUES ('c1','Conseil 10:00 — Chantier Garnier','p2','2020-01-01T00:00:00Z',NULL),('c2','Facture Garnier','p2','2020-01-01T00:00:00Z',NULL),('c3','Conseil 11:00','p3','2020-01-01T00:00:00Z',NULL);
      INSERT INTO messages VALUES ('m1','c2'),('m2','c3');
      INSERT INTO agentic_runs VALUES ('r1','vieille demande','needs_confirm','2020-01-01T00:00:00Z','2020-01-01T00:00:00Z',NULL,NULL),('r2','demande récente','needs_confirm','2099-01-01T00:00:00Z','2099-01-01T00:00:00Z',NULL,NULL);`);
    db.close();
    const run = (...a: string[]) => spawnSync(process.execPath, [SCRIPT, "--db", path, ...a], { encoding: "utf8" });
    const etat = () => {
      const d = new DatabaseSync(path);
      const r = {
        projets: (d.prepare("SELECT id FROM projects WHERE archived_at IS NOT NULL ORDER BY id").all() as { id: string }[]).map((x) => x.id),
        convs: (d.prepare("SELECT id FROM conversations WHERE archived_at IS NOT NULL ORDER BY id").all() as { id: string }[]).map((x) => x.id),
        runs: (d.prepare("SELECT id,status FROM agentic_runs ORDER BY id").all() as { id: string; status: string }[]).map((x) => `${x.id}:${x.status}`),
      };
      d.close();
      return r;
    };
    run();
    assert.deepEqual(etat(), { projets: [], convs: [], runs: ["r1:needs_confirm", "r2:needs_confirm"] });
    run("--appliquer");
    // p3 porte une discussion non vide (c3) : non archivé ; c1 est vide, titrée « Conseil » : archivée ; c2 et la demande récente restent.
    assert.deepEqual(etat(), { projets: ["p1"], convs: ["c1"], runs: ["r1:aborted", "r2:needs_confirm"] });
    run("--annuler", "--appliquer");
    assert.deepEqual(etat(), { projets: [], convs: [], runs: ["r1:needs_confirm", "r2:needs_confirm"] });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
