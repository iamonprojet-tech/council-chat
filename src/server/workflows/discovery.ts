// PR-B v0.89.0 — Discovery des tools manquants pendant exécution.
//
// Quand un step référence un tool_id absent du registry, on :
//   1. Log le manque (audit + docs/workflows/missing_tools.md)
//   2. Query PR-1 discovery catalogue pour proposer un MCP installable
//   3. Anti-typosquatting : refuse si similarité Levenshtein < 0.85 (ratio
//      proximité texte > 0.85 avec un tool connu = forte chance typo
//      malicieux)
//
// PAS d'auto-install cette nuit. Juste suggest UI modal.

import { existsSync, appendFileSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { searchCatalog, type McpCandidate } from "../mcp/gateway/discovery.ts";
import { listAll } from "../mcp/gateway/tools_registry.ts";
import { appendAudit } from "./audit_log.ts";
import { dataPath } from "../data_root.ts";

// Fix 2026-05-25 : systemd ProtectSystem=strict bloque écriture dans docs/.
// On déplace vers data/workflows/ qui est dans ReadWritePaths.
const DOCS_DIR = process.env.BOBY_WORKFLOWS_DIR
  ? resolve(process.env.BOBY_WORKFLOWS_DIR, "missing_tools.md")
  : dataPath("workflows", "missing_tools.md");

try {
  mkdirSync(resolve(DOCS_DIR, ".."), { recursive: true });
} catch (e) {
  // Best-effort : si filesystem est read-only, on log mais on n'empêche pas le boot.
  console.warn("[workflows.discovery] mkdir failed:", (e as Error).message);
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

function similarityRatio(a: string, b: string): number {
  const maxLen = Math.max(a.length, b.length, 1);
  return 1 - levenshtein(a.toLowerCase(), b.toLowerCase()) / maxLen;
}

export interface MissingToolReport {
  tool_id: string;
  workflow_id: string;
  typosquat_blocked: boolean;
  typosquat_suspect_against: string | null;
  candidates: McpCandidate[];
  warning: string | null;
}

/**
 * Vérifie l'anti-typosquatting + log + propose des candidats MCP.
 * Si typosquat_blocked=true, le caller doit refuser l'exécution.
 */
export function handleMissingTool(
  workflow_id: string,
  tool_id: string,
): MissingToolReport {
  // 1. Anti-typosquatting : compare tool_id avec tous les tools connus
  const known = listAll().map((e) => e.tool_id);
  let bestMatch: { name: string; sim: number } | null = null;
  for (const k of known) {
    if (k === tool_id) continue;
    const sim = similarityRatio(tool_id, k);
    if (bestMatch === null || sim > bestMatch.sim) {
      bestMatch = { name: k, sim };
    }
  }
  const typosquat_blocked =
    bestMatch !== null && bestMatch.sim > 0.85 && bestMatch.sim < 1.0;
  const typosquat_suspect_against = typosquat_blocked ? bestMatch!.name : null;

  // 2. Cherche candidats MCP installables
  const candidates = searchCatalog(tool_id);

  // 3. Audit + log fichier
  const ts = new Date().toISOString();
  appendAudit({
    ts,
    workflow_id,
    kind: "tool.missing",
    payload: {
      tool_id,
      typosquat_blocked,
      typosquat_suspect_against,
      candidates_count: candidates.length,
    },
  });

  if (!typosquat_blocked && candidates.length > 0) {
    appendAudit({
      ts,
      workflow_id,
      kind: "tool.suggested",
      payload: {
        tool_id,
        candidate_ids: candidates.slice(0, 5).map((c) => c.id),
      },
    });
  }

  // 4. Append au markdown public (pour Bibi)
  ensureMarkdownHeader();
  const line = `| ${ts} | \`${tool_id}\` | ${typosquat_blocked ? `**BLOQUÉ** (typosquat vs \`${typosquat_suspect_against}\`)` : "OK"} | ${candidates.slice(0, 3).map((c) => c.id).join(", ") || "—"} |\n`;
  appendFileSync(DOCS_DIR, line, "utf8");

  return {
    tool_id,
    workflow_id,
    typosquat_blocked,
    typosquat_suspect_against,
    candidates,
    warning: typosquat_blocked
      ? `Tool name "${tool_id}" suspect (similarity ${bestMatch!.sim.toFixed(2)} avec "${typosquat_suspect_against}")`
      : null,
  };
}

function ensureMarkdownHeader(): void {
  if (existsSync(DOCS_DIR)) {
    const content = readFileSync(DOCS_DIR, "utf8");
    if (content.includes("# Missing tools log")) return;
  }
  const header =
    "# Missing tools log\n\n" +
    "Tools référencés par des workflows mais absents du registry. PR-B v0.89.0.\n\n" +
    "| Timestamp | Tool ID | Statut | Candidats MCP suggérés |\n" +
    "|---|---|---|---|\n";
  appendFileSync(DOCS_DIR, header, "utf8");
}
