// TOCTOU sur la racine du fichier-clé du sidecar gateway.
//
// `makeWriteKey` durcit la racine par `chmodSync(canonicalBase, 0o700)` PUIS
// relit l'état par un `statSync` SÉPARÉ : deux syscalls distincts sur le même
// chemin, donc une fenêtre réelle. `sandbox_gateway_readiness.test.ts` exerce
// bien cette fonction, mais son chmod réussit toujours et rien ne mute le
// dossier entre les deux appels : le refus « permissions 0700 non prouvées »
// n'y est jamais atteint.
//
// Ce test matérialise une mutation EXTERNE RÉELLE dans la fenêtre : un wrapper
// pass-through sur `fs.chmodSync` qui délègue INTÉGRALEMENT au vrai chmod, puis
// rejoue UN vrai `chmod 0755` sur la racine — mutation ensuite constatée par
// l'OS via `statSync`. Aucune primitive n'est remplacée, aucune sortie n'est
// inventée, aucune temporisation.
//
// DEUX contraintes de montage, vérifiées expérimentalement sur Node v22.23 :
//   1. Les exports nommés ESM d'un builtin sont resynchronisés depuis l'objet
//      CJS lors d'un `require()` public — mais UNIQUEMENT tant que la façade
//      ESM n'a pas déjà été liée. Ce fichier ne fait donc AUCUN
//      `import … from "node:fs"` : tout passe par `createRequire`.
//   2. Le module testé doit être importé DYNAMIQUEMENT, après l'injection.
// Contrôle négatif vérifié : avec un import statique de node:fs, ou un patch
// posé après l'import du module, `makeWriteKey` ne refuse pas.

import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const require = createRequire(import.meta.url);
const fs = require("node:fs") as typeof import("node:fs");

const ROOT = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "boby-gw-keyroot-")));

const realChmod = fs.chmodSync;
let injected = 0;

// Pass-through strict : le vrai chmod est TOUJOURS exécuté et son résultat
// rendu. L'unique effet ajouté est un second chmod RÉEL, une seule fois, sur la
// seule racine de ce test — le wrapper est inerte partout ailleurs.
fs.chmodSync = ((path: string, mode: number) => {
  const result = realChmod.call(fs, path, mode);
  if (injected === 0 && mode === 0o700 && path === ROOT) {
    injected = 1;
    realChmod.call(fs, path, 0o755);
  }
  return result;
}) as typeof fs.chmodSync;
require("node:fs"); // resynchronise les exports nommés ESM sur l'objet muté

const { makeWriteKey } = await import("./sandbox_gateway.ts");

after(() => {
  fs.chmodSync = realChmod;
  fs.rmSync(ROOT, { recursive: true, force: true });
});

test("makeWriteKey refuse d'écrire la clé si la racine perd son 0700 entre le chmod et le stat", () => {
  assert.throws(
    () => makeWriteKey(ROOT)("sk-sentinel"),
    /permissions 0700 de la racine fichier-clé non prouvées/,
  );

  // La mutation est UNIQUE et RÉELLE : constatée par l'OS, pas simulée.
  assert.equal(injected, 1, "exactement une injection dans la fenêtre");
  assert.equal(fs.statSync(ROOT).mode & 0o777, 0o755);

  // Conséquence observable qui compte : la racine devenue lisible par le
  // groupe et les autres n'a JAMAIS reçu la clé du fournisseur — le refus
  // tombe avant tout mkdtemp/openSync.
  assert.deepEqual(fs.readdirSync(ROOT).filter((name) => name.startsWith("sgw-")), []);
});
