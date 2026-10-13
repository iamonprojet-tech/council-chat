// Racine des données applicatives (BOBY-AUDIT-0009).
//
// Historique du défaut : ~27 emplacements résolvaient leurs chemins par
// `resolve(process.cwd(), "data", …)`. Lancer `npm test` (ou `node --test`)
// depuis le checkout de PRODUCTION créait donc `data/council.sqlite`,
// `data/sandboxes/*` et `data/logs` DANS le répertoire de données de prod —
// une suite de tests pouvait ouvrir puis muter la base live.
//
// Le correctif introduit une racine unique et surchargeable :
//   BOBY_DATA_ROOT      → racine complète des données (tests, instances isolées)
//   BOBY_SANDBOXES_ROOT → racine des worktrees sandbox seule (prime sur la précédente)
//
// Défaut PRODUCTION STRICTEMENT INCHANGÉ : sans variable d'environnement,
// `dataRoot()` vaut `<cwd>/data`, exactement comme avant. Aucune migration,
// aucun déplacement de fichier.
//
// Les valeurs sont résolues À L'APPEL (et non figées à l'import) pour qu'un
// test puisse basculer la racine après chargement du module.
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function fromEnv(name: string): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return resolve(trimmed);
}

// Repli FAIL-CLOSED sous contexte de test. `node --test` positionne
// NODE_TEST_CONTEXT ; sans racine explicite, un fichier de test qui ignore la
// garde `force_test_db` ouvrirait `<cwd>/data/council.sqlite` — la base LIVE
// lorsqu'on lance la suite depuis le checkout de production (incident 11-juin,
// puis BOBY-AUDIT-0009). On lui donne donc d'office un répertoire jetable.
// La production n'est jamais concernée (voir `underTestContext`).
let scratchRoot: string | null = null;

function underTestContext(): boolean {
  if (
    typeof process.env.NODE_TEST_CONTEXT === "string" &&
    process.env.NODE_TEST_CONTEXT.length > 0
  ) return true;
  // BOBY-AUDIT-0009, second tour. NODE_TEST_CONTEXT ne couvre QUE le processus
  // lancé par `node --test`. Les suites créent aussi des enfants `node -e` dont
  // l'environnement est volontairement fermé (allowlist, pour prouver qu'aucun
  // secret du parent ne fuit) : ils n'héritent donc ni de NODE_TEST_CONTEXT ni
  // d'une racine de données, et plusieurs tournent avec `cwd` = racine du DÉPÔT.
  // Ceux-là reconstituaient `<dépôt>/data`. Mesuré par la garde d'attribution du
  // runner : `src/server` y créait `sandboxes`, `src/server/connectors` y créait
  // `council.sqlite`.
  //
  // `NODE_ENV === "test"` est le signal de test que le produit emploie DÉJÀ
  // (executor.ts, jobs/runner.ts, keychain.ts, mcp/external/dispatcher.ts,
  // continuity/*) : on ne crée pas une convention, on s'aligne sur la sienne.
  // La production tourne sous `NODE_ENV=production` — vérifié sur l'unité
  // systemd installée ET sur le processus live. Elle n'est jamais concernée.
  return process.env.NODE_ENV === "test";
}

function testScratchRoot(): string {
  if (scratchRoot === null) {
    // Racine CANONIQUE : les gardes sandbox refusent une racine dont le realpath
    // diffère (macOS : /tmp et /var/folders sont des alias de /private/…).
    scratchRoot = mkdtempSync(join(realpathSync(tmpdir()), "boby-testdata-"));
  }
  return scratchRoot;
}

/**
 * Racine des données applicatives.
 * - `BOBY_DATA_ROOT` si défini ;
 * - sinon un répertoire temporaire jetable en contexte de test
 *   (`node --test`, ou `NODE_ENV=test` pour les processus enfants) ;
 * - sinon `<cwd>/data` — le défaut de PRODUCTION, inchangé.
 */
export function dataRoot(): string {
  const explicit = fromEnv("BOBY_DATA_ROOT");
  if (explicit !== null) return explicit;
  if (underTestContext()) return testScratchRoot();
  return resolve(process.cwd(), "data");
}

/** Racine de données de production, indépendamment du contexte de test. */
export function productionDataRoot(): string {
  return fromEnv("BOBY_DATA_ROOT") ?? resolve(process.cwd(), "data");
}

/** Chemin sous la racine de données. `dataPath("logs")` → `<racine>/logs`. */
export function dataPath(...segments: string[]): string {
  return resolve(dataRoot(), ...segments);
}

/**
 * Racine des worktrees sandbox.
 * `BOBY_SANDBOXES_ROOT` prime sur `BOBY_DATA_ROOT` : une instance peut placer
 * les worktrees sur un autre volume que le reste des données.
 */
export function sandboxesRoot(): string {
  return fromEnv("BOBY_SANDBOXES_ROOT") ?? dataPath("sandboxes");
}
