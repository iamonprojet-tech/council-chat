// Gardes fail-closed de `shell-coverage-runner.mjs` : le harnais de mesure ne
// doit jamais rendre un rapport quand son propre environnement d'exécution est
// incomplet (docker introuvable), quand un script tracé meurt par signal, ou
// quand les preuves d'exécution attendues ne sont pas toutes observées.
//
// Aucun daemon Docker n'est contacté : les scénarios s'arrêtent avant tout
// appel, et les scripts tracés sont des doublures dans un arbre temporaire.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { runShellCoverage } from "../../scripts/shell-coverage-runner.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const RUNNER = join(REPO_ROOT, "scripts/shell-coverage-runner.mjs");
const IMAGE = "boby/sandbox-saas-test@sha256:358e41a5ef57831989470232d946a33041f0972168bab140a17fb4c453ce0341";

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "boby-shellcov-guard-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeScript(path, source) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, source, { mode: 0o700 });
  chmodSync(path, 0o700);
}

test("runShellCoverage refuse de mesurer sans binaire docker atteignable", (t) => {
  const root = scratch(t);
  // `sourceEnv` sans PATH : le harnais doit chercher docker dans un PATH vide
  // et renoncer, au lieu de retomber sur le PATH du processus courant.
  assert.throws(
    () => runShellCoverage({ out: join(root, "shell-coverage.json") }, {
      root,
      sourceEnv: {},
      image: IMAGE,
    }),
    /^Error: docker absent du PATH de couverture$/,
  );
});

test("runShellCoverage propage la mort par signal d'un script tracé", (t) => {
  const root = scratch(t);
  // Doublure du premier script de build : elle se tue elle-même, donc
  // `spawnSync` rend status=null et seul le signal identifie l'échec.
  writeScript(join(root, "deploy/sandbox/build-agent-claude.sh"), [
    "#!/usr/bin/env bash",
    "kill -9 $$",
    "",
  ].join("\n"));
  assert.throws(
    () => runShellCoverage({ out: join(root, "shell-coverage.json") }, {
      root,
      // Endpoint de build/test vide : rien à propager aux scénarios.
      sourceEnv: { PATH: "/usr/bin:/bin", BOBY_BUILD_DOCKER_HOST: "" },
      image: IMAGE,
      dockerBin: "/bin/true",
    }),
    (error) => {
      assert.match(error.message, /a échoué \(exit=SIGKILL\)/);
      assert.match(error.message, /build-agent-claude\.sh/);
      return true;
    },
  );
});

const ZERO_SHA = "0".repeat(64);

// Doublures des deux scripts de build : elles reproduisent les codes de sortie
// attendus par chaque scénario (contexte Docker runtime refusé, empreinte
// fausse, binaire absent, `ldd` non statique) et journalisent les appels Docker
// que le harnais exige comme preuve d'exécution.
function writeBuildDoubles(root, { codexSmoke }) {
  writeScript(join(root, "deploy/sandbox/build-agent-claude.sh"), [
    "#!/usr/bin/env bash",
    'if [ -n "${1:-}" ]; then',
    '  docker build -t "$1" . >/dev/null',
    '  docker run --rm --network=none "$1" --version >/dev/null',
    "else",
    "  docker version >/dev/null",
    "fi",
    'if [ -n "${BOBY_BUILD_DOCKER_HOST:-}" ]; then exit 1; fi',
    `if [ "\${BOBY_CLAUDE_SHA256:-}" = "${ZERO_SHA}" ]; then exit 1; fi`,
    "command -v claude >/dev/null || exit 1",
    "exit 0",
    "",
  ].join("\n"));
  writeScript(join(root, "deploy/sandbox/build-agent-codex.sh"), [
    "#!/usr/bin/env bash",
    'if [ -n "${1:-}" ]; then',
    '  docker build -t "$1" . >/dev/null',
    ...(codexSmoke ? ['  docker run --rm --network=none "$1" --version >/dev/null'] : []),
    "fi",
    'if [ -n "${BOBY_BUILD_DOCKER_HOST:-}" ]; then exit 1; fi',
    `if [ "\${BOBY_CODEX_SHA256:-}" = "${ZERO_SHA}" ]; then exit 1; fi`,
    "ldd /bin/true | grep -q 'statically linked' || exit 1",
    "exit 0",
    "",
  ].join("\n"));
}

test("runShellCoverage refuse une campagne sans les smokes et builds attendus", (t) => {
  const root = scratch(t);
  // Le smoke Codex manque volontairement : trois preuves sur quatre.
  writeBuildDoubles(root, { codexSmoke: false });
  assert.throws(
    () => runShellCoverage({ out: join(root, "shell-coverage.json") }, {
      root,
      sourceEnv: { PATH: "/usr/bin:/bin" },
      image: IMAGE,
      dockerBin: "/bin/true",
    }),
    /^Error: les smokes\/builds shell attendus n'ont pas tous été observés$/,
  );
});

test("runShellCoverage refuse une frontière Docker non-runtime non prouvée", (t) => {
  const root = scratch(t);
  writeBuildDoubles(root, { codexSmoke: true });
  // Les cinq outils non-runtime doivent refuser le daemon runtime : la
  // doublure sort en 1 comme les scripts réels.
  for (const rel of [
    "deploy/egress/derisk_real_cage_test.sh",
    "deploy/egress/proto_egress_test.sh",
    "deploy/sandbox/build-workspace-executor.sh",
    "deploy/sandbox/e2e-gateway-sandbox-codex.sh",
    "deploy/sandbox/e2e-gateway-sandbox.sh",
  ]) {
    writeScript(join(root, rel), [
      "#!/usr/bin/env bash",
      'HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
      'DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1',
      "export DOCKER_HOST",
      "exit 2",
      "",
    ].join("\n"));
  }
  // Frontière : elle refuse bien le daemon runtime, mais publie un endpoint
  // qui n'est PAS celui qu'on lui a donné. Le harnais doit le détecter au lieu
  // de considérer la frontière comme prouvée.
  writeScript(join(root, "deploy/docker-nonruntime-boundary.sh"), [
    "#!/usr/bin/env bash",
    'host="${BOBY_BUILD_DOCKER_HOST:-${DOCKER_HOST:-}}"',
    'if [[ "$host" == unix://*/boby-docker/* ]]; then',
    '  echo "ERREUR: le daemon runtime Boby dédié est interdit à cet outil Docker." >&2',
    "  exit 1",
    "fi",
    "printf 'endpoint-inattendu\\n'",
    "",
  ].join("\n"));
  assert.throws(
    () => runShellCoverage({ out: join(root, "shell-coverage.json") }, {
      root,
      sourceEnv: { PATH: "/usr/bin:/bin" },
      image: IMAGE,
      dockerBin: "/bin/true",
    }),
    /^Error: frontière Docker non-runtime non prouvée$/,
  );
});

test("le point d'entrée CLI refuse des arguments invalides sans rien mesurer", () => {
  const result = spawnSync(process.execPath, [RUNNER], {
    cwd: REPO_ROOT,
    env: { PATH: "/usr/bin:/bin", HOME: tmpdir(), NO_COLOR: "1" },
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^SHELL_COVERAGE_FAIL usage: shell-coverage-runner --out <json>$/m);
  assert.equal(result.stdout, "");
});
