// Boby v1 — Brique 2 : egress de la cage vers la CIBLE D'AUDIT autorisée (approche D).
//
// La cage du moteur (workspace-sandbox.ts) tourne en `--network=none` : zéro sortie.
// Pour un audit, l'agent doit joindre UNIQUEMENT la cible autorisée, DNS coupé. Ce module
// monte le mécanisme PROUVÉ live (deploy/egress/proto_egress_test.sh + derisk_real_cage_test.sh,
// 8/8 chacun) en TypeScript : 2 réseaux docker rootless (un `--internal` sans route + un NAT)
// + un sidecar tinyproxy (image MAISON patchée, cf deploy/egress/Dockerfile.egress-proxy) dont
// l'allowlist CONNECT par hostname/IP est générée par mission. SANS sudo, SANS toucher le
// firewall hôte (docker rootless = iptables désactivé sur ce noyau → on filtre au proxy).
//
// ⚠️ NON CÂBLÉ au moteur dans cette version : ce module est la FONDATION testée. Le câblage
//    dans runWorkspaceCommandInSandbox + le champ « cible » de mission = slice suivant.
//
// ⚠️ CONTRAINTE PrivateTmp (slice de câblage) : `boby.service` tourne avec PrivateTmp=true →
//    tout fichier sous /tmp du service vit dans un mount-namespace privé INVISIBLE du daemon
//    docker rootless → un bind-mount d'un /tmp/... échouerait « source path does not exist »
//    (cf applyPatchInSandbox qui contourne via stdin). C'est pourquoi l'ÉCRITURE de la config
//    est injectable (deps.writeConfig) : le câblage sous le service devra fournir un chemin
//    VISIBLE du daemon (pas le /tmp privé), pas le défaut mkdtemp.
//
// HARDENING résiduel (findings red-team, hors fondation) : restreindre `Allow` au sous-réseau
// --internal exact ; nft sortant sur le réseau ext du proxy droppant l'IMDS (169.254.169.254)
// + RFC1918 sauf la cible ; IPv6 explicitement coupé. Suivis séparés.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Image proxy MAISON patchée (tinyproxy 1.11.2-r0). Construite via deploy/egress/Dockerfile.egress-proxy. */
export const EGRESS_PROXY_IMAGE = "boby/egress-proxy:latest";
/** Label docker apposé sur TOUTES les ressources d'un run → GC fiable même après crash. */
export const EGRESS_LABEL_KEY = "boby-egress-run";
/** Port d'écoute du sidecar tinyproxy (interne au réseau de la cage). */
const PROXY_PORT = 8888;
const DEFAULT_TARGET_PORT = 443;

/** Cible d'audit autorisée. host = hostname OU IPv4 littéral ; port défaut 443. */
export interface EgressTarget {
  host: string;
  port?: number;
}

export class EgressSetupError extends Error {
  constructor(reason: string) {
    super(`egress setup: ${reason}`);
    this.name = "EgressSetupError";
  }
}

// ── Builders PURS (testables, 0 spawn) ───────────────────────────────────────

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
// Hostname RFC-1123 (labels a-z0-9 + tiret interne, total <= 253). Insensible à la casse.
const HOSTNAME_RE =
  /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/**
 * Valide + normalise la cible. Rejette tout ce qui n'est PAS un hostname ou une IPv4 nette
 * (anti-injection : ni ":", ni espace, ni méta-shell ; l'IPv6 n'est PAS supporté ici — rejet
 * explicite plutôt que mal-géré). Le port est un entier 1..65535. Throw sur invalide.
 */
