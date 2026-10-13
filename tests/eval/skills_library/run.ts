#!/usr/bin/env node
// Évaluation comportementale RÉELLE de la bibliothèque de skills (hors `npm test`).
//
//   node tests/eval/skills_library/run.ts [--model haiku] [--only grill-me,tdd] [--out <dossier>]
//
// Pour chaque scénario (scenarios.ts), deux appels au CLI officiel `claude -p` (abonnement
// de la machine, aucune clé API) :
//   AVEC : prompt construit par la chaîne de boby, `$skill` en tête du message, skill active ;
//   SANS : même texte sans `$skill`, aucune skill injectée.
// Le prompt est produit par le code de boby lui-même : withSkillsPrefix (dans le contexte
// d'invocation du tour) → withBobyContextPrefix → flattenPrompt, exactement ce que le
// connecteur `claude` écrit sur l'entrée standard du CLI. Base et données jetables.
//
// Isolation du CLI : `--safe-mode` (ni CLAUDE.md, ni skills, ni plugins de la machine),
// `--tools ""` (aucun outil, comme un salon du council), répertoire de travail vide, aucune
// session persistée. Un appel par scénario et par condition.
//
// Sorties : <out>/<skill>.<avec|sans>.prompt.txt, <skill>.<avec|sans>.reponse.md,
// results.json et RESULTS.md (tableau skill × avec / sans).

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const scratch = mkdtempSync(join(tmpdir(), "boby-skills-eval-"));
process.env.BOBY_DB_PATH = join(scratch, "eval.sqlite");
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_SKILLS_ENABLED = "1";

const { values } = parseArgs({
  options: {
    model: { type: "string", default: "haiku" },
    only: { type: "string" },
    out: { type: "string" },
    concurrency: { type: "string", default: "4" },
  },
});

const { installBundledSkills } = await import("../../../src/server/skills/bundled.ts");
const { rescanSkills } = await import("../../../src/server/skills/scan.ts");
const { activateSkill } = await import("../../../src/server/skills/store.ts");
const { withSkillsPrefix } = await import("../../../src/server/skills/inject.ts");
const { runWithSkillInvocations } = await import("../../../src/server/skills/invoke.ts");
const { withBobyContextPrefix } = await import("../../../src/server/prompts/boby_context.ts");
const { flattenPrompt } = await import("../../../src/server/connectors/prompt.ts");
const { SCENARIOS } = await import("./scenarios.ts");

type Condition = "avec" | "sans";

interface CallResult {
  text: string;
  model: string | null;
  costUsd: number | null;
  durationMs: number;
  error: string | null;
}

const runId = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = resolve(values.out ?? join("tests/eval/skills_library/results", runId));
mkdirSync(outDir, { recursive: true });
const cliCwd = mkdtempSync(join(tmpdir(), "boby-skills-eval-cwd-"));

installBundledSkills();
const scan = rescanSkills();
if (scan.invalid > 0) throw new Error(`${scan.invalid} skill(s) invalid au rescan`);
const only = values.only ? new Set(values.only.split(",")) : null;
const scenarios = SCENARIOS.filter((s) => !only || only.has(s.skill));
for (const s of scenarios) {
  const r = activateSkill(s.skill);
  if (!r.ok) throw new Error(`activation ${s.skill} : ${r.error}`);
}

async function buildPrompt(skill: string, text: string, history: unknown[], condition: Condition): Promise<string> {
  const message = condition === "avec" ? `$${skill} ${text}` : text;
  const system = await runWithSkillInvocations(message, async () =>
    withBobyContextPrefix(withSkillsPrefix("", { conversationId: `eval-${skill}-${condition}` })),
  );
  const injected = system.includes(`[skill:${skill} v`);
  if (condition === "avec" && !injected) throw new Error(`${skill} : skill absente du prompt AVEC`);
  if (condition === "sans" && system.includes("<skills ")) throw new Error(`${skill} : bloc skills présent dans SANS`);
  return flattenPrompt({ prompt: message, history: history as never, system }, {
    name: "Claude",
    model: `claude ${values.model} (évaluation des skills)`,
  });
}

