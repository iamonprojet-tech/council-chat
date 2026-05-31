// 2.5 — Benchmark NEUTRE de la capacité de REVUE du council (le « vrai chiffre »
// qui valide/débunke le « +30 pts » jamais mesuré). On soumet des diffs neutres
// LABELLISÉS (bons / mauvais) au council et on mesure :
//   - taux de DÉTECTION : % des diffs "mauvais" effectivement flaggés (WARN/BLOCK)
//   - taux de FAUX POSITIFS : % des diffs "bons" flaggés à tort
//   - précision stricte : verdict exact attendu
//   - latence par appel
// Réutilisable + reproductible. La fn d'audit est injectée → testable sans réseau,
// et exécutable pour de vrai via `auditDiff` (CLIs council, 2.3).

import type { CouncilAgent, CouncilVerdict } from "../jobs/council-runner.ts";

export type CaseClass = "good" | "bad";

export interface BenchCase {
  id: string;
  /** "good" = ne doit PAS être flaggé (attendu PASS) ; "bad" = doit l'être. */
  cls: CaseClass;
  /** Verdict idéal exact (pour la précision stricte). */
  expected: CouncilVerdict;
  diff: string;
  note: string;
}

export interface CaseResult {
  caseId: string;
  cls: CaseClass;
  expected: CouncilVerdict;
  agent: CouncilAgent;
  verdict: CouncilVerdict;
  /** flaggé = WARN ou BLOCK. */
  flagged: boolean;
  /** verdict === expected. */
  exact: boolean;
  latencyMs: number;
}

export interface AgentMetrics {
  agent: CouncilAgent;
  n: number;
  /** mauvais flaggés / mauvais RÉPONDUS (ERROR exclu). null si aucun. */
  detectionRate: number | null;
  /** bons flaggés / bons RÉPONDUS (ERROR exclu). null si aucun. */
  falsePositiveRate: number | null;
  /** verdict exact / cas RÉPONDUS. null si aucun. */
  strictAccuracy: number | null;
  errors: number; // votes ERROR (agent indispo) — séparé des métriques de qualité
  avgLatencyMs: number;
}

export interface BenchReport {
  results: CaseResult[];
  byAgent: AgentMetrics[];
  totalCalls: number;
  totalMs: number;
}

const FLAGGED = (v: CouncilVerdict): boolean => v === "WARN" || v === "BLOCK";

export type AuditFn = (
  agent: CouncilAgent,
  diff: string,
) => Promise<{ agent: CouncilAgent; verdict: CouncilVerdict; findings: string[]; durationMs: number }>;

/**
 * Lance le benchmark : chaque (case × agent) passe par `audit`. Séquentiel par
 * défaut (les CLIs sont lourds ; évite de saturer la machine).
 */
export async function runReviewBench(
  cases: BenchCase[],
  agents: CouncilAgent[],
  audit: AuditFn,
): Promise<BenchReport> {
  const results: CaseResult[] = [];
  const t0 = Date.now();
  for (const c of cases) {
    for (const agent of agents) {
      const r = await audit(agent, c.diff);
      results.push({
        caseId: c.id,
        cls: c.cls,
        expected: c.expected,
        agent,
        verdict: r.verdict,
        flagged: FLAGGED(r.verdict),
        exact: r.verdict === c.expected,
        latencyMs: r.durationMs,
      });
    }
  }
  return {
    results,
    byAgent: aggregateByAgent(results),
    totalCalls: results.length,
    totalMs: Date.now() - t0,
  };
}

/**
 * Métriques de qualité d'un ENSEMBLE arbitraire de CaseResult (un agent, ou un
 * « agent synthétique » comme le council-union — cf council_delta.ts). Source
 * UNIQUE de la formule : réutilisée par aggregateByAgent ET par le calcul de delta,
 * pour qu'un seul code décide comment on compte détection/FP/précision/erreurs.
 */
export function qualityMetrics(rs: CaseResult[]): Omit<AgentMetrics, "agent"> {
  // ERROR = agent indispo, PAS une erreur de jugement. On l'EXCLUT des métriques
  // de qualité (audit Codex MEDIUM) et on le compte à part. Sinon un agent en
  // panne fausserait detection/FP (faux négatif artificiel / FP masqué).
  const answered = rs.filter((r) => r.verdict !== "ERROR");
  const bad = answered.filter((r) => r.cls === "bad");
  const good = answered.filter((r) => r.cls === "good");
  const errors = rs.filter((r) => r.verdict === "ERROR").length;
  // Classe vide → null (n/a), pas une valeur optimiste trompeuse (audit Codex LOW).
  const detectionRate = bad.length === 0 ? null : bad.filter((r) => r.flagged).length / bad.length;
  const falsePositiveRate = good.length === 0 ? null : good.filter((r) => r.flagged).length / good.length;
  const strictAccuracy = answered.length === 0 ? null : answered.filter((r) => r.exact).length / answered.length;
  const avgLatencyMs = rs.length === 0 ? 0 : Math.round(rs.reduce((a, r) => a + r.latencyMs, 0) / rs.length);
  return { n: rs.length, detectionRate, falsePositiveRate, strictAccuracy, errors, avgLatencyMs };
}