export function validateEgressTarget(target: EgressTarget): { host: string; port: number } {
  const host = String(target.host ?? "").trim();
  if (!host) throw new EgressSetupError("host vide");
  if (host.includes(":")) {
    throw new EgressSetupError(`host ne doit pas contenir ":" (port séparé ; IPv6 non supporté) : "${host}"`);
  }
  if (!IPV4_RE.test(host)) {
    // Rejette les IPv4-like NON canoniques AVANT de tomber en hostname : sinon `2130706433`,
    // `0x7f000001`, `127.1`, `256.0.0.1` passeraient comme "hostname" mais le resolver les
    // interprète en loopback/IMDS (finding codex). Un vrai hostname a ≥1 caractère non-[0-9.].
    if (/^0x/i.test(host) || /^[0-9.]+$/.test(host)) {
      throw new EgressSetupError(`IPv4-like non canonique rejeté : "${host}"`);
    }
    if (!HOSTNAME_RE.test(host)) {
      throw new EgressSetupError(`host invalide (ni hostname ni IPv4) : "${host}"`);
    }
  }
  const port = target.port ?? DEFAULT_TARGET_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new EgressSetupError(`port invalide : ${String(target.port)}`);
  }
  return { host, port };
}

/** Échappe la cible en regex ERE ANCRÉE pour l'allowlist tinyproxy (^…$, métacaractères échappés). */
export function targetToAllowlistRegex(host: string): string {
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `^${escaped}$`;
}

/**
 * Génère le contenu tinyproxy.conf + l'allowlist (1 cible). FilterDefaultDeny=Yes (whitelist
 * stricte) ; ConnectPort = le SEUL port autorisé (jamais omis → sinon tinyproxy autorise TOUS
 * les ports). Le port du Filter n'existe pas (tinyproxy filtre le host NU) — le port se gère
 * UNIQUEMENT via ConnectPort.
 */
export function buildProxyConfig(target: { host: string; port: number }): { conf: string; allowlist: string } {
  const conf = [
    `Port ${PROXY_PORT}`,
    "Listen 0.0.0.0",
    "Timeout 600",
    `ConnectPort ${target.port}`,
    'Filter "/etc/tinyproxy/allowlist"',
    "FilterExtended On",
    "FilterDefaultDeny Yes",
    "FilterCaseSensitive Off",
    "FilterURLs Off",
    "",
  ].join("\n");
  const allowlist = targetToAllowlistRegex(target.host) + "\n";
  return { conf, allowlist };
}

/**
 * Token de run → suffixe DNS-safe : préfixe lisible (sanitizé) + hash. Le hash garantit que
 * 2 runId DISTINCTS ne produisent JAMAIS le même nom/label, même après sanitize/troncature
 * (finding codex : sinon le GC par label d'un run détruirait les ressources d'un autre run
 * aux noms collidés, ex. "a/b" et "ab").
 */
function safeRunId(runId: string): string {
  const raw = String(runId);
  const prefix = raw.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 16) || "run";
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  return `${prefix}-${hash}`;
}

/** Noms déterministes des ressources d'un run + le label commun (GC). */
export function egressResourceNames(runId: string): {
  netInternal: string;
  netExternal: string;
  proxy: string;
  label: string;
} {
  const id = safeRunId(runId);
  return {
    netInternal: `boby-egr-${id}-int`,
    netExternal: `boby-egr-${id}-ext`,
    proxy: `boby-egr-${id}-proxy`,
    label: `${EGRESS_LABEL_KEY}=${id}`,
  };
}

/** Variables d'env proxy à injecter dans la cage (https + http). */
export function proxyEnvFor(proxyName: string): string[] {
  const url = `http://${proxyName}:${PROXY_PORT}`;
  return [`https_proxy=${url}`, `http_proxy=${url}`];
}

// ── Setup / teardown / GC (impurs, runner + writer injectables) ───────────────

/** Résultat d'une commande (shape spawnSync simplifiée). */
export interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
export type CmdRunner = (bin: string, args: string[], timeoutMs?: number) => CmdResult;

export interface ConfigFiles {
  confPath: string;
  allowPath: string;
  cleanup: () => void;
}

