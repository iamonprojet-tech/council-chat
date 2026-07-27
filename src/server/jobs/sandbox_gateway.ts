// P0 brique 4 — Topologie « cage + gateway sidecar » pour le runner sandboxé.
//
// Monte, en TypeScript, l'architecture prouvée par deploy/sandbox/e2e-gateway-sandbox.sh :
//   cage agent (--internal, zéro route) ─ réseau interne ─ sidecar gateway
//     ─ réseau externe (NAT) ─ api.anthropic.com
// La cage ne joint QUE le gateway ; le gateway (auth_gateway.ts dans l'image
// boby/sandbox-auth-gateway) détient la vraie clé (lue depuis un FICHIER monté RO,
// invisible de `docker inspect`) et injecte. La cage reçoit seulement
// ANTHROPIC_BASE_URL→gateway + une clé factice = le token run.
//
// Réutilise les patterns durcis de projects/egress_net.ts (label-GC fiable,
// fail-closed teardown, writer injectable pour la contrainte PrivateTmp du service).

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const AUTH_GATEWAY_IMAGE = "boby/sandbox-auth-gateway:v1";
/** Label docker apposé sur TOUTES les ressources d'un run → GC fiable même après crash. */
export const SANDBOX_GW_LABEL_KEY = "boby-sandbox-gw";
const GW_PORT = 8791;

export class SandboxGatewayError extends Error {
  constructor(reason: string) {
    super(`sandbox gateway: ${reason}`);
    this.name = "SandboxGatewayError";
  }
}

export interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
export type CmdRunner = (bin: string, args: string[], timeoutMs?: number) => CmdResult;

export interface KeyFile {
  path: string;
  cleanup: () => void;
}

export interface SandboxGatewayDeps {
  /** Lance docker (défaut : spawnSync honorant DOCKER_HOST). */
  run?: CmdRunner;
  /** Pause de stabilisation (défaut : busy-wait court). */
  sleep?: (ms: number) => void;
  /**
   * Écrit la clé dans un fichier 600 VISIBLE du daemon docker, retourne {path, cleanup}.
   * Défaut : mkdtemp dans tmpdir(). Sous boby.service (PrivateTmp=yes), injecter une
   * version écrivant dans un chemin visible du daemon (ex. <repo>/data/sandbox-gw-tmp).
   */
  writeKey?: (apiKey: string) => KeyFile;
}

export interface SandboxGatewayOptions {
  /** Vraie clé du provider (détenue par le gateway, jamais par la cage). */
  apiKey: string;
  /** Identifiant du run (noms déterministes + GC). */
  runId: string;
  /** Token run-scopé = clé factice de la cage. Défaut : aléatoire 32o. */
  runToken?: string;
  /** Quota requêtes du gateway (anti-abus coût). Défaut 0 = illimité. */
  maxRequests?: number;
  /** Image du sidecar gateway (override tests). */
  image?: string;
  /**
   * Provider de l'upstream. "anthropic" (défaut, x-api-key→api.anthropic.com) ou
   * "openai" (Bearer→api.openai.com pour codex). Pilote l'env du sidecar.
   */
  provider?: "anthropic" | "openai";
  deps?: SandboxGatewayDeps;
}

export interface SandboxGatewayHandle {
  /** Réseau --internal sur lequel lancer la cage (`--network=<…>`). */
  internalNetwork: string;
  /** URL du gateway, à donner à la cage en ANTHROPIC_BASE_URL (claude) ou OPENAI_BASE_URL (codex). */
  baseUrl: string;
  /** Token run-scopé = clé factice de la cage (ANTHROPIC_API_KEY / OPENAI_API_KEY). */
  runToken: string;
  /** Label docker du run (à apposer AUSSI sur la cage pour le GC). */
  label: string;
  /** Détruit TOUTES les ressources du run (réseaux, sidecar, fichier-clé). Idempotent. */
  teardown: () => void;
}

// ── Builders PURS (testables, 0 spawn) ───────────────────────────────────────

/** runId → suffixe DNS-safe (préfixe lisible + hash anti-collision). Cf egress_net.safeRunId. */
function safeRunId(runId: string): string {
  const raw = String(runId);
  const prefix = raw.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "run";
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  return `${prefix}-${hash}`;
}

/** Noms déterministes des ressources d'un run + le label commun (GC). */
export function gatewayResourceNames(runId: string): {
  netInternal: string;
  netExternal: string;
  sidecar: string;
  label: string;
} {
  const id = safeRunId(runId);
  return {
    netInternal: `boby-sgw-${id}-int`,
    netExternal: `boby-sgw-${id}-ext`,
    sidecar: `boby-sgw-${id}-gw`,
    label: `${SANDBOX_GW_LABEL_KEY}=${id}`,
  };
}

