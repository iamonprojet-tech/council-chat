// PR-OMEGA PR-1 v0.86.0 — Tools registry persistant + keyword search.
//
// Stocke en SQLite tools_registry le catalogue de tous les tools exposés via
// la gateway (built-in adapters + tools auto-installés à venir).
//
// Search : keyword search basique (LIKE) + scoring par tags/category match.
// FAISS / vector search peuvent être branchés en PR ultérieure si besoin.
// Pour 200-500 tools le LIKE en mémoire reste OK.

import { randomUUID } from "node:crypto";
import { db } from "../../db.ts";

export type ToolCategory =
  | "dev"
  | "business"
  | "media"
  | "comms"
  | "data"
  | "infra"
  | "search"
  | "automation";

export type ToolCapability =
  | "monetary"
  | "irreversible"
  | "external_write"
  | "external_read"
  | "credential_required"
  | "rate_limited"
  // Spec 025 §5.1 : dépose une proposition au courtier, sans effet externe ; refusée au palier constrained (007).
  | "effect_proposal";

export type RiskLevel = "low" | "medium" | "high";

export type ToolSource = "builtin" | "auto-installed" | "manual";

export type InstallStatus = "ready" | "pending" | "failed" | "disabled";

export interface ToolRegistryEntry {
  tool_id: string;
  server_id: string;
  description: string;
  required_scopes: string[];
  category: ToolCategory;
  capabilities: ToolCapability[];
  tags: string[];
  source: ToolSource;
  package_name: string | null;
  package_version: string | null;
  install_status: InstallStatus;
  risk_level: RiskLevel;
  requires_confirm: boolean;
  last_seen: string;
  created_at: string;
}

export interface UpsertEntryInput {
  tool_id: string;
  server_id: string;
  description: string;
  required_scopes?: string[];
  category?: ToolCategory;
  capabilities?: ToolCapability[];
  tags?: string[];
  source?: ToolSource;
  package_name?: string | null;
  package_version?: string | null;
  install_status?: InstallStatus;
  risk_level?: RiskLevel;
  requires_confirm?: boolean;
}

const FORCED_DEV_TOOL_POLICY: Record<string, {
  risk_level: RiskLevel;
  capabilities: ToolCapability[];
}> = {
  "git.commit": { risk_level: "high", capabilities: ["irreversible", "external_write"] },
  "gh.create_pr": { risk_level: "high", capabilities: ["external_write", "credential_required"] },
  "npm.test": { risk_level: "high", capabilities: ["external_write", "irreversible"] },
  // PR-PROJECTS v0.96 — extensions gh + nouveau higgsfield
  "gh.issue": { risk_level: "high", capabilities: ["external_write", "credential_required"] },
  "gh.merge_pr": { risk_level: "high", capabilities: ["irreversible", "external_write", "credential_required"] },
  "gh.release_create": { risk_level: "high", capabilities: ["external_write", "credential_required", "irreversible"] },
  "higgsfield.generate_video": { risk_level: "medium", capabilities: ["external_write", "credential_required", "monetary"] },
  // v0.97 — Browser Agent Stagehand (ToS-safe, fresh session cloud)
  "browser.semantic_action": { risk_level: "high", capabilities: ["external_write", "credential_required", "monetary"] },
};

interface DbRow {
  tool_id: string;
  server_id: string;
  description: string;
  required_scopes: string;
  category: string;
  capabilities: string;
  tags: string;
  source: string;
  package_name: string | null;
  package_version: string | null;
  install_status: string;
  risk_level: string;
  requires_confirm: number;
  last_seen: string;
  created_at: string;
}

const CATEGORIES: ToolCategory[] = [
  "dev",
  "business",
  "media",
  "comms",
  "data",
  "infra",
  "search",
  "automation",
];

const CAPABILITIES_SET = new Set<ToolCapability>([
  "monetary",
  "irreversible",
  "external_write",
  "external_read",
  "credential_required",
  "rate_limited",
  "effect_proposal",
]);