export interface EgressDeps {
  /** Lance une commande (défaut : docker via spawnSync, honore DOCKER_HOST). */
  run?: CmdRunner;
  /** Écrit conf+allowlist (défaut : mkdtemp + chmod 644). Injectable pour PrivateTmp / tests. */
  writeConfig?: (conf: string, allowlist: string) => ConfigFiles;
  /** Pause de stabilisation entre tentatives de readiness (défaut : busy-wait court). */
  sleep?: (ms: number) => void;
}

/** Handle retourné par setupEgressNet : à brancher sur `docker run` de la cage. */
export interface EgressHandle {
  /** Réseau --internal sur lequel lancer la cage (`--network=<internalNetwork>`). */
  internalNetwork: string;
  /** Env proxy à passer à la cage (`--env https_proxy=… --env http_proxy=…`). */
  proxyEnv: string[];
  /**
   * Label docker du run (`boby-egress-run=<id>`). À apposer AUSSI sur le conteneur cage
   * (`docker run --label <label>`) pour que `teardown()` le GC même si runDocker rate son
   * cleanup cidfile (race timeout/abort) — sinon la cage fuite et le réseau ne peut pas être rm.
   */
  label: string;
  /** Détruit TOUTES les ressources du run (idempotent, best-effort). */
  teardown: () => void;
}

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

/**
 * Fabrique un writeConfig écrivant dans `baseDir`. À utiliser sous boby.service (PrivateTmp=yes)
 * avec un baseDir VISIBLE du daemon docker rootless (ex. <repo>/data/egress-tmp, qui est un
 * ReadWritePath du service ET sur le vrai fs) — PAS /tmp (privatisé → mount « source path does
 * not exist »). 644 OBLIGATOIRE : le proxy tourne en `nobody` → en rootless ne lit pas un 600.
 */
export function makeWriteConfig(baseDir: string): (conf: string, allowlist: string) => ConfigFiles {
  return (conf, allowlist) => {
    mkdirSync(baseDir, { recursive: true });
    const dir = mkdtempSync(join(baseDir, "boby-egr-"));
    const cleanup = () => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } };
    try {
      const confPath = join(dir, "tinyproxy.conf");
      const allowPath = join(dir, "allowlist");
      writeFileSync(confPath, conf, { mode: 0o644 });
      writeFileSync(allowPath, allowlist, { mode: 0o644 });
      chmodSync(confPath, 0o644);
      chmodSync(allowPath, 0o644);
      return { confPath, allowPath, cleanup };
    } catch (e) {
      cleanup(); // pas de fuite tmp si l'écriture échoue à mi-chemin (finding codex)
      throw e;
    }
  };
}

function realWriteConfig(conf: string, allowlist: string): ConfigFiles {
  return makeWriteConfig(tmpdir())(conf, allowlist);
}

function busyWait(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) { /* stabilisation courte */ }
}

/** GC : détruit conteneurs + réseaux portant `label` (idempotent, best-effort). */
export function gcEgressByLabel(label: string, run: CmdRunner = realRunner): void {
  const ps = run("docker", ["ps", "-aq", "--filter", `label=${label}`], 8000);
  const ids = ps.stdout.split(/\s+/).filter(Boolean);
  if (ids.length) run("docker", ["rm", "-f", ...ids], 15000);
  const nets = run("docker", ["network", "ls", "-q", "--filter", `label=${label}`], 8000);
  const netIds = nets.stdout.split(/\s+/).filter(Boolean);
  if (netIds.length) run("docker", ["network", "rm", ...netIds], 15000);
}

/** GC global : récupère TOUS les orphelins egress (au boot, après un crash). */
export function gcAllEgressOrphans(run: CmdRunner = realRunner): void {
  gcEgressByLabel(EGRESS_LABEL_KEY, run); // matche label=boby-egress-run (toute valeur)
}

/**
 * Monte le réseau egress vers la cible et le sidecar proxy. FAIL-CLOSED : toute erreur →
 * teardown complet + throw EgressSetupError (jamais de cage à moitié ouverte). Retourne un
 * handle { internalNetwork, proxyEnv, teardown }.
 */
