// PR-OMEGA PR-1 v0.86.0 — Identity / policy-scoped access (TrueFoundry pattern).
//
// Décide si un agent caller (identifié par {user_id, agent_id, workspace})
// peut voir et invoquer un tool donné. C'est le "DMZ for Tools" du brief :
// les agents ne voient que ce qui est explicitement autorisé pour leur
// identité et leur workspace.
//
// MVP mono-tenant (Bibi only) : user_id="bibi" donne accès à tout par
// défaut, sauf si le tool est marqué `disabled` ou si l'agent caller est
// dans la liste de denylist par tool. Cette structure est prête pour
// multi-tenant.

import { db } from "../../db.ts";
import { getEntry, type ToolRegistryEntry } from "./tools_registry.ts";

export interface AgentIdentity {
  user_id: string;
  agent_id: string;
  workspace?: string;
}

export interface PolicyDecision {
  allow: boolean;
  reason: string;
  requires_confirm: boolean;
}

const AGENT_HARD_DENY = new Set<string>([]);

export function filterVisibleTools(
  identity: AgentIdentity,
  entries: ToolRegistryEntry[],
): ToolRegistryEntry[] {
  return entries.filter((e) => isVisibleForIdentity(identity, e));
}

/**
 * Frontière unique « visible ET appelable ».
 *
 * Elle porte à elle seule la garantie que l'outil est réellement installé : un
 * statut autre que `ready` — y compris une valeur future encore inconnue — est
 * refusé ici (fail-closed). Les appelants qui franchissent cette frontière n'ont
 * donc plus à revérifier le statut d'installation en aval.
 */
export function isVisibleForIdentity(
  identity: AgentIdentity,
  entry: ToolRegistryEntry,
): boolean {
  if (entry.install_status !== "ready") return false;
  return identity.user_id === "bibi";
}

export function policyVerdict(
  identity: AgentIdentity,
  tool_id: string,
): PolicyDecision {
  const entry = getEntry(tool_id);
  if (!entry) {
    return { allow: false, reason: "tool not in registry", requires_confirm: false };
  }
  if (!isVisibleForIdentity(identity, entry)) {
    return { allow: false, reason: "not visible for identity", requires_confirm: false };
  }
  if (AGENT_HARD_DENY.has(tool_id) && identity.agent_id !== "human") {
    return {
      allow: false,
      reason: "hard-deny for non-human agents (human confirmation required via UI)",
      requires_confirm: true,
    };
  }
  if (entry.requires_confirm) {
    return {
      allow: true,
      reason: "ok (confirmation required)",
      requires_confirm: true,
    };
  }
  return { allow: true, reason: "ok", requires_confirm: false };
}

const rateWindow = new Map<string, number[]>();

export function checkRateLimit(
  user_id: string,
  tool_id: string,
  max_per_minute = 60,
): { allow: boolean; calls_in_window: number } {
  const now = Date.now();
  const winStart = now - 60_000;
  const key = `${user_id}::${tool_id}`;
  const arr = rateWindow.get(key) ?? [];
  const fresh = arr.filter((t) => t > winStart);
  fresh.push(now);
  rateWindow.set(key, fresh);
  return {
    allow: fresh.length <= max_per_minute,
    calls_in_window: fresh.length,
  };
}

export function _resetRateLimitForTest(): void {
  rateWindow.clear();
}

export interface GatewayPolicy {
  default_allow_for_bibi: boolean;
  hard_deny_tools: string[];
  max_per_minute_default: number;
}

const DEFAULT_POLICY: GatewayPolicy = {
  default_allow_for_bibi: true,
  hard_deny_tools: [],
  max_per_minute_default: 60,
};

export function getPolicy(): GatewayPolicy {
  const row = db.prepare("SELECT value FROM settings WHERE key=?").get(
    "gateway.policy",
  ) as { value?: string } | undefined;
  if (!row?.value) return DEFAULT_POLICY;
  try {
    const v = JSON.parse(row.value) as Partial<GatewayPolicy>;
    return {
      default_allow_for_bibi:
        typeof v.default_allow_for_bibi === "boolean"
          ? v.default_allow_for_bibi
          : DEFAULT_POLICY.default_allow_for_bibi,
      hard_deny_tools: Array.isArray(v.hard_deny_tools)
        ? v.hard_deny_tools.filter((x) => typeof x === "string")
        : DEFAULT_POLICY.hard_deny_tools,
      max_per_minute_default:
        typeof v.max_per_minute_default === "number"
          ? v.max_per_minute_default
          : DEFAULT_POLICY.max_per_minute_default,
    };
  } catch {
    return DEFAULT_POLICY;
  }
}

export function setPolicy(policy: GatewayPolicy): void {
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(
    "gateway.policy",
    JSON.stringify(policy),
  );
}
