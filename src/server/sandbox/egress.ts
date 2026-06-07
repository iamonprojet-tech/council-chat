// Boby v1 — étape 7 : containment egress de l'agent autonome (cli_driver spawn).
//
// ⚠️ HONNÊTETÉ DU FLAG (audit Codex) : `sandbox.egress.enabled` est de
// l'OBSERVABILITÉ / cohérence — il N'ENFORCE RIEN au niveau réseau. L'enforcement
// RÉEL = le drop-in systemd host-level (cgroup IPAddressDeny/Allow, cf.
// deploy/egress/boby-egress.conf + docs/DESIGN_SANDBOX_EGRESS_2026-06-06.md).
// Ne JAMAIS présenter ce flag en UI/logs comme « réseau contenu ».
//
// Rôle de ce code, quand le flag est ON : AVANT de spawn `claude`, VÉRIFIER que le
// containment host-level est bien en place (drop-in présent + IPAddressDeny
// configuré). Si non → FAIL-CLOSED (refuse de spawn) plutôt que laisser l'agent
// sortir en egress plein. Défaut OFF → zéro impact sur le chemin live.

import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { getSetting } from "../db.ts";
import { log } from "../logger.ts";

export const EGRESS_DROPIN_PATH = "/etc/systemd/system/boby.service.d/egress.conf";

export class EgressContainmentError extends Error {
  constructor(reason: string) {
    super(`egress containment requis mais non vérifié : ${reason}`);
    this.name = "EgressContainmentError";
  }
}

// Flag OBSERVABILITÉ (défaut OFF). Setting-first (flippable comme les autres flags),
// fallback env hors-app. Toute erreur de lecture settings → OFF (fail-safe lecture).
export function isEgressEnabled(): boolean {
  // Accepte "1" ET "true" (le runbook/docs écrivent `=true`, d'autres flags repo
  // utilisent "1") → pas de faux-OFF silencieux si Bibi pose la mauvaise valeur.
  try {
    const s = getSetting("sandbox.egress.enabled");
    if (s !== null) return s === "1" || s.toLowerCase() === "true";
  } catch {
    /* settings indispo (hors app) → env */
  }
  const e = (process.env.SANDBOX_EGRESS_ENABLED || "").toLowerCase();
  return e === "true" || e === "1";
}

export interface EgressInfraProbe {
  dropinPresent: boolean;
  ipDenyConfigured: boolean;
}

// PURE : décide si le containment host-level est en place à partir d'une sonde.
export function evaluateEgressInfra(probe: EgressInfraProbe): { up: boolean; reason: string } {
  if (!probe.dropinPresent) return { up: false, reason: `drop-in absent (${EGRESS_DROPIN_PATH})` };
  if (!probe.ipDenyConfigured) return { up: false, reason: "deny-all egress non vérifié sur boby.service (IPAddressDeny doit couvrir IPv4+IPv6 — any ou 0.0.0.0/0+::/0 — sans IPAddressAllow all-stack)" };
  return { up: true, reason: "ok" };
}

export interface ProbeDeps {
  fileExists?: (p: string) => boolean;
  // Sortie de `systemctl show boby.service -p IPAddressDeny -p IPAddressAllow`.
  systemctlShow?: () => string;
}

function realSystemctlShow(): string {
  try {
    // IPAddressAllow AUSSI (audit Codex AVANT) : chez systemd, Allow GAGNE sur Deny —
    // un allow-all ré-ouvrirait la sortie réseau malgré le deny.
    return execFileSync("systemctl", ["show", "boby.service", "-p", "IPAddressDeny", "-p", "IPAddressAllow"], {
      encoding: "utf8",
      timeout: 3000,
    });
  } catch {
    return "";
  }
}

// Un deny-all couvre les DEUX piles : `any` (forme systemd) OU `0.0.0.0/0` ET `::/0`
// (forme expansée). `0.0.0.0/0` seul ne contient PAS l'IPv6 (finding Codex audit max).
function isDenyAll(v: string): boolean {
  return /(^|[\s=])any($|\s)/.test(v) || (v.includes("0.0.0.0/0") && v.includes("::/0"));
}
// Un allow-all (n'importe quelle pile) ré-ouvre la sortie : Allow prime sur Deny chez
// systemd → containment KO si présent (audit Codex AVANT).
function hasAllowAll(v: string): boolean {
  return /(^|[\s=])any($|\s)/.test(v) || v.includes("0.0.0.0/0") || v.includes("::/0");
}

// Sonde l'infra réelle (fs + systemctl). Deps injectables pour test.
export function probeEgressInfra(deps: ProbeDeps = {}): EgressInfraProbe {
  const fileExists = deps.fileExists ?? existsSync;
  const systemctlShow = deps.systemctlShow ?? realSystemctlShow;
  const dropinPresent = fileExists(EGRESS_DROPIN_PATH);
  // Le containment RÉEL = deny-all PAR DÉFAUT sur les DEUX piles (`IPAddressDeny=any`,
  // que systemd peut afficher `any` OU `0.0.0.0/0 ::/0`), ET aucun allow-all qui le
  // ré-ouvrirait. Un deny restreint (`127.0.0.0/8`) ou un `0.0.0.0/0` seul (IPv6 ouvert)
  // ou un `IPAddressAllow` all-stack = NON containment → faux vert refusé (audit Codex).
  const out = systemctlShow();
  const denyVal = (out.match(/IPAddressDeny=(.*)/)?.[1] ?? "").trim();
  const allowVal = (out.match(/IPAddressAllow=(.*)/)?.[1] ?? "").trim();
  const ipDenyConfigured = isDenyAll(denyVal) && !hasAllowAll(allowVal);
  return { dropinPresent, ipDenyConfigured };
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