export function setupEgressNet(target: EgressTarget, runId: string, deps: EgressDeps = {}): EgressHandle {
  const run = deps.run ?? realRunner;
  const writeConfig = deps.writeConfig ?? realWriteConfig;
  const sleep = deps.sleep ?? busyWait;

  const { host, port } = validateEgressTarget(target);
  const names = egressResourceNames(runId);
  const { netInternal, netExternal, proxy, label } = names;

  let files: ConfigFiles | null = null;
  const teardown = () => {
    try { gcEgressByLabel(label, run); } catch { /* */ }
    try { files?.cleanup(); } catch { /* */ }
  };

  try {
    // 0. Image proxy présente (fail-closed : on ne build pas en chemin prod).
    if (run("docker", ["image", "inspect", EGRESS_PROXY_IMAGE], 8000).status !== 0) {
      throw new EgressSetupError(`image ${EGRESS_PROXY_IMAGE} absente (build deploy/egress/Dockerfile.egress-proxy)`);
    }
    // 1. Config + allowlist (644).
    const { conf, allowlist } = buildProxyConfig({ host, port });
    files = writeConfig(conf, allowlist);
    // 2. Réseaux : interne (--internal = zéro route) + externe (NAT, pour la résolution+sortie du proxy).
    mustRun(run, ["network", "create", netInternal, "--internal", "--label", label], `create ${netInternal}`);
    mustRun(run, ["network", "create", netExternal, "--label", label], `create ${netExternal}`);
    // 3. Sidecar proxy sur le réseau externe (durci : cap-drop ALL + no-new-privileges).
    mustRun(run, [
      "run", "-d", "--name", proxy, "--network", netExternal, "--label", label,
      // Durcissement du sidecar (cross-review codex P3) : le proxy est le composant multi-homed
      // de confiance → mêmes garde-fous que la cage (rootfs immuable + caps 0 + anti-DoS).
      "--cap-drop=ALL", "--security-opt=no-new-privileges", "--read-only",
      "--tmpfs", "/tmp:rw,nosuid,nodev,size=8m",
      "--pids-limit=256", "--memory=128m", "--cpus=0.5",
      "-v", `${files.confPath}:/etc/tinyproxy/tinyproxy.conf:ro`,
      "-v", `${files.allowPath}:/etc/tinyproxy/allowlist:ro`,
      EGRESS_PROXY_IMAGE,
    ], `run proxy ${proxy}`);
    // 4. Attacher le proxy au réseau interne → seul pont de la cage vers la sortie.
    mustRun(run, ["network", "connect", netInternal, proxy], `connect ${proxy} ${netInternal}`);
    // 5. Readiness : le proxy doit TOURNER (s'il a mal lu sa config, il sort → on détecte ici).
    let running = false;
    for (let i = 0; i < 15; i++) {
      const st = run("docker", ["inspect", "-f", "{{.State.Running}}", proxy], 5000);
      if (st.stdout.trim() === "true") { running = true; break; }
      sleep(200);
    }
    if (!running) {
      const logs = run("docker", ["logs", "--tail", "5", proxy], 5000);
      throw new EgressSetupError(`proxy non démarré (config illisible ?) : ${logs.stderr || logs.stdout}`.trim());
    }
    return { internalNetwork: netInternal, proxyEnv: proxyEnvFor(proxy), label, teardown };
  } catch (e) {
    teardown();
    throw e instanceof EgressSetupError ? e : new EgressSetupError((e as Error).message);
  }
}

/** Lance une commande docker et throw si status != 0 (utilisé pour les étapes de setup). */
function mustRun(run: CmdRunner, args: string[], step: string): void {
  const r = run("docker", args, 15000);
  if (r.status !== 0) {
    throw new EgressSetupError(`${step} a échoué : ${(r.stderr || r.stdout || "status " + String(r.status)).trim()}`);
  }
}
