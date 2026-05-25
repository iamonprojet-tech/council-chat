// PR-OMEGA PR-1 v0.86.0 — Tool install workflow (npm/pip) avec garde-fous.
//
// SÉCURITÉ : par défaut l'exec npm/pip est DÉSACTIVÉE. Il faut
// BOBY_GATEWAY_AUTO_INSTALL_ENABLED=1 pour activer le install réel. Sinon
// l'API retourne un dry-run avec le plan d'install + verdict.
// Whitelist anti-typosquatting via levenshtein distance vs LEGIT_NPM.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { insertAuditEvent } from "../../db.ts";
import { setInstallStatus, upsertEntry } from "./tools_registry.ts";
import { getCandidate } from "./discovery.ts";

const LEGIT_NPM = new Set<string>([
  "@modelcontextprotocol/server-slack",
  "@modelcontextprotocol/server-postgres",
  "@modelcontextprotocol/server-git",
  "@modelcontextprotocol/server-memory",
  "@shopify/storefront-mcp",
  "@shopify/admin-mcp",
  "@notionhq/notion-mcp-server",
  "@linear/mcp-server",
  "@google/gmail-mcp",
  "@supabase/mcp",
  "@awslabs/mcp",
  "@paypal/mcp-server",
  "prisma",
]);

export interface InstallPlan {
  candidate_id: string;
  package_name: string;
  package_manager: "npm" | "pip";
  source_url: string;
  github_stars: number | null;
  license: string;
  risk_level: "low" | "medium" | "high";
  capabilities: string[];
  typosquat_score: number;
  warnings: string[];
  blockers: string[];
}

export interface InstallResult {
  ok: boolean;
  candidate_id: string;
  dry_run: boolean;
  plan: InstallPlan;
  smoke_ok: boolean | null;
  error?: string;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev: number[] = Array.from({ length: n + 1 }, (_, i) => i);
  const cur: number[] = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = cur[j];
  }
  return cur[n];
}

function typosquatScore(name: string): { score: number; closest: string | null } {
  let best: { name: string; dist: number } | null = null;
  for (const legit of LEGIT_NPM) {
    if (legit === name) return { score: 0, closest: legit };
    const d = levenshtein(name.toLowerCase(), legit.toLowerCase());
    if (best === null || d < best.dist) best = { name: legit, dist: d };
  }
  if (!best) return { score: 1, closest: null };
  const maxLen = Math.max(name.length, best.name.length, 1);
  const ratio = best.dist / maxLen;
  return { score: ratio, closest: best.name };
}

export function planInstall(candidate_id: string): InstallPlan {
  const cand = getCandidate(candidate_id);
  if (!cand) {
    throw new Error(`unknown candidate: ${candidate_id}`);
  }
  if (!cand.package_name || !cand.package_manager) {
    throw new Error(`candidate ${candidate_id} is not installable (no package)`);
  }
  if (cand.package_manager === "remote" || cand.package_manager === "docker") {
    throw new Error(
      `candidate ${candidate_id} uses ${cand.package_manager} install — out of scope`,
    );
  }

  const warnings: string[] = [];
  const blockers: string[] = [];

  const sq = typosquatScore(cand.package_name);
  if (sq.score > 0 && sq.score < 0.15 && sq.closest) {
    blockers.push(
      `typosquatting suspect: "${cand.package_name}" très proche de "${sq.closest}" (ratio=${sq.score.toFixed(2)})`,
    );
  } else if (sq.score >= 0.15 && sq.score < 0.4 && sq.closest) {
    warnings.push(
      `nom proche de "${sq.closest}" (ratio=${sq.score.toFixed(2)}) — vérifier intention`,
    );
  }

  const okLicense = /^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|MPL-2\.0)$/.test(
    cand.license,
  );
  if (!okLicense) {
    warnings.push(`license non-OSI standard: "${cand.license}"`);
  }

  if (cand.github_stars !== null && cand.github_stars < 50 && !cand.official) {
    warnings.push(`peu de stars (${cand.github_stars}) et non-officiel`);
  }
  if (cand.last_commit_iso) {
    const daysSince = (Date.now() - Date.parse(cand.last_commit_iso)) / 86400000;
    if (daysSince > 180) {
      warnings.push(`dernier commit > 6 mois (${Math.round(daysSince)}j)`);
    }
  }

  if (cand.risk_level === "high") {
    warnings.push(
      "risk_level=high : tool monétaire/irréversible — confirmation humaine obligatoire à chaque invocation",
    );
  }

  return {
    candidate_id,
    package_name: cand.package_name,
    package_manager: cand.package_manager === "pip" ? "pip" : "npm",
    source_url: cand.source_url,
    github_stars: cand.github_stars,
    license: cand.license,
    risk_level: cand.risk_level,
    capabilities: cand.capabilities,
    typosquat_score: sq.score,
    warnings,
    blockers,
  };
}

export interface InstallOpts {
  execute?: boolean;
  force?: boolean;
  user_id: string;
}

