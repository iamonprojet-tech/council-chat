// 2.5 — Runner du benchmark neutre de revue council (vrai run, CLIs réels).
// Usage : node scripts/neutral_bench.mjs [claude,gemini,codex,kimi]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-bench-")), "b.sqlite");
process.env.BOBY_LOG_DIR = "/tmp";

const { auditDiff } = await import("../src/server/jobs/council-runner.ts");
const { runReviewBench, NEUTRAL_CASES, formatReport } = await import("../src/server/eval/neutral_bench.ts");

const agents = (process.argv[2] ?? "claude,gemini").split(",").map((s) => s.trim());
console.error(`[bench] agents=${agents.join(",")} · ${NEUTRAL_CASES.length} cas neutres`);

const rep = await runReviewBench(NEUTRAL_CASES, agents, auditDiff);
console.log(formatReport(rep));
console.log("\n```json\n" + JSON.stringify(rep.byAgent, null, 2) + "\n```");
