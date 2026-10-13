// Scénarios « daemon dédié » et « moteur superviseur » de
// `scripts/shell-coverage-runner.mjs`, joués sur une racine de dépôt FACTICE.
//
// Rien ne touche le daemon Boby réel : `runShellCoverage` reçoit un `root`
// jetable, ses doublures de `ensure-boby-docker.sh` / `reset-boby-docker.sh`
// tournent dans le bac à sable bwrap du runner (systemd, cgroups, epoch et
// /run/lock y sont des liaisons vers des dossiers temporaires), et le binaire
// Docker injecté n'existe pas. Aucune socket réelle n'est ouverte.
import { strict as assert } from "node:assert";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";

import {
  runShellCoverage,
} from "../../scripts/shell-coverage-runner.mjs";
import { linuxOnly } from "../../src/server/test_helpers/linux_only.ts";
const LINUX_BWRAP = linuxOnly("bwrap(1) bubblewrap — cage du moteur superviseur de couverture");

const OLD_INVOCATION = "1f2e3d4c5b6a798801234567890abcde";
const NEW_INVOCATION = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";

const scratch: string[] = [];
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

function script(root: string, relative: string, lines: string[]): void {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`, { mode: 0o700 });
  chmodSync(path, 0o700);
}

/** Doublure de build : exit 0 avec image en argument, exit 1 sinon. */
const BUILD_SCRIPT = [
  "#!/bin/bash",
  "set -euo pipefail",
  '[ -n "${1:-}" ] || exit 1',
  'docker build -t "$1" .',
  'docker run --rm --network=none "$1" true',
];

/** Doublure de frontière : refuse le daemon runtime, sinon écho de l'endpoint. */
const BOUNDARY_SCRIPT = [
  "#!/bin/bash",
  "set -euo pipefail",
  'host="${BOBY_BUILD_DOCKER_HOST:-${DOCKER_HOST:-}}"',
  'case "$host" in',
  '  */boby-docker/*)',
  '    echo "frontiere: le daemon runtime Boby dédié est interdit" >&2',
  "    exit 1",
  "    ;;",
  "esac",
  'printf \'%s\\n\' "$host"',
];

const ENSURE_SCRIPT = [
  "#!/bin/bash",
  "set -euo pipefail",
  'state="${BOBY_MOCK_STATE:?}"',
  'if [ "$(id -u)" != 1000 ] || [ "${XDG_RUNTIME_DIR:-}" != "/run/user/1000" ]; then',
  '  echo "ensure-boby-docker: contexte ubuntu/rootless invalide" >&2',
  "  exit 1",
  "fi",
  'next="$(cat "$state/boby-docker.service.next-invocation")"',
  'if ! [[ "$next" =~ ^[a-f0-9]{32}$ ]]; then',
  '  echo "ensure-boby-docker: daemon/epoch dédié indisponible" >&2',
  "  exit 1",
  "fi",
  'if ! grep -q "$next" "$state/next-epoch"; then',
  '  echo "ensure-boby-docker: epoch publié différent de systemd" >&2',
  "  exit 1",
  "fi",
];

/**
 * Doublure de reset : rejoue la séquence causale complète attendue par le
 * runner (root, verrou, arrêt, cgroup vidé, nouvel epoch prouvé).
 * `startBoby` et `causalOnStdout` permettent de casser une seule des deux
 * dernières preuves sans invalider les douze messages précédents.
 */
function resetScript(options: { startBoby: boolean; causalOnStdout: boolean }): string[] {
  return [
    "#!/bin/bash",
    "set -euo pipefail",
    'state="${BOBY_MOCK_STATE:?}"',
    'fail() { echo "reset-boby-docker: $1" >&2; exit 1; }',
    '[ "$(id -u)" -eq 0 ] || fail "root requis"',
    "exec 9>>/run/lock/boby-docker-reset.lock",
    'flock -n 9 || fail "reset déjà actif"',
    'old="$(systemctl --user show boby-docker.service -p InvocationID --value)"',
    '[[ "$old" =~ ^[a-f0-9]{32}$ ]] || fail "identité ancien daemon absente"',
    "systemctl --user stop boby-docker.service",
    'active="$(systemctl --user show boby-docker.service -p ActiveState --value)"',
    '[ "$active" = inactive ] || fail "daemon encore actif après stop"',
    'cgroup="$(systemctl --user show boby-docker.slice -p ControlGroup --value)"',
    'events="$(cat "/sys/fs/cgroup${cgroup}/cgroup.events")"',
    'case "$events" in *"populated 1"*) fail "ancien cgroup encore peuplé" ;; esac',
    'procs="$(cat "/sys/fs/cgroup${cgroup}/cgroup.procs")"',
    'if [ -n "$procs" ] && [ -d "/proc/$procs" ]; then',
    '  fail "ancien pid encore vivant ($procs)"',
    "fi",
    "systemctl --user kill --kill-whom=all --signal=SIGKILL boby-docker.slice",
    "systemctl --user start boby-docker.service",
    'new="$(systemctl --user show boby-docker.service -p InvocationID --value)"',
    '[ "$new" != "$old" ] || fail "nouvel epoch non prouvé"',
    "ready=/run/user/1000/boby-docker/epoch.ready",
    '{ [ -f "$ready" ] && [ ! -L "$ready" ]; } || fail "epoch.ready absent ou lien"',
    'grep -q "$new" "$ready" || fail "epoch publié différent de systemd"',
    ...(options.startBoby ? ["systemctl start boby.service"] : []),
    options.causalOnStdout
      ? 'printf \'reset-boby-docker: reset causal %s -> %s\\n\' "$old" "$new"'
      : 'printf \'reset-boby-docker: reset causal %s -> %s\\n\' "$old" "$new" >&2',
  ];
}

/** Racine de dépôt factice portant les onze scripts attendus par le runner. */
function fakeRoot(options: { startBoby: boolean; causalOnStdout: boolean }): string {
  const root = mkdtempSync(join(tmpdir(), "boby-shell-fakeroot-"));
  scratch.push(root);
  script(root, "deploy/sandbox/build-agent-claude.sh", BUILD_SCRIPT);
  script(root, "deploy/sandbox/build-agent-codex.sh", BUILD_SCRIPT);
  script(root, "deploy/sandbox/workspace-supervisor.sh", ["#!/bin/bash", "exit 0"]);
  script(root, "deploy/docker-nonruntime-boundary.sh", BOUNDARY_SCRIPT);
  for (const relative of [
    "deploy/egress/derisk_real_cage_test.sh",
    "deploy/egress/proto_egress_test.sh",
    "deploy/sandbox/build-workspace-executor.sh",
    "deploy/sandbox/e2e-gateway-sandbox-codex.sh",
    "deploy/sandbox/e2e-gateway-sandbox.sh",
  ]) {
    // Contrat réel de ces outils : refus de la frontière → 1 ; frontière
    // franchie → export du daemon autorisé puis arrêt sur leur propre
    // pré-condition (clé absente ou client Docker hors PATH) → 2.
    script(root, relative, [
    "#!/bin/bash",
    'HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"',
    'DOCKER_HOST="$(/bin/bash "$HERE/../docker-nonruntime-boundary.sh")" || exit 1',
    "export DOCKER_HOST",
    "exit 2",
  ]);
  }
  script(root, "deploy/sandbox/ensure-boby-docker.sh", ENSURE_SCRIPT);
  script(root, "deploy/sandbox/reset-boby-docker.sh", resetScript(options));
  return root;
}

function out(): string {
  const directory = mkdtempSync(join(tmpdir(), "boby-shell-out-"));
  scratch.push(directory);
  return join(directory, "shell.json");
}

/**
 * Doublure du binaire Docker : elle ne parle à aucun daemon et ne crée aucun
 * conteneur. Elle rend l'identité d'image, la version Bash annoncée, et joue
 * le rôle du superviseur en écrivant le manifeste monté.
 */
function mockDocker(bashVersion: string, manifestBody: string | null): string {
  const directory = mkdtempSync(join(tmpdir(), "boby-shell-dockerbin-"));
  scratch.push(directory);
  const path = join(directory, "docker");
  writeFileSync(path, `${[
    "#!/bin/bash",
    "set -uo pipefail",
    'if [ "${1:-}" = image ]; then',
    "  printf 'sha256:%s\\n' " + `'${"a1b2c3d4".repeat(8)}'`,
    "  exit 0",
    "fi",
    ...(manifestBody === null ? [] : [
      'for arg in "$@"; do',
      '  case "$arg" in',
      "    *workspace-manifest.json*)",
      '      src="${arg#type=bind,src=}"',
      '      src="${src%%,dst=*}"',
      `      printf '%s\\n' '${manifestBody}' > "$src"`,
      "      ;;",
      "  esac",
      "done",
    ]),
    'for arg in "$@"; do',
    '  if [ "$arg" = --version ]; then',
    `    printf '%s\\n' '${bashVersion}'`,
    "    exit 0",
    "  fi",
    "done",
    "exit 0",
  ].join("\n")}\n`, { mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

/** `sourceEnv` sans HOME et sans endpoint Docker : les replis sont exercés. */
function bareSourceEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env, BOBY_BUILD_DOCKER_HOST: "" };
  delete env.HOME;
  delete env.DOCKER_HOST;
  return env;
}

/** `sourceEnv` complet : l'endpoint de build non-runtime est propagé. */
function pinnedSourceEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: tmpdir(),
    BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-build-test/coverage/docker.sock",
  };
}

test("moteur superviseur : une version Bash illisible arrête la mesure", LINUX_BWRAP, () => {
  const root = fakeRoot({ startBoby: true, causalOnStdout: true });
  // Avec et sans endpoint Docker hérité : l'inspection d'image comme la sonde
  // Bash doivent propager l'endpoint quand il existe, et s'en passer sinon.
  for (const sourceEnv of [bareSourceEnv(), pinnedSourceEnv()]) {
    assert.throws(
      () => runShellCoverage({ out: out() }, {
        root,
        image: "boby/mock-coverage:test",
        dockerBin: mockDocker("bash sans en-tête GNU", null),
        sourceEnv,
      }),
      /version Bash image illisible/,
    );
  }
});

test("moteur superviseur : un manifeste de succès hors contrat est refusé", LINUX_BWRAP, () => {
  const root = fakeRoot({ startBoby: true, causalOnStdout: true });
  for (const sourceEnv of [bareSourceEnv(), pinnedSourceEnv()]) {
    assert.throws(
      () => runShellCoverage({ out: out() }, {
        root,
        image: "boby/mock-coverage:test",
        // Manifeste syntaxiquement valide mais de version 1 : le contrat v2
        // (agent_exit, patch_bytes) n'est pas prouvé.
        dockerBin: mockDocker("GNU bash, version 5.2.21(1)-release", '{"version":1,"agent_exit":0,"patch_bytes":9}'),
        sourceEnv,
      }),
      /manifeste superviseur de succès invalide/,
    );
  }
});

test("scénarios daemon dédié : le redémarrage de boby.service est une preuve obligatoire", LINUX_BWRAP, () => {
  // Les douze refus attendus sont produits, l'epoch causal est publié, mais le
  // service applicatif n'est jamais relancé : le runner doit refuser le lot.
  const root = fakeRoot({ startBoby: false, causalOnStdout: true });
  assert.throws(
    () => runShellCoverage({ out: out() }, {
      root,
      dockerBin: "/nonexistent/boby-docker-absent",
      sourceEnv: { ...process.env, BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-build-test/docker.sock" },
    }),
    (error: Error) => {
      assert.match(error.message, /scénarios daemon dédié incomplets/);
      // `missing` est vide : la séquence causale est complète, seul le
      // redémarrage manque. Le message ne doit donc lister aucun refus.
      assert.match(error.message, /incomplets: $/);
      return true;
    },
  );
});

test("scénarios daemon dédié : la preuve causale doit être sur la sortie standard", LINUX_BWRAP, () => {
  // Tout est prouvé, mais le succès n'annonce le reset causal que sur stderr :
  // le runner ne peut pas distinguer un succès d'un diagnostic.
  const root = fakeRoot({ startBoby: true, causalOnStdout: false });
  assert.throws(
    () => runShellCoverage({ out: out() }, {
      root,
      dockerBin: "/nonexistent/boby-docker-absent",
      sourceEnv: { ...process.env, BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-build-test/docker.sock" },
    }),
    (error: Error) => {
      assert.match(error.message, /scénarios daemon dédié incomplets/);
      assert.match(error.message, /incomplets: $/);
      return true;
    },
  );
});

test("moteur superviseur : un binaire Docker introuvable est signalé sans sortie", LINUX_BWRAP, () => {
  // La séquence daemon passe entièrement ; l'échec vient du spawn Docker.
  // `spawnSync` ne rend alors ni stdout ni stderr : le diagnostic doit rester
  // lisible malgré l'absence totale de sortie.
  const root = fakeRoot({ startBoby: true, causalOnStdout: true });
  assert.throws(
    () => runShellCoverage({ out: out() }, {
      root,
      dockerBin: "/nonexistent/boby-docker-absent",
      sourceEnv: { ...process.env, BOBY_BUILD_DOCKER_HOST: "unix:///run/user/1000/boby-build-test/docker.sock" },
    }),
    (error: Error) => {
      assert.match(error.message, /\/nonexistent\/boby-docker-absent image inspect .* a échoué \(exit=null\)/);
      // Aucune sortie n'est disponible : le suffixe de diagnostic est vide.
      assert.match(error.message, /a échoué \(exit=null\): $/);
      return true;
    },
  );
});
