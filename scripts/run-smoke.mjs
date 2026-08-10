#!/usr/bin/env node
// Lanceur du smoke — pose une base SQLite JETABLE avant de charger le module.
//
// `src/server/smoke.ts` crée de vrais projets (« test-memory-1 », « inject-proj »…),
// conversations et work orders. Lancé sans BOBY_DB_PATH, il écrivait dans
// `data/council.sqlite` : la base de PRODUCTION. 111 projets de test s'y étaient
// accumulés, tous coincés en « En attente » dans l'écran Projets
// (audit UI 2026-08-10, P2 #13).
//
// L'isolation ne peut pas vivre dans smoke.ts : les imports statiques sont
// hoistés, donc `db.ts` lirait BOBY_DB_PATH avant que le fichier ait pu la
// poser. D'où ce lanceur, qui pose l'env PUIS importe dynamiquement.
//
// Pour viser une base précise (dont la prod, en connaissance de cause) :
//   BOBY_DB_PATH=/chemin/base.sqlite npm run smoke

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let scratch = null;
if (!process.env.BOBY_DB_PATH) {
  scratch = mkdtempSync(join(tmpdir(), "boby-smoke-"));
  process.env.BOBY_DB_PATH = join(scratch, "smoke.sqlite");
  console.log(`[smoke] base jetable : ${process.env.BOBY_DB_PATH}`);
} else {
  console.log(`[smoke] base imposée par BOBY_DB_PATH : ${process.env.BOBY_DB_PATH}`);
}

const cleanup = () => {
  if (!scratch) return;
  try {
    rmSync(scratch, { recursive: true, force: true });
  } catch {
    /* best-effort : le smoke a déjà rendu son verdict */
  }
  scratch = null;
};

try {
  await import("../src/server/smoke.ts");
} finally {
  // smoke.ts peut appeler process.exit ; on couvre les deux sorties.
  process.on("exit", cleanup);
  cleanup();
}