function asCategory(c: string): ToolCategory {
  return CATEGORIES.includes(c as ToolCategory) ? (c as ToolCategory) : "dev";
}

function asCapabilities(s: string): ToolCapability[] {
  try {
    const v = JSON.parse(s);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is ToolCapability =>
      typeof x === "string" && CAPABILITIES_SET.has(x as ToolCapability),
    );
  } catch {
    return [];
  }
}

function asStringArray(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function asRiskLevel(s: string): RiskLevel {
  return s === "high" || s === "medium" ? s : "low";
}

function asSource(s: string): ToolSource {
  return s === "auto-installed" || s === "manual" ? (s as ToolSource) : "builtin";
}

function asInstallStatus(s: string): InstallStatus {
  return s === "pending" || s === "failed" || s === "disabled"
    ? (s as InstallStatus)
    : "ready";
}

function rowToEntry(r: DbRow): ToolRegistryEntry {
  return {
    tool_id: r.tool_id,
    server_id: r.server_id,
    description: r.description,
    required_scopes: asStringArray(r.required_scopes),
    category: asCategory(r.category),
    capabilities: asCapabilities(r.capabilities),
    tags: asStringArray(r.tags),
    source: asSource(r.source),
    package_name: r.package_name,
    package_version: r.package_version,
    install_status: asInstallStatus(r.install_status),
    risk_level: asRiskLevel(r.risk_level),
    requires_confirm: r.requires_confirm === 1,
    last_seen: r.last_seen,
    created_at: r.created_at,
  };
}

export function upsertEntry(input: UpsertEntryInput): ToolRegistryEntry {
  const now = new Date().toISOString();
  const existing = db
    .prepare("SELECT created_at, requires_confirm FROM tools_registry WHERE tool_id = ?")
    .get(input.tool_id) as { created_at?: string; requires_confirm?: number } | undefined;

  const created_at = existing?.created_at ?? now;
  const forcedPolicy = FORCED_DEV_TOOL_POLICY[input.tool_id];
  const capabilities = Array.from(new Set([
    ...(input.capabilities ?? []),
    ...(forcedPolicy?.capabilities ?? []),
  ]));
  // Priorité : forcedPolicy > input explicite > existing > calcul depuis capabilities.
  // Hardening 28-mai — input.requires_confirm PRIME sur existing pour permettre
  // PER_TOOL_REQUIRES_CONFIRM/PER_TOOL_RISK_OVERRIDE de flipper les valeurs au
  // boot après changement de code (sinon UI override Bibi écrase le PER_TOOL).
  // En pratique : forcedPolicy reste prioritaire, donc les overrides UI passent
  // par ce chemin si stockés dans FORCED_DEV_TOOL_POLICY.
  const requires_confirm =
    forcedPolicy
      ? true
      : input.requires_confirm !== undefined
      ? input.requires_confirm
      : existing !== undefined
      ? existing.requires_confirm === 1
      : capabilities.includes("monetary") || capabilities.includes("irreversible");
  const risk_level = forcedPolicy?.risk_level ?? input.risk_level ?? "low";

  db.prepare(
    `INSERT INTO tools_registry
       (tool_id, server_id, description, required_scopes, category, capabilities, tags,
        source, package_name, package_version, install_status, risk_level, requires_confirm,
        last_seen, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(tool_id) DO UPDATE SET
       server_id        = excluded.server_id,
       description      = excluded.description,
       required_scopes  = excluded.required_scopes,
       category         = excluded.category,
       capabilities     = excluded.capabilities,
       tags             = excluded.tags,
       source           = excluded.source,
       package_name     = excluded.package_name,
       package_version  = excluded.package_version,
       install_status   = excluded.install_status,
       risk_level       = excluded.risk_level,
       requires_confirm = excluded.requires_confirm,
       last_seen        = excluded.last_seen`,
  ).run(
    input.tool_id,
    input.server_id,
    input.description,
    JSON.stringify(input.required_scopes ?? []),
    input.category ?? "dev",
    JSON.stringify(capabilities),
    JSON.stringify(input.tags ?? []),
    input.source ?? "builtin",
    input.package_name ?? null,
    input.package_version ?? null,
    input.install_status ?? "ready",
    risk_level,
    requires_confirm ? 1 : 0,
    now,
    created_at,
  );

  const row = db
    .prepare("SELECT * FROM tools_registry WHERE tool_id = ?")
    .get(input.tool_id) as unknown as DbRow;
  return rowToEntry(row);
}

export function getEntry(tool_id: string): ToolRegistryEntry | null {
  const row = db
    .prepare("SELECT * FROM tools_registry WHERE tool_id = ?")
    .get(tool_id) as unknown as DbRow | undefined;
  return row ? rowToEntry(row) : null;
}

export function listAll(): ToolRegistryEntry[] {
  const rows = db
    .prepare("SELECT * FROM tools_registry ORDER BY category, tool_id")
    .all() as unknown as DbRow[];
  return rows.map(rowToEntry);
}

export interface SearchFilters {
  query?: string;
  category?: ToolCategory;
  source?: ToolSource;
  install_status?: InstallStatus;
  max_risk?: RiskLevel;
}

const RISK_RANK: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2 };