function callClaude(prompt: string): Promise<CallResult> {
  const args = [
    "-p", "--model", values.model!, "--output-format", "json",
    "--safe-mode", "--tools", "", "--strict-mcp-config", "--no-session-persistence",
  ];
  const started = Date.now();
  return new Promise((resolveCall) => {
    const child = spawn("claude", args, { cwd: cliCwd, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), 300_000);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      try {
        const json = JSON.parse(stdout) as { result?: string; is_error?: boolean; total_cost_usd?: number; modelUsage?: Record<string, unknown> };
        const model = json.modelUsage ? Object.keys(json.modelUsage)[0] ?? null : null;
        if (json.is_error || typeof json.result !== "string") {
          resolveCall({ text: "", model, costUsd: json.total_cost_usd ?? null, durationMs, error: `erreur applicative (code ${code})` });
          return;
        }
        resolveCall({ text: json.result, model, costUsd: json.total_cost_usd ?? null, durationMs, error: null });
      } catch {
        resolveCall({ text: "", model: null, costUsd: null, durationMs, error: `sortie illisible (code ${code}) ${stderr.slice(0, 200)}` });
      }
    });
    child.stdin.end(prompt);
  });
}

interface Row {
  skill: string;
  pack: string;
  criterion: string;
  avec: { pass: boolean; checks: Record<string, boolean>; model: string | null; costUsd: number | null; error: string | null };
  sans: { pass: boolean; checks: Record<string, boolean>; model: string | null; costUsd: number | null; error: string | null };
}

const jobs: Array<() => Promise<void>> = [];
const rows = new Map<string, Row>();
for (const s of scenarios) {
  rows.set(s.skill, { skill: s.skill, pack: s.pack, criterion: s.criterion } as Row);
  for (const condition of ["avec", "sans"] as const) {
    jobs.push(async () => {
      const prompt = await buildPrompt(s.skill, s.text, s.history ?? [], condition);
      writeFileSync(join(outDir, `${s.skill}.${condition}.prompt.txt`), prompt);
      const res = await callClaude(prompt);
      writeFileSync(join(outDir, `${s.skill}.${condition}.reponse.md`), res.text || `(${res.error})`);
      const verdict = res.error ? { pass: false, checks: {} } : s.judge(res.text);
      rows.get(s.skill)![condition] = { ...verdict, model: res.model, costUsd: res.costUsd, error: res.error };
      process.stdout.write(`${s.skill} ${condition} : ${verdict.pass ? "RÉUSSI" : "ÉCHEC"}${res.error ? ` (${res.error})` : ""}\n`);
    });
  }
}

const width = Math.max(1, Number(values.concurrency) || 1);
let next = 0;
await Promise.all(Array.from({ length: width }, async () => {
  while (next < jobs.length) await jobs[next++]!();
}));

const ordered = scenarios.map((s) => rows.get(s.skill)!);
const totalCost = ordered.reduce((sum, r) => sum + (r.avec.costUsd ?? 0) + (r.sans.costUsd ?? 0), 0);
const models = [...new Set(ordered.flatMap((r) => [r.avec.model, r.sans.model]).filter(Boolean))];
writeFileSync(join(outDir, "results.json"), JSON.stringify({ runId, cliModelAlias: values.model, models, totalCostUsd: totalCost, rows: ordered }, null, 2));

const mark = (ok: boolean): string => (ok ? "réussi" : "échec");
const md = [
  `# Évaluation de la bibliothèque de skills — ${runId}`,
  "",
  `Modèle : \`${models.join(", ")}\` (alias CLI \`${values.model}\`), un appel par scénario et par condition. Coût total rapporté par le CLI : ${totalCost.toFixed(4)} $.`,
  "",
  "| Skill | Pack | Critère | Avec skill | Sans skill |",
  "|---|---|---|---|---|",
  ...ordered.map((r) => `| \`${r.skill}\` | ${r.pack} | ${r.criterion} | ${mark(r.avec.pass)} | ${mark(r.sans.pass)} |`),
  "",
  "## Détail des vérifications",
  "",
  ...ordered.flatMap((r) => [
    `### ${r.skill}`,
    "",
    ...(["avec", "sans"] as const).map((c) => `- ${c} : ${Object.entries(r[c].checks).map(([k, v]) => `${v ? "✔" : "✘"} ${k}`).join(" ; ") || r[c].error}`),
    "",
  ]),
].join("\n");
writeFileSync(join(outDir, "RESULTS.md"), md);
process.stdout.write(`\n${md}\n\nSorties : ${outDir}\n`);
