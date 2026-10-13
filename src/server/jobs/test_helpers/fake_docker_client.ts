// Client Docker factice partagé des suites de la cage (hors dénominateur de
// couverture : chemin `test_helpers/`).
//
// FRONTIÈRE : ce binaire ne parle à AUCUN daemon. Il répond aux commandes
// d'identité et d'inventaire attendues par `sandbox_lifecycle`, et simule la
// cage. `DOCKER_HOST` peut donc désigner un socket dédié inexistant : aucune
// socket partagée n'est jamais ouverte ni mutée.

import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const FAKE_ENGINE_ID = "boby-fake-engine-0001";
export const FAKE_CAGE_MARKER = "boby-cage-stdout-marker";

/**
 * Modes pilotés par un fichier (l'env du client Docker est une liste blanche
 * stricte : on ne peut pas passer de variable au binaire) :
 *   - "ok"        : cage qui répond puis sort en 0 (relaie son stdin).
 *   - "big"       : cage qui dépasse le cap mémoire de capture.
 *   - "hang"      : cage qui ignore SIGTERM (seul SIGKILL la termine).
 *   - "cooperative": `docker kill` arrête la cage et le client sort causalement.
 *   - "rootful"   : daemon qui ne prouve pas le mode rootless.
 *   - "vanish"    : client rendu inexécutable juste avant le lancement de cage.
 *   - "cleanfail" : deux premières listes d'inventaire non prouvables.
 */
export function fakeDockerScript(cfgPath: string): string {
  return [
    "#!/bin/bash",
    "set -u",
    `mode="$(cat ${cfgPath} 2>/dev/null || true)"`,
    'cmd="${1:-}"',
    'cid=""',
    'prev=""',
    'for a in "$@"; do',
    '  if [ "$prev" = "--cidfile" ]; then cid="$a"; fi',
    '  prev="$a"',
    "done",
    'case "$cmd" in',
    "  version) echo 27.5.1; exit 0 ;;",
    "  info)",
    '    if [ "${3:-}" = "{{json .ID}}" ]; then echo \'"' + FAKE_ENGINE_ID + '"\'; exit 0; fi',
    '    if [ "${3:-}" = "{{json .SecurityOptions}}" ]; then',
    '      if [ "$mode" = rootful ]; then echo \'["name=seccomp,profile=builtin"]\';',
    '      else echo \'["name=rootless","name=seccomp,profile=builtin"]\'; fi',
    "      exit 0",
    "    fi",
    "    exit 0 ;;",
    // Inventaire : aucune ressource résiduelle ni survivante, sauf en mode
    // « cleanfail » où les deux premières listes exhibent une ressource dont
    // l'identité ne pourra pas être prouvée.
    "  ps)",
    '    if [ "$mode" = cleanfail ]; then',
    `      n=$(cat ${cfgPath}.n 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${cfgPath}.n`,
    '      if [ "$n" -le 2 ]; then echo aabbccdd1122; fi',
    "    fi",
    "    exit 0 ;;",
    "  network)",
    '    if [ "${2:-}" = create ]; then echo aa11bb22cc33dd44; fi',
    "    exit 0 ;;",
    "  image) exit 0 ;;",
    // Readiness process du sidecar gateway.
    "  inspect) echo true; exit 0 ;;",
    // Readiness TCP du sidecar gateway.
    "  exec)",
    '    if [ "$mode" = vanish ]; then chmod 0000 "$0"; fi',
    "    exit 0 ;;",
    "  logs) echo sidecar-logs; exit 0 ;;",
    "  kill)",
    '    if [ "$mode" = cooperative ]; then : > "' + cfgPath + '.stopped"; fi',
    "    exit 0 ;;",
    "  rm) exit 0 ;;",
    "  run)",
    // Sans cidfile : ce n'est pas la cage mais le sidecar gateway (-d).
    '    if [ -z "$cid" ]; then echo 99aa88bb77cc66dd; exit 0; fi',
    '    echo -n 99aa88bb77cc66dd0011223344556677 > "$cid"',
    '    case "$mode" in',
    "      big)",
    '        head -c 200000 /dev/zero | tr "\\0" "o"; echo "' + FAKE_CAGE_MARKER + '"',
    '        (head -c 200000 /dev/zero | tr "\\0" "e"; echo "' + FAKE_CAGE_MARKER + '") >&2',
    "        exit 0 ;;",
    "      hang)",
    // Ignore SIGTERM sans process fils : seul SIGKILL peut arrêter cette cage.
    '        trap "" TERM; s=$SECONDS',
    '        while [ $((SECONDS-s)) -lt 20 ]; do :; done',
    "        exit 0 ;;",
    "      cooperative)",
    '        while [ ! -f "' + cfgPath + '.stopped" ]; do sleep 0.5; done',
    "        exit 143 ;;",
    "      *)",
    '        echo "' + FAKE_CAGE_MARKER + '"; cat; echo cage-stderr >&2; exit 0 ;;',
    "    esac ;;",
    "esac",
    "exit 0",
    "",
  ].join("\n");
}

export interface FakeDockerBoundary {
  /** Racine privée 0700 du test (realpath). */
  root: string;
  /** Chemin du client factice. */
  dockerBin: string;
  /** Endpoint dédié INEXISTANT (aucun socket partagé). */
  dockerHost: string;
  socket: string;
  dataRoot: string;
  epochFile: string;
  cfg: string;
  setMode(mode: string): void;
}

/** Écrit le client factice + l'epoch daemon que la frontière lifecycle exige. */
export function createFakeDockerBoundary(prefix: string): FakeDockerBoundary {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  chmodSync(root, 0o700);
  const socket = join(root, "boby-docker", "docker.sock");
  const dockerHost = `unix://${socket}`;
  const dataRoot = join(root, "data-root");
  const epochFile = join(root, "epoch.json");
  const cfg = join(root, "cfg");
  const dockerBin = join(root, "docker-fake");
  writeFileSync(cfg, "ok");
  writeFileSync(dockerBin, fakeDockerScript(cfg), { mode: 0o755 });
  chmodSync(dockerBin, 0o755);
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: randomBytes(16).toString("hex"),
    engine_id: FAKE_ENGINE_ID,
    docker_root_dir: dataRoot,
    endpoint_sha256: createHash("sha256").update(dockerHost).digest("hex"),
  })}\n`, { mode: 0o600 });
  chmodSync(epochFile, 0o600);
  mkdirSync(join(root, "boby-docker"), { recursive: true, mode: 0o700 });
  return {
    root,
    dockerBin,
    dockerHost,
    socket,
    dataRoot,
    epochFile,
    cfg,
    setMode: (mode: string) => writeFileSync(cfg, mode),
  };
}
