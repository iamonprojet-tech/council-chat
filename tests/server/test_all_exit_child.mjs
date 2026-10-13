// Process dédié qui exécute le VRAI scripts/test-all.mjs sur une arborescence
// de tests jetable, puis matérialise deux preuves externes :
//   1. l'état du TMPDIR après la sortie (le handler `exit` du runner a-t-il
//      réellement supprimé sa racine `boby-test-*` ?) ;
//   2. la couverture Istanbul attribuée à la source d'origine, versée au
//      rapport UI de la campagne (même mécanisme que tests/server/ui_ssr_render.mjs).
//
// `process.exit` est enveloppé, et l'enveloppe DÉLÈGUE à
// la primitive réelle (`realExit`). Elle ne sert qu'à enregistrer notre propre
// handler `exit` APRÈS celui du runner : les handlers `exit` de Node sont FIFO,
// donc le handler enregistré par test-all.mjs (ligne 81, pendant l'évaluation du
// module) s'exécute AVANT le nôtre. Nous observons donc le TMPDIR et les
// compteurs de couverture APRÈS que la ligne 82 (`rmSync(RUN_ROOT, …)`) a tourné.
//
// argv[2] = fichier JSON de résultat, argv[3] = fichier de couverture Istanbul.
import { readdirSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import assert from "node:assert/strict";
import { register, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { persistIstanbulCoverage } from "../e2e/coverage.mjs";

register("./test_all_instrument_hooks.mjs", import.meta.url);

// Deux courses de quarantaine, limitées au répertoire jetable de cette suite.
const fault = process.env.BOBY_TESTALL_QUARANTINE_FAULT;
if (fault) {
  const root = process.cwd();
  assert.ok(basename(root).startsWith("boby-testall-"));
  assert.equal(fs.realpathSync(root), root);
  assert.equal(fs.lstatSync(root).uid, process.getuid());
  assert.ok(["collision", "refused"].includes(fault));
  const exists = fs.existsSync;
  const rename = fs.renameSync;
  let collided = false;
  fs.existsSync = (path) => {
    if (fault === "collision" && !collided && typeof path === "string" &&
        path.startsWith(join(root, "data.pollution-"))) {
      collided = true;
      fs.mkdirSync(path, { mode: 0o700 });
      fs.writeFileSync(join(path, "OLDER"), "ancienne preuve intacte\n", { mode: 0o600 });
    }
    return exists(path);
  };
  fs.renameSync = (source, destination) => {
    if (fault === "refused" && source === join(root, "data")) {
      throw Object.assign(new Error("fixture quarantine denied"), { code: "EACCES" });
    }
    return rename(source, destination);
  };
  syncBuiltinESMExports();
}

const resultPath = process.argv[2];
const coveragePath = process.argv[3];

const realExit = process.exit.bind(process);
let armed = false;

function arm() {
  if (armed) return;
  armed = true;
  process.on("exit", (code) => {
    const coverage = globalThis.__coverage__ ?? {};
    persistIstanbulCoverage(coveragePath, coverage);
    persistIstanbulCoverage(process.env.BOBY_E2E_COVERAGE_FILE, coverage);
    writeFileSync(resultPath, `${JSON.stringify({
      exitCode: code,
      // Racines jetables laissées derrière par le runner. La ligne 82 vient de
      // s'exécuter : la liste DOIT être vide.
      leftovers: readdirSync(tmpdir()).filter((name) => name.startsWith("boby-test-")),
      coveredFiles: Object.keys(coverage).length,
    })}\n`, { mode: 0o600 });
  });
}

process.exit = (code) => {
  arm();
  return realExit(code);
};

await import(new URL("../../scripts/test-all.mjs", import.meta.url).href);
// Filet : le runner sort toujours par `process.exit()` (scripts/test-all.mjs:221).
arm();