/** Args `docker run` du sidecar gateway (durci ; clé via fichier monté RO, pas -e). */
export function buildSidecarRunArgs(opts: {
  sidecar: string;
  netExternal: string;
  label: string;
  keyPath: string;
  runToken: string;
  maxRequests: number;
  image: string;
  /** "anthropic" (défaut) ou "openai" : pilote l'env d'auth/upstream du gateway. */
  provider?: "anthropic" | "openai";
}): string[] {
  if (!/^[a-zA-Z0-9_./:@-]+$/.test(opts.image) || opts.image.startsWith("-")) {
    throw new SandboxGatewayError(`image invalide "${opts.image}"`);
  }
  if (opts.keyPath.includes(":") || !opts.keyPath.startsWith("/")) {
    throw new SandboxGatewayError(`keyPath invalide "${opts.keyPath}"`);
  }
  // Env provider-spécifique : nom du fichier-clé lu par le gateway + (openai) upstream
  // OpenAI et schéma Bearer. Anthropic = défauts du gateway (x-api-key, api.anthropic.com).
  const providerEnv =
    opts.provider === "openai"
      ? [
          "--env", "OPENAI_API_KEY_FILE=/run/key",
          "--env", "BOBY_AUTH_GATEWAY_UPSTREAM_HOST=api.openai.com",
          "--env", "BOBY_AUTH_GATEWAY_AUTH_SCHEME=bearer",
        ]
      : ["--env", "ANTHROPIC_API_KEY_FILE=/run/key"];
  return [
    "run", "-d", "--name", opts.sidecar, "--network", opts.netExternal, "--label", opts.label,
    // --user 0:0 : en rootless = user host (proprio du fichier-clé 600) → peut le lire ;
    // reste confiné par cap-drop/no-new-priv/read-only.
    "--user", "0:0",
    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--read-only",
    "--tmpfs", "/tmp:rw,nosuid,nodev,size=16m",
    "--memory=128m", "--pids-limit=256", "--cpus=0.5",
    "-v", `${opts.keyPath}:/run/key:ro`,
    ...providerEnv,
    "--env", "BOBY_AUTH_GATEWAY_HOST=0.0.0.0",
    "--env", `BOBY_AUTH_GATEWAY_TOKEN=${opts.runToken}`,
    "--env", `BOBY_AUTH_GATEWAY_MAX_REQUESTS=${opts.maxRequests}`,
    opts.image,
  ];
}

// ── Setup / teardown (impurs, runner + writer injectables) ────────────────────

function realRunner(bin: string, args: string[], timeoutMs = 15_000): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    env: {
      PATH: process.env.PATH ?? "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: process.env.HOME ?? "/home/ubuntu",
      ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
      ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
    },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function defaultWriteKey(apiKey: string): KeyFile {
  const dir = mkdtempSync(join(tmpdir(), "boby-sgw-key-"));
  const path = join(dir, "key");
  const cleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } };
  try {
    writeFileSync(path, apiKey, { mode: 0o600 });
    chmodSync(path, 0o600);
    return { path, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** Écrit la clé dans un baseDir VISIBLE du daemon (pour boby.service PrivateTmp=yes). */
export function makeWriteKey(baseDir: string): (apiKey: string) => KeyFile {
  return (apiKey) => {
    mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    try { chmodSync(baseDir, 0o700); } catch { /* baseDir partagé : best-effort */ }
    const dir = mkdtempSync(join(baseDir, "sgw-")); // mkdtemp = 0700
    const path = join(dir, "key");
    const cleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } };
    try {
      // O_CREAT|O_EXCL ("wx") : échoue si `path` préexiste (anti-symlink/race) —
      // fix audit. Le dir est mkdtemp 0700 frais, donc la fenêtre est minime, mais
      // on ferme la porte par construction plutôt que par hypothèse.
      const fd = openSync(path, "wx", 0o600);
      try { writeFileSync(fd, apiKey); } finally { closeSync(fd); }
      chmodSync(path, 0o600);
      return { path, cleanup };
    } catch (e) {
      cleanup();
      throw e;
    }
  };
}

/**
 * GC des dossiers fichier-clé orphelins sous baseDir (crash dur : kill -9/reboot
 * laisse le fichier-clé alors que teardown n'a pas tourné — audit Codex P1). À
 * appeler au boot (comme gcAllGatewayOrphans). Supprime les `sgw-*` plus vieux
 * que maxAgeMs (défaut 1h : aucun run sandbox ne dure si longtemps).
 */
