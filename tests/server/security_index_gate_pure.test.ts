// Branches pures de `security-index-gate.mjs` non exercées par
// `security_index_gate.test.ts` : format d'objet Git sha256, comparateurs de
// tri à plus d'un élément, et chaque clause isolée des validateurs de policy,
// de lock npm et d'épinglage conteneur.
//
// 100 % hors ligne : aucune de ces fonctions ne lance de scanner.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  SecurityGateError,
  applyExactAllowlist,
  loadTrustedAssets,
  parseIndexEntries,
  validateContainerPins,
  validateNodeLock,
  validatePolicy,
} from "../../scripts/security-index-gate.mjs";

const OID40 = "a".repeat(40);
const OID64 = "b".repeat(64);
const SRI = `sha512-${"A".repeat(86)}==`;

const scratch: string[] = [];
function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  scratch.push(root);
  return root;
}

function expectCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (error: SecurityGateError) => {
    assert.equal(error.code, code, `${error.code} !== ${code} (${error.message})`);
    return true;
  });
}

function basePolicy(): Record<string, unknown> {
  return structuredClone(loadTrustedAssets().policy);
}

test.after(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

test("parseIndexEntries accepte le format objet sha256 et trie dans les deux sens", () => {
  const sha256Raw = Buffer.from(`100644 ${OID64} 0\ta.txt\0`);
  assert.deepEqual(
    parseIndexEntries(sha256Raw, "sha256"),
    [{ mode: "100644", oid: OID64, path: "a.txt" }],
  );
  // Un OID sha1 n'est pas recevable quand le dépôt annonce sha256.
  expectCode(() => parseIndexEntries(Buffer.from(`100644 ${OID40} 0\ta.txt\0`), "sha256"), "INVALID_INDEX");

  // Trois entrées désordonnées : le comparateur doit rendre les deux sens.
  const unsorted = Buffer.from(
    ["z.txt", "a.txt", "m.txt"].map((path) => `100644 ${OID40} 0\t${path}\u0000`).join(""),
  );
  assert.deepEqual(
    parseIndexEntries(unsorted).map((entry: { path: string }) => entry.path),
    ["a.txt", "m.txt", "z.txt"],
  );
});

test("validatePolicy exige chaque pin de configuration, de bundle et d'allowlist", () => {
  // Configuration scanner absente de la policy (clé retirée, pas altérée).
  for (const name of ["gitleaks", "semgrep"]) {
    const policy = basePolicy() as { config_sha256: Record<string, unknown> };
    delete policy.config_sha256[name];
    expectCode(() => validatePolicy(policy), "INVALID_POLICY");
  }

  // Bundle Semgrep : racine relative, puis empreinte d'arbre non canonique.
  const relativeRoot = basePolicy() as { tools: Record<string, Record<string, unknown>> };
  relativeRoot.tools.semgrep.tree_root = "opt/boby-security-tools";
  expectCode(() => validatePolicy(relativeRoot), "INVALID_POLICY");

  const badTree = basePolicy() as { tools: Record<string, Record<string, unknown>> };
  badTree.tools.semgrep.tree_sha256 = "pas-un-sha256";
  expectCode(() => validatePolicy(badTree), "INVALID_POLICY");

  // Allowlist TruffleHog : détecteur et chemin valides, mais ligne ou empreinte
  // brute invalides — chaque clause doit fermer indépendamment.
  for (const broken of [
    { detector: "AWS", path: "src/x.ts", line: 0, raw_sha256: OID64 },
    { detector: "AWS", path: "src/x.ts", line: 1.5, raw_sha256: OID64 },
    { detector: "AWS", path: "src/x.ts", line: 3, raw_sha256: "trop-court" },
  ]) {
    const policy = basePolicy() as { trufflehog_allowlist: unknown[] };
    policy.trufflehog_allowlist = [broken];
    expectCode(() => validatePolicy(policy), "INVALID_POLICY");
  }
});

test("applyExactAllowlist tolère une allowlist absente et refuse les doublons", () => {
  const finding = { detector: "AWS", path: "src/x.ts", line: 3, raw_sha256: OID64 };
  // Allowlist absente : tout finding est inattendu, rien n'est consommé.
  for (const allowlist of [undefined, null, []]) {
    assert.deepEqual(applyExactAllowlist([finding], allowlist), [finding]);
  }
  // Allowlist exacte : le finding est consommé et rien ne reste.
  assert.deepEqual(applyExactAllowlist([finding], [finding]), []);
  // Doublon dans l'allowlist : refus fail-closed avant toute comparaison.
  expectCode(() => applyExactAllowlist([], [finding, { ...finding }]), "INVALID_POLICY");
});

function lockRoot(
  packages: Record<string, unknown>,
  pkg: Record<string, unknown> = {},
): string {
  const root = tempRoot("boby-security-lock-");
  writeFileSync(join(root, "package.json"), `${JSON.stringify(pkg)}\n`);
  writeFileSync(join(root, "package-lock.json"), `${JSON.stringify({
    lockfileVersion: 3,
    packages: { "": {}, ...packages },
  })}\n`);
  return root;
}

test("validateNodeLock inspecte aussi le paquet racine et le graphe déclaré", () => {
  const pinned = {
    resolved: "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
    integrity: SRI,
    version: "1.0.0",
  };

  // Le paquet racine ("") porte un graphe : sa dépendance doit exister au lock.
  const missingRoot = lockRoot({ "": { dependencies: { absente: "^1" } } } as never);
  expectCode(
    () => validateNodeLock(missingRoot, { npm_install_scripts: [] }),
    "INVALID_NODE_LOCK",
  );

  // Un graphe non-objet est refusé, avec le libellé "." pour la racine.
  const arrayGraph = lockRoot({ "": { dependencies: [] } } as never, { dependencies: [] });
  assert.throws(
    () => validateNodeLock(arrayGraph, { npm_install_scripts: [] }),
    /graphe npm invalide: \./,
  );

  // URL de registre portant un identifiant embarqué : refusée.
  const credentialed = lockRoot({
    "node_modules/left-pad": {
      ...pinned,
      resolved: "https://user@registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz",
    },
  });
  expectCode(
    () => validateNodeLock(credentialed, { npm_install_scripts: [] }),
    "INVALID_NODE_LOCK",
  );

  // Policy sans inventaire de scripts d'installation : le défaut est la liste
  // vide, donc un paquet à script d'installation diverge.
  const withScript = lockRoot({
    "node_modules/left-pad": { ...pinned, hasInstallScript: true },
  });
  expectCode(() => validateNodeLock(withScript, {}), "INVALID_NODE_LOCK");

  // Cas nominal : le lock est cohérent, l'inventaire correspond.
  const ok = lockRoot({ "node_modules/left-pad": pinned });
  assert.deepEqual(
    validateNodeLock(ok, { npm_install_scripts: [] }),
    { package_count: 1, install_scripts: [] },
  );
});

test("validateContainerPins trie les références non pinnées par chemin puis par image", () => {
  const root = tempRoot("boby-security-pins-");
  mkdirSync(join(root, "infra"), { recursive: true });
  // Deux références non pinnées dans le MÊME fichier : seul le comparateur
  // secondaire (référence) peut alors les départager.
  writeFileSync(join(root, "infra", "compose.yml"), [
    "services:",
    "  b:",
    "    image: zeta:1",
    "  a:",
    "    image: alpha:1",
    "",
  ].join("\n"));
  writeFileSync(join(root, "compose.yaml"), "services:\n  x:\n    image: middle:1\n");

  assert.throws(
    () => validateContainerPins(root, { legacy_unpinned_images: [] }),
    (error: SecurityGateError) => {
      assert.equal(error.code, "UNPINNED_CONTAINER");
      assert.deepEqual(error.details, [
        { path: "compose.yaml", reference: "middle:1" },
        { path: "infra/compose.yml", reference: "alpha:1" },
        { path: "infra/compose.yml", reference: "zeta:1" },
      ]);
      return true;
    },
  );

  // Déclarées comme héritage : la gate les accepte, dans n'importe quel ordre.
  const waived = validateContainerPins(root, {
    legacy_unpinned_images: [
      { path: "infra/compose.yml", reference: "zeta:1" },
      { path: "compose.yaml", reference: "middle:1" },
      { path: "infra/compose.yml", reference: "alpha:1" },
    ],
  });
  assert.equal(waived.legacy_waived.length, 3);
});
