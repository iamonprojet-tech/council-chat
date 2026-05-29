// PR-ROCKET v0.95.0 — Scanner PRs ouvertes (best-effort).
//
// Si `gh` CLI est disponible ET un repo gh est configuré, liste les PR
// ouvertes et émet un Signal par PR dont au moins un check est en échec.
// Best-effort : tout échec gh CLI silencieux (le daemon ne crash pas).

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Signal } from "../types.ts";

const execFileAsync = promisify(execFile);
const GH_TIMEOUT_MS = 15_000;

interface GhPrCheck {
  state?: string;
  conclusion?: string;
  name?: string;
}

interface GhPr {
  number: number;
  title: string;
  statusCheckRollup?: GhPrCheck[];
}

export async function scanPrs(repoCwd?: string): Promise<Signal[]> {
  try {
    const { stdout } = await execFileAsync(
      "gh",
      ["pr", "list", "--state", "open", "--json", "number,title,statusCheckRollup", "--limit", "20"],
      { cwd: repoCwd ?? process.cwd(), timeout: GH_TIMEOUT_MS },
    );
    const prs = JSON.parse(stdout) as GhPr[];
    const out: Signal[] = [];
    for (const pr of prs) {
      const checks = pr.statusCheckRollup ?? [];
      const failing = checks.filter(
        (c) => (c.state === "FAILURE" || c.conclusion === "failure"),
      );
      if (failing.length === 0) continue;
      const names = failing.map((c) => c.name ?? "?").slice(0, 3).join(", ");
      out.push({
        kind: "pr_check_failure",
        severity: "medium",
        summary: `PR #${pr.number} "${pr.title.slice(0, 60)}" : ${failing.length} check(s) en échec (${names})`,
        dedupKey: `pr_check:${pr.number}`,
        // Action proposée EXÉCUTABLE : recherche web sur les checks CI en échec
        // (souvent une erreur connue : tsc, lint, action tierce). tavily.search
        // = low-risk, no-confirm, live. Le résumé porte déjà le diagnostic.
        suggested_workflow: {
          goal: `Diagnostiquer les CI checks en échec de la PR #${pr.number}`,
          summary: `Recherche diagnostic CI : PR #${pr.number} (${names})`,
          steps: [
            {
              step: 1,
              tool_id: "tavily.search",
              args: {
                query: `GitHub Actions CI failure ${names} cause et fix`,
                max_results: 5,
              },
              depends_on: [],
            },
          ],
        },
      });
    }
    return out;
  } catch {
    // gh non installé, pas authentifié, ou pas de repo : best-effort silencieux.
    return [];
  }
}