export function gcOrphanKeyDirs(baseDir: string, maxAgeMs = 3_600_000): void {
  let entries: string[];
  try {
    entries = readdirSync(baseDir);
  } catch {
    return; // baseDir absent → rien à nettoyer
  }
  const now = Date.now();
  for (const name of entries) {
    if (!name.startsWith("sgw-")) continue;
    const full = join(baseDir, name);
    try {
      if (now - statSync(full).mtimeMs > maxAgeMs) rmSync(full, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
}

function busyWait(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) { /* stabilisation courte */ }
}

/** GC : détruit conteneurs + réseaux portant `label` (idempotent, best-effort). */
export function gcGatewayByLabel(label: string, run: CmdRunner = realRunner): void {
  const ps = run("docker", ["ps", "-aq", "--filter", `label=${label}`], 8000);
  const ids = ps.stdout.split(/\s+/).filter(Boolean);
  if (ids.length) run("docker", ["rm", "-f", ...ids], 15000);
  const nets = run("docker", ["network", "ls", "-q", "--filter", `label=${label}`], 8000);
  const netIds = nets.stdout.split(/\s+/).filter(Boolean);
  if (netIds.length) run("docker", ["network", "rm", ...netIds], 15000);
}

/** GC global : récupère TOUS les orphelins sandbox-gateway (au boot, après crash). */
export function gcAllGatewayOrphans(run: CmdRunner = realRunner): void {
  gcGatewayByLabel(SANDBOX_GW_LABEL_KEY, run);
}

function mustRun(run: CmdRunner, args: string[], step: string): void {
  const r = run("docker", args, 15000);
  if (r.status !== 0) {
    throw new SandboxGatewayError(`${step} a échoué : ${(r.stderr || r.stdout || "status " + String(r.status)).trim()}`);
  }
}

/**
 * Monte la topologie cage+gateway. FAIL-CLOSED : toute erreur → teardown complet
 * + throw (jamais de cage à moitié ouverte). Retourne le handle à brancher sur la cage.
 */
export function setupSandboxGateway(opts: SandboxGatewayOptions): SandboxGatewayHandle {
  if (!opts.apiKey || opts.apiKey.trim() === "") {
    throw new SandboxGatewayError("apiKey manquante");
  }
  const run = opts.deps?.run ?? realRunner;
  const sleep = opts.deps?.sleep ?? busyWait;
  const writeKey = opts.deps?.writeKey ?? defaultWriteKey;
  const image = opts.image ?? AUTH_GATEWAY_IMAGE;
  const runToken = opts.runToken ?? `run-${randomBytes(18).toString("hex")}`;
  const maxRequests = opts.maxRequests ?? 0;
  const provider = opts.provider ?? "anthropic";
  const { netInternal, netExternal, sidecar, label } = gatewayResourceNames(opts.runId);

  let key: KeyFile | null = null;
  const teardown = () => {
    try { gcGatewayByLabel(label, run); } catch { /* */ }
    try { key?.cleanup(); } catch { /* */ }
  };

  try {
    if (run("docker", ["image", "inspect", image], 8000).status !== 0) {
      throw new SandboxGatewayError(`image ${image} absente (build deploy/sandbox/Dockerfile.auth-gateway)`);
    }
    key = writeKey(opts.apiKey);
    mustRun(run, ["network", "create", netInternal, "--internal", "--label", label], `create ${netInternal}`);
    mustRun(run, ["network", "create", netExternal, "--label", label], `create ${netExternal}`);
    mustRun(run, buildSidecarRunArgs({ sidecar, netExternal, label, keyPath: key.path, runToken, maxRequests, image, provider }), `run sidecar ${sidecar}`);
    mustRun(run, ["network", "connect", netInternal, sidecar], `connect ${sidecar} ${netInternal}`);
    // Readiness : le sidecar doit TOURNER (s'il a mal lu sa clé/config, il sort).
    let running = false;
    for (let i = 0; i < 15; i++) {
      if (run("docker", ["inspect", "-f", "{{.State.Running}}", sidecar], 5000).stdout.trim() === "true") {
        running = true;
        break;
      }
      sleep(200);
    }
    if (!running) {
      const logs = run("docker", ["logs", "--tail", "5", sidecar], 5000);
      throw new SandboxGatewayError(`sidecar non démarré : ${(logs.stderr || logs.stdout).trim()}`);
    }
    // Readiness HTTP : le PORT doit écouter (pas juste le process vivant) — sinon la
    // 1ère requête claude peut rater dans la fenêtre process-up/listen (audit Codex P3).
    // Sonde TCP via node DANS le sidecar (pas de curl dans l'image).
    const probe = `const s=require('net').connect(${GW_PORT},'127.0.0.1');s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),1000)`;
    let listening = false;
    for (let i = 0; i < 15; i++) {
      if (run("docker", ["exec", sidecar, "node", "-e", probe], 5000).status === 0) {
        listening = true;
        break;
      }
      sleep(200);
    }
    if (!listening) {
      const logs = run("docker", ["logs", "--tail", "5", sidecar], 5000);
      throw new SandboxGatewayError(`sidecar n'écoute pas sur ${GW_PORT} : ${(logs.stderr || logs.stdout).trim()}`);
    }
    return { internalNetwork: netInternal, baseUrl: `http://${sidecar}:${GW_PORT}`, runToken, label, teardown };
  } catch (e) {
    teardown();
    throw e instanceof SandboxGatewayError ? e : new SandboxGatewayError((e as Error).message);
  }
}
