// Fenêtre TOCTOU de `copyDependencySnapshot`.
//
// `scanTree` valide l'arbre AVANT la copie ; les validations internes de la
// copie couvrent l'intervalle qui suit, où un tiers peut encore substituer une
// entrée. Les éprouver exige donc de muter l'arbre PENDANT la copie, une seule
// fois, sur une entrée que la copie n'a pas encore atteinte — avec de vrais
// objets du système de fichiers (fichier, symlink, FIFO), aucune sortie simulée.
//
// Ordre de parcours : `readdirSync(...).sort(Buffer.compare)`, donc
// `a-plain.txt` < `b-target.txt` < `c-entry`. On injecte au moment où la copie
// atteint `c-entry` : l'inventaire initial est déjà terminé et validé.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, test } from "node:test";

import { copyDependencySnapshot } from "../../scripts/build-web-release.mjs";

const scratch: string[] = [];

afterEach(() => {
  while (scratch.length > 0) rmSync(scratch.pop()!, { recursive: true, force: true });
});

/** Arbre valide : deux fichiers et un symlink interne, tous acceptés par scanTree. */
function validTree(): { root: string; source: string; entry: string } {
  const root = mkdtempSync(join(tmpdir(), "boby-toctou-"));
  scratch.push(root);
  const source = join(root, "source");
  mkdirSync(source, { mode: 0o700 });
  writeFileSync(join(source, "a-plain.txt"), "alpha\n", { mode: 0o600 });
  writeFileSync(join(source, "b-target.txt"), "beta\n", { mode: 0o600 });
  symlinkSync("b-target.txt", join(source, "c-entry"));
  return { root, source, entry: join(source, "c-entry") };
}

/**
 * Lance la copie en substituant `c-entry` exactement une fois, au moment où la
 * copie l'atteint. Rend l'erreur observée et le nombre d'injections réalisées.
 */
function copyWithSubstitution(
  substitute: (entry: string) => void,
): { error: Error & { code?: string }; injections: number; destination: string } {
  const { root, source, entry } = validTree();
  const destination = join(root, "snapshot");
  let injections = 0;
  let caught: (Error & { code?: string }) | null = null;
  try {
    copyDependencySnapshot(source, destination, (sourcePath: string) => {
      if (basename(sourcePath) !== basename(entry)) return;
      injections += 1;
      substitute(entry);
    });
  } catch (error) {
    caught = error as Error & { code?: string };
  }
  assert.ok(caught, "la copie doit refuser la substitution");
  assert.equal(injections, 1, "la substitution doit être injectée exactement une fois");
  return { error: caught, injections, destination };
}

test("copie : un symlink devenu pendant après l'inventaire est refusé", () => {
  // La cible réelle disparaît alors que l'inventaire l'avait vue : `realpathSync`
  // ne résout plus rien pour `c-entry`.
  const { error, destination } = copyWithSubstitution((entry) => {
    unlinkSync(join(entry, "..", "b-target.txt"));
  });
  assert.equal(error.code, "INVALID_BUILD_TREE");
  assert.match(error.message, /^symlink dépendance pendant: c-entry$/);
  assert.equal(existsSync(join(destination, "c-entry")), false, "aucune entrée substituée n'est copiée");
});

test("copie : un symlink redirigé hors racine après l'inventaire est refusé", () => {
  // La cible existe toujours (donc `realpathSync` réussit), mais elle sort de
  // la racine : c'est la garde de confinement qui doit trancher.
  const { error, destination } = copyWithSubstitution((entry) => {
    unlinkSync(entry);
    // /etc/hosts existe sur Linux comme sur macOS (/etc/hostname n'existe pas sur macOS,
    // ce qui ferait classer le lien « pendant » au lieu d'« externe »).
    symlinkSync("/etc/hosts", entry);
  });
  assert.equal(error.code, "INVALID_BUILD_TREE");
  assert.match(error.message, /^symlink dépendance externe: c-entry$/);
  assert.equal(existsSync(join(destination, "c-entry")), false, "aucune entrée substituée n'est copiée");
});

test("copie : une entrée devenue FIFO après l'inventaire est refusée", () => {
  // Ni fichier, ni dossier, ni lien : un objet que la copie ne doit jamais
  // matérialiser dans l'instantané.
  const { error, destination } = copyWithSubstitution((entry) => {
    unlinkSync(entry);
    execFileSync("/usr/bin/mkfifo", [entry]);
  });
  assert.equal(error.code, "INVALID_BUILD_TREE");
  assert.match(error.message, /^entrée dépendance interdite: c-entry$/);
  assert.equal(existsSync(join(destination, "c-entry")), false, "aucune entrée substituée n'est copiée");
});

test("copie : sans substitution, l'instantané complet est accepté", () => {
  // Contre-épreuve : le même arbre, sans injection, se copie intégralement.
  const { root, source } = validTree();
  const destination = join(root, "snapshot");
  copyDependencySnapshot(source, destination);
  assert.deepEqual(readdirSync(destination).sort(), ["a-plain.txt", "b-target.txt", "c-entry"]);
});
