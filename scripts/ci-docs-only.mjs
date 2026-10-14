#!/usr/bin/env node
// La PR ne touche-t-elle que de la documentation ? (CI allégée, 2026-10-14)
//
// Si oui, la CI saute les tests et le build ; typecheck et scans de sécurité
// (gitleaks, semgrep, trivy) tournent toujours. Le doute vaut « non » :
//
//   * seuls comptent comme documentation les `.md` sous docs/ ou à la racine
//     (les `.md` sous src/, comme les SKILL.md, sont chargés par le produit) ;
//   * un `.md` dont le chemin apparaît hors commentaire dans le code, les
//     tests, les scripts, le déploiement ou la CI (docs/constitution.default.md
//     lu à l'exécution, docs/INSTALL.md vérifié par un test…) déclenche la
//     campagne complète ;
//   * liste vide ou recherche en erreur : campagne complète.
//
// Usage : node scripts/ci-docs-only.mjs <fichier listant les chemins modifiés>
// Sortie : `docs_only=true|false`.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const CODE_PATHSPECS = ["src", "tests", "scripts", "deploy", ".github", ":(exclude)tests/eval"];

/** Ligne `git grep -n` dont l'occurrence de `path` est dans un commentaire. */
function inComment(line, path) {
  const content = line.replace(/^[^:]*:\d+:/, "");
  const before = content.slice(0, content.indexOf(path)).trimStart();
  return before.startsWith("*") || before.startsWith("#") || before.includes("//");
}

/** Le chemin est-il cité hors commentaire par du code ? En cas d'erreur : oui. */
export function citedByCode(path, cwd = process.cwd()) {
  const r = spawnSync("git", ["grep", "-n", "--fixed-strings", "-e", path, "--", ...CODE_PATHSPECS], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status === 1) return false;
  if (r.status !== 0) return true;
  return r.stdout.split("\n").filter(Boolean).some((line) => !inComment(line, path));
}

export function isDocsOnly(paths, cited = citedByCode) {
  if (paths.length === 0) return false;
  return paths.every((path) =>
    (path.startsWith("docs/") || !path.includes("/")) && path.endsWith(".md") && !cited(path));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const paths = readFileSync(process.argv[2], "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
  process.stdout.write(`docs_only=${isDocsOnly(paths)}\n`);
}
