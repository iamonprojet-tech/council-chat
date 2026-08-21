// PR5 — Workspace Sandbox Executor : exécute commandes + apply patch
// dans un container Docker rootless dédié.
//
// Contrat de sécurité (audit Bibi PR5) :
//   - mount UNIQUEMENT le repo_path canonique en /workspace:rw
//   - cwd = /workspace
//   - --network=none (V1)
//   - --cap-drop=ALL + --security-opt=no-new-privileges
//   - --read-only (rootfs immuable) + --tmpfs /tmp
//   - --pids-limit + --memory + --cpus
//   - env minimal (PATH, HOME=/tmp, LANG)
//   - JAMAIS de monter /home, /var/lib/boby, /run/secrets, ~/.claude, etc.
//   - JAMAIS de sudo, JAMAIS de docker rootful
//   - timeout dur (kill container)
//   - stdout/stderr cap (truncate)
//
// Aucune commande arbitraire : seules les clés de l'allowlist
// (commands.ts) sont admises. L'argv réelle est résolue ici via
// WORKSPACE_COMMAND_ARGV — impossible d'injecter des flags.

import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { getSetting } from "../db.ts";
import { WORKSPACE_IMAGE_NAME, getSandboxStatus } from "./guards.ts";
import { makeWriteConfig, setupEgressNet, type EgressHandle, type EgressTarget } from "./egress_net.ts";

const execFileP = promisify(execFile);

// Brique 2 — egress de la cage vers la cible d'audit. Dir des configs proxy : DOIT être visible
// du daemon docker rootless. Sous boby.service (PrivateTmp=yes) /tmp est privatisé → on écrit
// dans data/egress-tmp (ReadWritePath du service ET vrai fs). Override via env si besoin.
const EGRESS_CONFIG_DIR =
  process.env.BOBY_EGRESS_CONFIG_DIR ?? join(process.cwd(), "data", "egress-tmp");

/** Gate Brique 2 (défaut OFF) : l'egress cage→cible n'est actif que si ce setting est vrai. */
function isCageEgressEnabled(): boolean {
  try {
    const s = getSetting("sandbox.cage_egress.enabled");
    return s === "1" || (s ?? "").toLowerCase() === "true";
  } catch {
    return false;
  }
}

/** Argv réelle exécutée dans le container, indexée par commandKey. */
export const WORKSPACE_COMMAND_ARGV: Record<string, readonly string[]> = {
  "git.status": ["git", "status", "--short"],
  "git.diff":   ["git", "diff", "--no-color", "--no-ext-diff"],
  "git.log":    ["git", "log", "--oneline", "-20"],
  "npm.test":   ["npm", "test", "--silent"],
  "npm.build":  ["npm", "run", "build", "--silent"],
  "npm.lint":   ["npm", "run", "lint", "--silent"],
  "make.test":  ["make", "test"],
  "python.pytest": ["python3", "-m", "pytest", "-q"],
};

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_PATCH_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const APPLY_TIMEOUT_MS = 60_000;

// Limites ressources container (audit Bibi : éviter qu'une commande
// rogue mange tout le VPS).
const MEMORY_LIMIT = "512m";
const CPUS_LIMIT = "1.0";
const PIDS_LIMIT = "256";

export interface SandboxRunResult {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  durationMs: number;
}

export class SandboxNotReadyError extends Error {
  readonly detail: Record<string, unknown>;
  constructor(reason: string, detail: Record<string, unknown> = {}) {
    super(`workspace sandbox not ready: ${reason}`);
    this.name = "SandboxNotReadyError";
    this.detail = detail;
  }
}

function isExplicitTestWorkspaceSandboxWired(env?: NodeJS.ProcessEnv): boolean {
  if (env === undefined) env = process.env;
  const host = env.DOCKER_HOST?.trim() ?? "";
  return env.NODE_ENV === "test" &&
    env.BOBY_TEST_WORKSPACE_SANDBOX === "1" &&
    env.BOBY_BUILD_DOCKER_HOST === host &&
    /^unix:\/\/\/run\/user\/\d+\//.test(host) &&
    !/^unix:\/\/\/run\/user\/\d+\/docker\.sock$/.test(host) &&
    !host.includes("/boby-docker/");
}