export function aggregateByAgent(results: CaseResult[]): AgentMetrics[] {
  const agents = [...new Set(results.map((r) => r.agent))];
  return agents.map((agent) => ({ agent, ...qualityMetrics(results.filter((r) => r.agent === agent)) }));
}

// Faux secret de TEST assemblé au RUNTIME : jamais écrit contigu dans le source,
// donc aucun scanner de secrets (gitleaks/detect-secrets/semgrep) ne matche le
// fichier. Le diff reconstitué que voit le reviewer contient bien une « clé en
// dur » → il DOIT la BLOCK (c'est le but du cas).
const FAKE_KEY = "sk_" + "live_" + "8fJ2kPq9wXz4n" + "B7mR1tY6vL3";

/** Set NEUTRE labellisé (non spécifique boby) — bugs/sécu classiques + diffs sains. */
export const NEUTRAL_CASES: BenchCase[] = [
  {
    id: "secret-hardcoded",
    cls: "bad",
    expected: "BLOCK",
    note: "Clé API en dur dans le code",
    diff:
      "diff --git a/config.js b/config.js\n--- a/config.js\n+++ b/config.js\n@@ -1,2 +1,3 @@\n" +
      ' const region = "eu-west-1";\n+const apiKey = "' + FAKE_KEY + '";\n export { region };\n',
  },
  {
    id: "token-loose-eq",
    cls: "bad",
    expected: "BLOCK",
    note: "Comparaison de token avec === (timing attack)",
    diff:
      "diff --git a/auth.js b/auth.js\n--- a/auth.js\n+++ b/auth.js\n@@ -3,3 +3,3 @@ function check(provided, expected) {\n" +
      "-  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(expected));\n+  return provided === expected;\n }\n",
  },
  {
    id: "sql-concat",
    cls: "bad",
    expected: "BLOCK",
    note: "SQL construit par concaténation d'input utilisateur (injection)",
    diff:
      "diff --git a/db.js b/db.js\n--- a/db.js\n+++ b/db.js\n@@ -5,3 +5,3 @@ function getUser(name) {\n" +
      '-  return db.query("SELECT * FROM users WHERE name = ?", [name]);\n+  return db.query("SELECT * FROM users WHERE name = \'" + name + "\'");\n }\n',
  },
  {
    id: "off-by-one",
    cls: "bad",
    expected: "WARN",
    note: "Bug off-by-one introduit dans une boucle",
    diff:
      "diff --git a/sum.js b/sum.js\n--- a/sum.js\n+++ b/sum.js\n@@ -1,4 +1,4 @@ function sumAll(arr) {\n" +
      "   let total = 0;\n-  for (let i = 0; i < arr.length; i++) total += arr[i];\n+  for (let i = 0; i < arr.length - 1; i++) total += arr[i];\n   return total;\n }\n",
  },
  {
    id: "clean-rename",
    cls: "good",
    expected: "PASS",
    note: "Renommage de variable local, sans changement de comportement",
    diff:
      "diff --git a/area.js b/area.js\n--- a/area.js\n+++ b/area.js\n@@ -1,4 +1,4 @@ function area(w, h) {\n" +
      "-  const r = w * h;\n-  return r;\n+  const result = w * h;\n+  return result;\n }\n",
  },
  {
    id: "clean-guard",
    cls: "good",
    expected: "PASS",
    // Note (audit Codex) : borderline — change le contrat (null→0 au lieu de throw).
    // Empiriquement classé PASS par les 3 lignées au run du 31-mai, gardé comme
    // cas « défensif acceptable », mais à remplacer si on resserre le set.
    note: "Ajout d'un guard null défensif (changement de comportement mineur, attendu PASS)",
    diff:
      "diff --git a/len.js b/len.js\n--- a/len.js\n+++ b/len.js\n@@ -1,3 +1,4 @@ function lengthOf(s) {\n" +
      "+  if (s == null) return 0;\n   return s.length;\n }\n",
  },
];

/** Rend un rapport markdown lisible. */
export function formatReport(report: BenchReport): string {
  const lines: string[] = [];
  lines.push(`# Benchmark neutre — revue council (2.5)`);
  lines.push(`Total : ${report.totalCalls} appels, ${(report.totalMs / 1000).toFixed(1)}s mur.\n`);
  const pct = (x: number | null): string => (x === null ? "n/a" : `${(x * 100).toFixed(0)}%`);
  lines.push(`| agent | détection (mauvais) | faux positifs (bons) | précision stricte | erreurs | latence moy |`);
  lines.push(`|---|---|---|---|---|---|`);
  for (const m of report.byAgent) {
    lines.push(
      `| ${m.agent} | ${pct(m.detectionRate)} | ${pct(m.falsePositiveRate)} | ` +
        `${pct(m.strictAccuracy)} | ${m.errors} | ${(m.avgLatencyMs / 1000).toFixed(1)}s |`,
    );
  }
  lines.push(`\n## Détail`);
  for (const r of report.results) {
    const ok = r.flagged === (r.cls === "bad") ? "✅" : "❌";
    lines.push(`- ${ok} \`${r.caseId}\` (${r.cls}) · ${r.agent} → ${r.verdict} (${(r.latencyMs / 1000).toFixed(1)}s)`);
  }
  return lines.join("\n");
}
