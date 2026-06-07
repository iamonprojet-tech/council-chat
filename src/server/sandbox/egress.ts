// Boby v1 — containment egress de la boucle agentique (cli_driver spawn).
//
// REFONTE 7-juin (audit Codex) : le containment est SCOPÉ au SOUS-PROCESSUS de la
// boucle (le claude host-spawn), PAS à tout `boby.service`. L'ancienne approche
// (drop-in `IPAddressDeny` sur boby.service) cassait TOUS les connecteurs externes
// (perplexity/tavily/e2b/github/composio) — vérifié en prod. Désormais : une slice
// systemd dédiée `boby-agent.slice` (egress filtré au bloc Anthropic) + un wrapper
// sudo verrouillé `boby-agent-egress` qui lance claude via `systemd-run --scope
// --slice=boby-agent.slice` en uid=1000. boby.service reste sans restriction réseau.
//
// ⚠️ HONNÊTETÉ DU FLAG : `sandbox.egress.enabled` est de l'OBSERVABILITÉ/cohérence côté
// app ; l'enforcement RÉSEAU réel = la slice systemd + le wrapper (deploy/egress/).
// FAIL-CLOSED : si activé et l'infra (slice/wrapper/sudo) n'est pas vérifiée → refuse
// de spawn plutôt que laisser l'agent sortir en egress plein. Défaut OFF → 0 impact.
//
// PORTÉE HONNÊTE (inchangée) : filtre l'IP DESTINATION (AF_INET/AF_INET6) du cgroup de
// la slice. NE filtre PAS ports, DNS via resolver local (couvert par localhost), AF_UNIX.

import { lstatSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { getSetting } from "../db.ts";
import { log } from "../logger.ts";

// Artefacts host (installés par Bibi via sudo, cf. deploy/egress/). Chemins absolus.
export const AGENT_EGRESS_WRAPPER = "/usr/local/bin/boby-agent-egress";
export const AGENT_EGRESS_SLICE = "boby-agent.slice";
// CIDR Anthropic attendus dans IPAddressAllow de la slice (sinon claude est cassé).
export const EXPECTED_ANTHROPIC_CIDRS = ["160.79.104.0/21", "2607:6bc0::/32"];

export class EgressContainmentError extends Error {
  constructor(reason: string) {
    super(`egress containment requis mais non vérifié : ${reason}`);
    this.name = "EgressContainmentError";
  }
}

// Flag OBSERVABILITÉ (défaut OFF). Setting-first (flippable), fallback env hors-app.
// Toute erreur de lecture settings → OFF (fail-safe lecture).
export function isEgressEnabled(): boolean {
  try {
    const s = getSetting("sandbox.egress.enabled");
    if (s !== null) return s === "1" || s.toLowerCase() === "true";
  } catch {
    /* settings indispo (hors app) → env */
  }
  const e = (process.env.SANDBOX_EGRESS_ENABLED || "").toLowerCase();
  return e === "true" || e === "1";
}

// ── Containment per-subprocess : builders PURS (testables, 0 spawn) ──────────

// Nom de scope DÉTERMINISTE par run (audit Codex HIGH : kill via systemd, pas -pid).
// L'appelant fournit un token unique (ex. randomUUID) — sanitizé pour matcher la
// regex stricte du wrapper (^boby-agent-[A-Za-z0-9_-]{1,40}\.scope$).
export function agentScopeName(runToken: string): string {
  const safe = String(runToken).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "run";
  return `boby-agent-${safe}.scope`;
}

// Argv de spawn CONTENU : `sudo -n <wrapper> --unit <scope> -- <bin> <args...>`.
// `sudo -n` = fail-fast si sudoers manque (n'engloutit pas le prompt stdin). Le wrapper
// fige le filtre (slice) + l'enforcement ; stdio hérité (pas de detached — le scope gère
// le cycle de vie, kill via buildStopCommand).
export function buildContainedSpawn(bin: string, args: string[], scope: string): { cmd: string; argv: string[] } {
  return { cmd: "sudo", argv: ["-n", AGENT_EGRESS_WRAPPER, "--unit", scope, "--", bin, ...args] };
}

// Commande de KILL du scope (audit Codex HIGH) : le wrapper root fait `systemctl kill`
// + `systemctl stop` (KillMode=control-group) — `process.kill(-pid)` ne couvre plus le
// claude scopé.
export function buildStopCommand(scope: string): { cmd: string; argv: string[] } {
  return { cmd: "sudo", argv: ["-n", AGENT_EGRESS_WRAPPER, "--stop", scope] };
}

// ── Probe infra (slice + wrapper + self-test) — PURE via deps injectées ──────

export interface EgressInfraProbe {
  // wrapper = fichier régulier, root-owned, non-symlink, non-writable group/other.
  wrapperSecure: boolean;
  sliceDenyConfigured: boolean;
  // IPAddressAllow contient les CIDR Anthropic (sinon claude cassé sous le filtre).
  anthropicAllowed: boolean;
  selfTestOk: boolean;
}

// PURE : décide si le containment per-subprocess est en place.
export function evaluateEgressInfra(probe: EgressInfraProbe): { up: boolean; reason: string } {
  if (!probe.wrapperSecure) {
    return { up: false, reason: `wrapper egress absent ou non sécurisé (${AGENT_EGRESS_WRAPPER} : root-owned, non-symlink, non-writable g/o)` };
  }
  if (!probe.sliceDenyConfigured) {
    return { up: false, reason: `${AGENT_EGRESS_SLICE} sans deny-all IPv4+IPv6 (ou IPAddressAllow all-stack)` };
  }
  if (!probe.anthropicAllowed) {
    return { up: false, reason: `${AGENT_EGRESS_SLICE} sans IPAddressAllow Anthropic (${EXPECTED_ANTHROPIC_CIDRS.join(" ")}) → claude cassé` };
  }
  if (!probe.selfTestOk) return { up: false, reason: `self-test wrapper KO (sudo/-n, slice ou enforcement eBPF)` };
  return { up: true, reason: "ok" };
}

// Un deny-all couvre les DEUX piles : `any` OU `0.0.0.0/0` ET `::/0` (audit Codex).
function isDenyAll(v: string): boolean {
  return /(^|[\s=])any($|\s)/.test(v) || (v.includes("0.0.0.0/0") && v.includes("::/0"));
}
// Un allow-all (n'importe quelle pile) ré-ouvre la sortie : Allow prime sur Deny (systemd).
function hasAllowAll(v: string): boolean {
  return /(^|[\s=])any($|\s)/.test(v) || v.includes("0.0.0.0/0") || v.includes("::/0");
}

export interface ProbeDeps {
  // wrapper = fichier régulier root-owned non-symlink non-writable g/o ? (audit Codex MED).
  wrapperSecure?: () => boolean;
  // Sortie de `systemctl show boby-agent.slice -p IPAddressDeny -p IPAddressAllow`.
  systemctlShow?: () => string;
  // `sudo -n <wrapper> --self-test` exit 0 ?
  selfTest?: () => boolean;
}

// Un wrapper root NOPASSWD writable par non-root = escalade root (ubuntu réécrit le
// wrapper). On exige donc : fichier régulier, uid 0, PAS symlink, PAS writable g/o.
function realWrapperSecure(): boolean {
  try {
    const st = lstatSync(AGENT_EGRESS_WRAPPER);
    return st.isFile() && !st.isSymbolicLink() && st.uid === 0 && (st.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

function realSystemctlShow(): string {
  try {
    return execFileSync("systemctl", ["show", AGENT_EGRESS_SLICE, "-p", "IPAddressDeny", "-p", "IPAddressAllow"], {
      encoding: "utf8",
      timeout: 3000,
    });
  } catch {
    return "";
  }
}

function realSelfTest(): boolean {
  try {
    execFileSync("sudo", ["-n", AGENT_EGRESS_WRAPPER, "--self-test"], { timeout: 8000, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// Sonde l'infra réelle (fs + systemctl + self-test sudo). Deps injectables pour test.
export function probeEgressInfra(deps: ProbeDeps = {}): EgressInfraProbe {
  const wrapperSecureFn = deps.wrapperSecure ?? realWrapperSecure;
  const systemctlShow = deps.systemctlShow ?? realSystemctlShow;
  const selfTest = deps.selfTest ?? realSelfTest;
  const wrapperSecure = wrapperSecureFn();
  const out = systemctlShow();
  const denyVal = (out.match(/IPAddressDeny=(.*)/)?.[1] ?? "").trim();
  const allowVal = (out.match(/IPAddressAllow=(.*)/)?.[1] ?? "").trim();
  const sliceDenyConfigured = isDenyAll(denyVal) && !hasAllowAll(allowVal);
  const anthropicAllowed = EXPECTED_ANTHROPIC_CIDRS.every((c) => allowVal.includes(c));
  // Le self-test (sudo) n'est lancé que si le reste est déjà bon (évite un sudo inutile).
  const selfTestOk = wrapperSecure && sliceDenyConfigured && anthropicAllowed ? selfTest() : false;
  return { wrapperSecure, sliceDenyConfigured, anthropicAllowed, selfTestOk };
}

export function logEgressAttempt(cli: string, up: boolean, reason: string): void {
  try {
    log("sandbox.egress", { cli, containment_up: up, reason });
  } catch {
    /* best-effort : l'observabilité ne fait jamais planter le spawn */
  }
}

// FAIL-CLOSED : à n'appeler QUE si isEgressEnabled(). Si le containment n'est pas
// vérifié → throw EgressContainmentError (refuse de spawn). Le flag OFF → jamais appelé.
export function assertEgressInfraUp(cli: string, deps?: ProbeDeps): void {
  const probe = probeEgressInfra(deps);
  const verdict = evaluateEgressInfra(probe);
  logEgressAttempt(cli, verdict.up, verdict.reason);
  if (!verdict.up) throw new EgressContainmentError(verdict.reason);
}