export interface ScoredEntry {
  entry: ToolRegistryEntry;
  score: number;
}

/** Search keyword (LIKE) sur description+tool_id+tags+server_id+category. */
export function searchEntries(filters: SearchFilters): ScoredEntry[] {
  const rows = filters.category
    ? (db
        .prepare("SELECT * FROM tools_registry WHERE category=? ORDER BY tool_id")
        .all(filters.category) as unknown as DbRow[])
    : (db.prepare("SELECT * FROM tools_registry ORDER BY tool_id").all() as unknown as DbRow[]);

  const candidates = rows.map(rowToEntry).filter((e) => {
    if (filters.source && e.source !== filters.source) return false;
    if (filters.install_status && e.install_status !== filters.install_status) return false;
    if (filters.max_risk && RISK_RANK[e.risk_level] > RISK_RANK[filters.max_risk]) return false;
    return true;
  });

  if (!filters.query || filters.query.trim().length === 0) {
    return candidates.map((entry) => ({ entry, score: 1 }));
  }

  const tokens = filters.query
    .toLowerCase()
    .split(/[\s,/.]+/)
    .filter((t) => t.length > 1);
  if (tokens.length === 0) return candidates.map((entry) => ({ entry, score: 1 }));

  return candidates
    .map((entry) => {
      const tid = entry.tool_id.toLowerCase();
      const desc = entry.description.toLowerCase();
      const tags = entry.tags.map((t) => t.toLowerCase());
      const srv = entry.server_id.toLowerCase();
      const cat = entry.category.toLowerCase();
      let score = 0;
      for (const tok of tokens) {
        if (tid.includes(tok)) score += 3;
        if (desc.includes(tok)) score += 1;
        if (tags.some((t) => t.includes(tok))) score += 2;
        if (srv.includes(tok)) score += 1;
        if (cat.includes(tok)) score += 1;
      }
      return { entry, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

export function deleteEntry(tool_id: string): boolean {
  const r = db.prepare("DELETE FROM tools_registry WHERE tool_id=?").run(tool_id);
  return r.changes > 0;
}

export function setInstallStatus(tool_id: string, status: InstallStatus): void {
  db.prepare("UPDATE tools_registry SET install_status=?, last_seen=? WHERE tool_id=?").run(
    status,
    new Date().toISOString(),
    tool_id,
  );
}

export function _resetForTest(): void {
  db.exec("DELETE FROM tools_registry");
}

export function makeId(): string {
  return randomUUID();
}