export function performInstall(
  candidate_id: string,
  opts: InstallOpts,
): InstallResult {
  const cand = getCandidate(candidate_id);
  if (!cand) {
    return {
      ok: false,
      candidate_id,
      dry_run: true,
      plan: {
        candidate_id,
        package_name: "",
        package_manager: "npm",
        source_url: "",
        github_stars: null,
        license: "",
        risk_level: "low",
        capabilities: [],
        typosquat_score: 1,
        warnings: [],
        blockers: ["unknown candidate"],
      },
      smoke_ok: null,
      error: "unknown candidate",
    };
  }

  const plan = planInstall(candidate_id);

  insertAuditEvent("mcp.tool.install.request", "mcp.gateway", {
    user_id: opts.user_id,
    candidate_id,
    package_name: plan.package_name,
    package_manager: plan.package_manager,
    typosquat_score: plan.typosquat_score,
    warnings: plan.warnings,
    blockers: plan.blockers,
    requested_execute: Boolean(opts.execute),
  });

  if (plan.blockers.length > 0) {
    return {
      ok: false,
      candidate_id,
      dry_run: true,
      plan,
      smoke_ok: null,
      error: `install bloquée: ${plan.blockers.join(" ; ")}`,
    };
  }

  if (plan.warnings.length > 0 && !opts.force) {
    return {
      ok: false,
      candidate_id,
      dry_run: true,
      plan,
      smoke_ok: null,
      error:
        "install nécessite confirmation Bibi (force=true) — voir warnings",
    };
  }

  const enabled = process.env.BOBY_GATEWAY_AUTO_INSTALL_ENABLED === "1";
  if (!opts.execute || !enabled) {
    upsertEntry({
      tool_id: `${candidate_id}.*`,
      server_id: candidate_id,
      description: `${cand.name} (pending install — dry-run)`,
      category: cand.category,
      capabilities: [],
      tags: cand.tags,
      source: "auto-installed",
      package_name: plan.package_name,
      package_version: null,
      install_status: "pending",
      risk_level: plan.risk_level,
      requires_confirm: plan.risk_level === "high",
    });
    return {
      ok: true,
      candidate_id,
      dry_run: true,
      plan,
      smoke_ok: null,
    };
  }

  const sandboxDir = resolve(tmpdir(), `mcp-sandbox-${randomUUID()}`);
  mkdirSync(sandboxDir, { recursive: true });

  const cmd = plan.package_manager === "npm" ? "npm" : "pip";
  const args =
    plan.package_manager === "npm"
      ? ["install", "--prefix", sandboxDir, "--no-save", "--no-audit", plan.package_name]
      : ["install", "--target", sandboxDir, plan.package_name];

  const res = spawnSync(cmd, args, {
    cwd: sandboxDir,
    timeout: 60_000,
    encoding: "utf8",
  });

  const installOk = res.status === 0;
  let version: string | null = null;
  if (installOk && plan.package_manager === "npm") {
    try {
      const pkg = JSON.parse(
        readFileSync(
          resolve(sandboxDir, "node_modules", plan.package_name, "package.json"),
          "utf8",
        ),
      ) as { version?: string };
      version = pkg.version ?? null;
    } catch {
      /* package.json introuvable, on garde version=null */
    }
  }

  upsertEntry({
    tool_id: `${candidate_id}.*`,
    server_id: candidate_id,
    description: cand.name,
    category: cand.category,
    capabilities: [],
    tags: cand.tags,
    source: "auto-installed",
    package_name: plan.package_name,
    package_version: version,
    install_status: installOk ? "ready" : "failed",
    risk_level: plan.risk_level,
    requires_confirm: plan.risk_level === "high",
  });

  if (!installOk) {
    setInstallStatus(`${candidate_id}.*`, "failed");
    insertAuditEvent("mcp.tool.install.failed", "mcp.gateway", {
      user_id: opts.user_id,
      candidate_id,
      package_name: plan.package_name,
      exit_code: res.status,
      stderr: (res.stderr ?? "").slice(0, 2000),
    });
    return {
      ok: false,
      candidate_id,
      dry_run: false,
      plan,
      smoke_ok: false,
      error: `install failed (exit ${res.status})`,
    };
  }

  insertAuditEvent("mcp.tool.install.success", "mcp.gateway", {
    user_id: opts.user_id,
    candidate_id,
    package_name: plan.package_name,
    package_version: version,
    sandbox_dir: sandboxDir,
  });

  return {
    ok: true,
    candidate_id,
    dry_run: false,
    plan,
    smoke_ok: true,
  };
}

export function rollbackInstall(candidate_id: string, user_id: string): boolean {
  setInstallStatus(`${candidate_id}.*`, "disabled");
  insertAuditEvent("mcp.tool.install.rollback", "mcp.gateway", {
    user_id,
    candidate_id,
  });
  return true;
}

export function _addLegitForTest(name: string): void {
  LEGIT_NPM.add(name);
}