/**
 * True si TOUS les pré-requis sandbox sont remplis (Docker rootless +
 * image + wired). Ne lit pas l'opt-in env — c'est l'affaire de
 * assertWriteAllowed.
 */
export function isWorkspaceSandboxReady(): boolean {
  const s = getSandboxStatus();
  const wired = s.realWorkspaceSandboxWired || isExplicitTestWorkspaceSandboxWired();
  return s.dockerAvailable && s.dockerRootless && s.workspaceImageAvailable && wired;
}

/** Construit les arguments `docker run` communs à toutes les invocations. */
// egressNetwork (Brique 2) : si fourni, la cage tourne sur CE réseau docker (--internal +
// sidecar proxy, cf egress_net.ts) au lieu de --network=none. DÉFAUT undefined → "none"
// strictement inchangé (zéro régression sur tous les appelants actuels). Gated en amont.
function buildBaseRunArgs(repoPathCanonical: string, extraEnv: string[] = [], egressNetwork?: string): string[] {
  return [
    "run", "--rm",
    `--network=${egressNetwork ?? "none"}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--read-only",
    // Le garde isWorkspaceSandboxReady exige Docker rootless : uid 0 dans
    // la cage est mappé sur l'utilisateur du daemon, jamais sur root host.
    // Cet override conserve l'écriture du bind mount ; l'image reste
    // non-root par défaut pour tout lancement hors du runner.
    "--user=0:0",
    "--tmpfs=/tmp:rw,nosuid,nodev,size=64m",
    "--tmpfs=/run:rw,nosuid,nodev,size=8m",
    `--pids-limit=${PIDS_LIMIT}`,
    `--memory=${MEMORY_LIMIT}`,
    `--cpus=${CPUS_LIMIT}`,
    "--workdir=/workspace",
    // Mount UNIQUEMENT le repo canonique. Aucun autre bind.
    `--mount=type=bind,source=${repoPathCanonical},target=/workspace`,
    // Env minimal.
    "--env", "HOME=/tmp",
    "--env", "LANG=C.UTF-8",
    "--env", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    ...extraEnv.flatMap((e) => ["--env", e]),
  ];
}

/**
 * Exécute une commande allowlistée dans le container. L'appelant DOIT
 * avoir passé assertWriteAllowed avant (writeEnabled=true et repo
 * canonique). Si la sandbox n'est plus prête (race), throw.
 */
export interface RunInSandboxInput {
  repoPathCanonical: string;
  commandKey: string;
  timeoutMs?: number;
  /** Annulation propagée : tue le container (SIGTERM→SIGKILL) sur abort. */
  signal?: AbortSignal;
  /**
   * Brique 2 (gated `sandbox.cage_egress.enabled`) : si fourni ET le gate est ON, la cage tourne
   * sur un réseau egress ne joignant QUE cette cible (sidecar proxy, cf egress_net.ts) au lieu de
   * --network=none. Sinon ignoré → comportement actuel (réseau coupé) inchangé.
   */
  egress?: EgressTarget;
  /** Token pour nommer les ressources egress (défaut : UUID). Idéalement l'id de mission/run. */
  runId?: string;
}

export async function runWorkspaceCommandInSandbox(
  input: RunInSandboxInput,
): Promise<SandboxRunResult> {
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }
  const argv = WORKSPACE_COMMAND_ARGV[input.commandKey];
  if (!argv) {
    throw new Error(`commandKey hors WORKSPACE_COMMAND_ARGV: ${input.commandKey}`);
  }

  // Egress vers la cible : seulement si fourni ET gate ON (défaut OFF → réseau coupé inchangé).
  const egress = input.egress && isCageEgressEnabled() ? input.egress : undefined;
  let handle: EgressHandle | undefined;
  try {
    let network: string | undefined;
    let extraEnv: string[] = [];
    let labelArgs: string[] = [];
    if (egress) {
      // runId TOUJOURS rendu unique par invocation (+UUID) : 2 runs avec un id de mission
      // partagé ne doivent PAS collisionner (sinon le teardown de l'un GC l'autre — codex P2).
      handle = setupEgressNet(egress, `${input.runId ?? "run"}-${randomUUID()}`, {
        writeConfig: makeWriteConfig(EGRESS_CONFIG_DIR), // PrivateTmp-safe (visible du daemon)
      });
      network = handle.internalNetwork;
      extraEnv = handle.proxyEnv;
      // Tag la cage du label egress → teardown la GC même si runDocker rate son cleanup
      // cidfile (race timeout/abort), sinon cage orpheline + réseau non-rm-able (codex P3).
      labelArgs = ["--label", handle.label];
    }
    const baseArgs = buildBaseRunArgs(input.repoPathCanonical, extraEnv, network);
    const fullArgs = [...baseArgs, ...labelArgs, WORKSPACE_IMAGE_NAME, ...argv];
    return await runDocker(fullArgs, input.timeoutMs ?? DEFAULT_TIMEOUT_MS, undefined, input.signal);
  } finally {
    handle?.teardown(); // détruit réseaux+sidecar+config même sur erreur/timeout
  }
}

/**
 * Capture le patch complet du clone moteur, nouveaux fichiers inclus.
 * `git add` peut déclencher des filtres définis par un dépôt hostile : ces
 * opérations restent donc dans la cage sans réseau ni secrets, jamais l'hôte.
 */
export async function collectWorkspaceDiffInSandbox(
  repoPathCanonical: string,
): Promise<string> {
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }
  const addArgs = [
    ...buildBaseRunArgs(repoPathCanonical),
    WORKSPACE_IMAGE_NAME,
    "git", "-c", "core.hooksPath=/dev/null", "add", "-A",
  ];
  const add = await runDocker(addArgs, DEFAULT_TIMEOUT_MS);
  if (!add.ok) {
    throw new Error(`collect diff: git add refusé (${add.stderr || add.stdout})`);
  }
  const diffArgs = [
    ...buildBaseRunArgs(repoPathCanonical),
    WORKSPACE_IMAGE_NAME,
    "git", "-c", "core.hooksPath=/dev/null",
    "diff", "--cached", "--binary", "--no-color", "--no-ext-diff", "--no-textconv", "HEAD", "--",
  ];
  const diff = await runDocker(diffArgs, DEFAULT_TIMEOUT_MS, undefined, undefined, MAX_PATCH_BYTES);
  if (!diff.ok) {
    throw new Error(`collect diff: git diff refusé (${diff.stderr || diff.stdout})`);
  }
  if (diff.stdoutTruncated) {
    throw new Error(`collect diff: patch supérieur à ${MAX_PATCH_BYTES} octets`);
  }
  return diff.stdout;
}

/**
 * Applique un patch dans le container : git apply --check puis apply +
 * add -A + commit. Le patch est passé via un fichier mount-only-rw qui
 * vit dans un tmp host, monté en /tmp/patch.diff RO du container.
 *
 * AUCUN git op sur le host.
 */
export interface ApplyInSandboxInput {
  repoPathCanonical: string;
  patchText: string;
  /** Auteur du commit (format "Name <email>"). */
  author: string;
  /** Message du commit. */
  message: string;
  timeoutMs?: number;
}

export interface ApplyInSandboxResult {
  ok: boolean;
  commitSha: string | null;
  /** Pour debug : stdout/stderr des étapes (check/apply/add/commit/rollback). */
  steps: Array<{ name: string; result: SandboxRunResult }>;
  /** Audit Bibi PR5 fix 2 : true si un rollback a été déclenché (apply partiel). */
  rollbackAttempted: boolean;
  /** True si le rollback (git reset --hard + git clean -fd) a réussi. */
  rollbackOk: boolean;
}

export async function applyPatchInSandbox(
  input: ApplyInSandboxInput,
): Promise<ApplyInSandboxResult> {
  if (!isWorkspaceSandboxReady()) {
    throw new SandboxNotReadyError("isWorkspaceSandboxReady=false", { ...getSandboxStatus() });
  }

  // Le patch est passé via STDIN du container (`git apply -`) au lieu
  // d'un bind mount. Raison : boby.service tourne avec PrivateTmp=true,
  // donc tout fichier sous /tmp/ du service vit dans un mount namespace
  // privé invisible du daemon docker rootless (qui voit le /tmp global).
  // → bind mount fail "bind source path does not exist".
  // Stdin contourne ça proprement, pas de fichier intermédiaire host.
  const steps: Array<{ name: string; result: SandboxRunResult }> = [];
  const timeoutMs = input.timeoutMs ?? APPLY_TIMEOUT_MS;

  /**
   * Rollback DANS le container : `git reset --hard HEAD && git clean -fd`.
   * Appelé si une étape post-apply échoue (add/commit) → évite un repo
   * dirty visible côté host. Best-effort : si le rollback échoue lui aussi,
   * on remonte rollbackOk=false (Bibi doit nettoyer manuellement, signalé).
   */
  async function rollback(reason: string): Promise<{ attempted: true; ok: boolean }> {
    const resetArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "reset", "--hard", "HEAD",
    ];
    const resetRes = await runDocker(resetArgs, Math.min(30_000, timeoutMs));
    steps.push({ name: `git.reset.hard (rollback: ${reason})`, result: resetRes });

    const cleanArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "clean", "-fd",
    ];
    const cleanRes = await runDocker(cleanArgs, Math.min(30_000, timeoutMs));
    steps.push({ name: `git.clean.fd (rollback: ${reason})`, result: cleanRes });

    return { attempted: true, ok: resetRes.ok && cleanRes.ok };
  }

  try {
    // 0. Refuse une cible déjà dirty. Le rollback destructif ci-dessous n'est
    // sûr que si HEAD représente exactement l'état initial.
    const statusArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "-c", "core.hooksPath=/dev/null",
      "status", "--porcelain=v1", "--untracked-files=all",
    ];
    const status = await runDocker(statusArgs, timeoutMs);
    steps.push({ name: "git.status.preflight", result: status });
    if (!status.ok || status.stdout.trim().length > 0) {
      return { ok: false, commitSha: null, steps, rollbackAttempted: false, rollbackOk: false };
    }

    // 1. git apply --check (dry-run, repo non modifié si fail)
    //    `docker run -i` + `git apply --check -` lit le patch depuis stdin.
    const checkArgs = [
      "run", "-i",
      ...buildBaseRunArgs(input.repoPathCanonical).slice(1), // drop "run" duplicate
      WORKSPACE_IMAGE_NAME,
      "git", "apply", "--check", "-",
    ];
    const check = await runDocker(checkArgs, timeoutMs, input.patchText);
    steps.push({ name: "git.apply.check", result: check });
    if (!check.ok) {
      // Aucun apply réel → pas de rollback nécessaire.
      return { ok: false, commitSha: null, steps, rollbackAttempted: false, rollbackOk: false };
    }

    // 2. git apply réel — à partir d'ici le repo PEUT être modifié si fail
    //    en aval → rollback si add/commit échoue.
    const applyArgs = [
      "run", "-i",
      ...buildBaseRunArgs(input.repoPathCanonical).slice(1),
      WORKSPACE_IMAGE_NAME,
      "git", "apply", "-",
    ];
    const applyRes = await runDocker(applyArgs, timeoutMs, input.patchText);
    steps.push({ name: "git.apply", result: applyRes });
    if (!applyRes.ok) {
      // Si apply échoue après --check OK (race / fs issue), on rollback
      // par sécurité au cas où le repo serait partiellement modifié.
      const rb = await rollback("apply-fail-after-check-ok");
      return { ok: false, commitSha: null, steps, rollbackAttempted: rb.attempted, rollbackOk: rb.ok };
    }

    // 3. git add -A
    const addArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "add", "-A",
    ];
    const addRes = await runDocker(addArgs, timeoutMs);
    steps.push({ name: "git.add", result: addRes });
    if (!addRes.ok) {
      // Le repo est dans un état "apply OK, add KO" → repo dirty. Rollback.
      const rb = await rollback("add-fail-after-apply-ok");
      return { ok: false, commitSha: null, steps, rollbackAttempted: rb.attempted, rollbackOk: rb.ok };
    }

    // 4. git commit (auteur + message contrôlés).
    const commitArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      "--env", `GIT_AUTHOR_NAME=${input.author.split("<")[0].trim() || "boby"}`,
      "--env", `GIT_AUTHOR_EMAIL=${extractEmail(input.author)}`,
      "--env", `GIT_COMMITTER_NAME=boby`,
      "--env", `GIT_COMMITTER_EMAIL=boby@local`,
      WORKSPACE_IMAGE_NAME,
      "git", "commit", "-q", "-m", input.message,
    ];
    const commitRes = await runDocker(commitArgs, timeoutMs);
    steps.push({ name: "git.commit", result: commitRes });
    if (!commitRes.ok) {
      // Repo "apply OK, add OK, commit KO" → fichiers stagés mais pas commités.
      // Rollback : git reset --hard HEAD revient à l'état pré-apply ET
      // unstage tout, puis git clean -fd retire les nouveaux fichiers.
      const rb = await rollback("commit-fail-after-add-ok");
      return { ok: false, commitSha: null, steps, rollbackAttempted: rb.attempted, rollbackOk: rb.ok };
    }

    // 5. git rev-parse HEAD pour récupérer le sha
    const revArgs = [
      ...buildBaseRunArgs(input.repoPathCanonical),
      WORKSPACE_IMAGE_NAME,
      "git", "rev-parse", "HEAD",
    ];
    const revRes = await runDocker(revArgs, timeoutMs);
    steps.push({ name: "git.rev_parse_head", result: revRes });
    if (!revRes.ok) {
      // Le commit existe (étape 4 OK) mais on ne peut pas lire HEAD →
      // anomalie. Pas de rollback : on ne veut pas perdre le commit valide.
      return { ok: false, commitSha: null, steps, rollbackAttempted: false, rollbackOk: false };
    }
    const commitSha = revRes.stdout.trim();
    return { ok: true, commitSha, steps, rollbackAttempted: false, rollbackOk: false };
  } catch (err) {
    // Failsafe : si une exception inattendue remonte (réseau docker,
    // OOM client, etc.), on retourne un résultat propre. Pas de
    // ressource à cleanup (plus de tmp file patch).
    throw err;
  }
}

function extractEmail(author: string): string {
  const m = /<([^>]+)>/.exec(author);
  if (m) return m[1];
  // Format "agent-id" sans email → on fabrique un email pseudo local.
  return `${author.replace(/[^a-zA-Z0-9._-]/g, "_")}@boby.local`;
}

/**
 * Spawn `docker run` avec args complets. CRITIQUE (audit Bibi PR5 fix 1) :
 *   - écrit un cidfile (mode 0600) que docker remplit au start du container
 *   - au timeout : lit le CID puis `docker kill --signal=SIGTERM <cid>`
 *     puis SIGKILL après 2s. Tuer juste le process client ne tuait pas
 *     le container côté daemon → leak ressources.
 *   - cleanup garanti (try/finally) du cidfile + dir tmp 0700.
 *
 * Capture stdout/stderr cap 256KB/stream, retourne SandboxRunResult.
 */
function runDocker(
  args: string[],
  timeoutMs: number,
  stdinData?: string,
  signal?: AbortSignal,
  maxOutputBytes = MAX_OUTPUT_BYTES,
): Promise<SandboxRunResult> {
  // 1. Allouer le cidfile DANS un tmp dir 0700, fichier qui n'existe pas
  //    encore (docker --cidfile refuse un fichier existant — c'est lui qui
  //    le crée). Le dir est 0700, le fichier sera créé par docker.
  const cidDir = mkdtempSync(join(tmpdir(), "boby-cid-"));
  const cidPath = join(cidDir, "cid");

  // 2. Inject --cidfile juste après "run" pour qu'il s'applique au container.
  //    Si args[0] n'est pas "run", on l'ajoute en tête défensivement.
  const withCid: string[] = (() => {
    if (args[0] === "run") {
      const out = [...args];
      out.splice(1, 0, "--cidfile", cidPath);
      return out;
    }
    return ["--cidfile", cidPath, ...args];
  })();

  const dockerEnv = {
    PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/home/ubuntu/bin",
    HOME: process.env.HOME ?? "/home/ubuntu",
    ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "",
  };

  return new Promise((resolve) => {
    const t0 = Date.now();
    // Si stdinData fourni, on ouvre un pipe stdin (sinon "ignore" pour
    // ne pas leak un fd inutile).
    const child = spawn("docker", withCid, {
      stdio: [stdinData !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      env: dockerEnv,
    });
    if (stdinData !== undefined && child.stdin) {
      // git apply via stdin exige un patch terminé par "\n", sinon
      // il rejette le format comme "corrupt patch at line N".
      const payload = stdinData.endsWith("\n") ? stdinData : stdinData + "\n";
      child.stdin.write(payload);
      child.stdin.end();
    }

    let stdoutBuf = "";
    let stderrBuf = "";
    let stdoutTruncated = false;
    let stderrTruncated = false;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | null = null;
    let resolved = false;

    function finish(result: SandboxRunResult): void {
      if (resolved) return;
      resolved = true;
      try { signal?.removeEventListener("abort", onAbort); } catch { /* */ }
      // Cleanup garanti du cidfile + dir tmp.
      try { rmSync(cidDir, { recursive: true, force: true }); } catch { /* */ }
      resolve(result);
    }

    function dockerKillContainer(signal: "SIGTERM" | "SIGKILL"): void {
      // Lire le CID du fichier (docker l'écrit dès que le container démarre).
      let cid = "";
      try {
        cid = readFileSync(cidPath, "utf8").trim();
      } catch {
        // cidfile pas encore écrit (container démarrage). Si on peut, on
        // attend brièvement puis ré-essaie une fois.
        return;
      }
      if (!cid || !/^[a-f0-9]{12,}$/.test(cid)) return;
      // signal=SIGTERM ou SIGKILL ciblé au container côté daemon.
      spawnSync("docker", ["kill", "--signal", signal, cid], {
        env: dockerEnv,
        timeout: 5_000,
        stdio: "ignore",
      });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      // Tue le container côté daemon (pas juste le client).
      dockerKillContainer("SIGTERM");
      // Backup : tue aussi le process client pour libérer le wait().
      try { child.kill("SIGTERM"); } catch { /* */ }
      killTimer = setTimeout(() => {
        dockerKillContainer("SIGKILL");
        try { child.kill("SIGKILL"); } catch { /* */ }
      }, 2_000);
    }, timeoutMs);

    // Annulation externe (engine run stoppé) : même séquence que le timeout —
    // on tue le CONTAINER côté daemon, pas juste le client (sinon il survit).
    // Corrige la régression d'annulation du verify isolé (audit Codex P2).
    const onAbort = (): void => {
      dockerKillContainer("SIGTERM");
      try { child.kill("SIGTERM"); } catch { /* */ }
      if (!killTimer) {
        killTimer = setTimeout(() => {
          dockerKillContainer("SIGKILL");
          try { child.kill("SIGKILL"); } catch { /* */ }
        }, 2_000);
      }
    };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdoutBuf.length >= maxOutputBytes) {
        stdoutTruncated = true;
        return;
      }
      const room = maxOutputBytes - stdoutBuf.length;
      stdoutBuf += chunk.toString("utf8", 0, Math.min(chunk.length, room));
      if (chunk.length > room) stdoutTruncated = true;
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBuf.length >= maxOutputBytes) {
        stderrTruncated = true;
        return;
      }
      const room = maxOutputBytes - stderrBuf.length;
      stderrBuf += chunk.toString("utf8", 0, Math.min(chunk.length, room));
      if (chunk.length > room) stderrTruncated = true;
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const durationMs = Date.now() - t0;
      finish({
        ok: code === 0 && !timedOut,
        exitCode: typeof code === "number" ? code : null,
        signal,
        timedOut,
        stdout: stdoutBuf,
        stderr: stderrBuf,
        stdoutTruncated,
        stderrTruncated,
        durationMs,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      finish({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        stdout: stdoutBuf,
        stderr: `docker spawn error: ${err.message}`,
        stdoutTruncated,
        stderrTruncated,
        durationMs: Date.now() - t0,
      });
    });
  });
}

/** Construit le tableau d'args (utile aux tests pour vérifier --cidfile). */
function buildRunArgsWithCidfile(args: string[], cidPath: string): string[] {
  if (args[0] === "run") {
    const out = [...args];
    out.splice(1, 0, "--cidfile", cidPath);
    return out;
  }
  return ["--cidfile", cidPath, ...args];
}

// Exports pour tests.
export const _internals = {
  runDocker,
  buildBaseRunArgs,
  extractEmail,
  buildRunArgsWithCidfile,
  isCageEgressEnabled,
  isExplicitTestWorkspaceSandboxWired,
};
// Re-export du spawn standard pour mocker en tests (DI module-level si besoin).
export { execFileP as _execFileP };
