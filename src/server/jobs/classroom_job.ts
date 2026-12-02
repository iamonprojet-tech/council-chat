// PR-CLASS-INTEGRATION — runner d'une classroom (pipeline distillation).
//
// Diffère du modèle "BobyJob" classique (state-machine worktree → agent →
// diff → approval) : ici on a un pipeline long en N phases, chaque phase
// produit des artefacts persistés dans les tables `classroom_*`, et le
// caller (UI) suit l'avancement via le canal WS du `stream.ts`.
//
// Architecture :
//   - run(ctx) lance la pipeline en async tâche de fond.
//   - Chaque phase est isolée dans une fonction `phaseX()` qui :
//       1) publie `phase.start`
//       2) fait son travail (subprocess Python existant ou TS natif)
//       3) parse le JSONL produit et insère dans la table fille
//       4) publie `phase.end` + métrique de coût
//   - Annulation coopérative : AbortController stocké dans
//     `activeControllers`. cancel(runId) le fire.
//   - Mode "test" / "skipTraining" / "skipEval" : pipeline tronqué pour
//     valider le câblage sans cramer du GPU.
//
// Choix pragmatique : on garde les scripts Python existants comme
// subprocess pour les phases extract/teachers/judge/eval (rewriting en TS
// est un suivi). Le job runner les WRAPPE en lisant leurs sorties JSONL.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { scrubbedEnv } from "../services/env_scrub.ts";

import { log } from "../logger.ts";
import { insertAuditEvent } from "../db.ts";
import { PodRunner, type PodRunHandle } from "../services/pod_runner.ts";
import {
  addRunCost,
  createRun,
  getRun,
  insertDataset,
  insertEval,
  insertJudgment,
  insertLog,
  insertProblem,
  insertResponse,
  updateRunPhase,
  updateRunStatus,
} from "../classroom/store.ts";
import { publish } from "../classroom/stream.ts";
import type {
  ClassroomConfig,
  ClassroomPhase,
  ClassroomRun,
} from "../classroom/types.ts";

// --- Annulation ----------------------------------------------------------

const activeControllers = new Map<string, AbortController>();

export function cancel(runId: string): boolean {
  const ctrl = activeControllers.get(runId);
  if (!ctrl) return false;
  ctrl.abort();
  return true;
}

// --- Helpers --------------------------------------------------------------

interface PhaseCtx {
  runId: string;
  config: ClassroomConfig;
  repoRoot: string;
  signal: AbortSignal;
  pod: PodRunner;
}

const CLASSROOM_PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  claude: "claude-opus-4.7",
  codex: "gpt-5.5",
  gemini: "gemini-3.5-flash",
  kimi: "kimi-k2.6",
  deepseek: "deepseek-v3.x",
};

export function resolveClassroomProviderNames(names: string[]): string[] {
  return names.map((raw) => {
    const name = raw.trim().toLowerCase();
    const resolved = CLASSROOM_PROVIDER_ALIASES[name] ??
      (Object.values(CLASSROOM_PROVIDER_ALIASES).includes(raw) ? raw : null);
    if (!resolved) throw new Error(`fournisseur Classroom inconnu : ${raw}`);
    return resolved;
  });
}

/** Seul secret explicitement nécessaire aux scripts OpenAI-compatibles. */
export function classroomProviderEnvironment(
  env?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  if (env === undefined) env = process.env;
  return env.OPENROUTER_API_KEY
    ? { OPENROUTER_API_KEY: env.OPENROUTER_API_KEY }
    : {};
}

function emitPhaseStart(runId: string, phase: ClassroomPhase): void {
  updateRunPhase(runId, phase);
  publish(runId, { kind: "phase.start", runId, phase, ts: new Date().toISOString() });
}
function emitPhaseEnd(runId: string, phase: ClassroomPhase, t0: number): void {
  publish(runId, { kind: "phase.end", runId, phase, ts: new Date().toISOString(), durationMs: Date.now() - t0 });
}
function emitLog(runId: string, message: string, level: "info" | "warn" | "error" = "info"): void {
  publish(runId, { kind: "log", runId, level, message, ts: new Date().toISOString() });
  // `publish` ne fait que diffuser sur le bus mémoire : sans cette écriture, les
  // logs d'une session terminée étaient définitivement perdus (panneau vide à
  // la réouverture) et le traceback d'un échec n'était lisible nulle part.
  try {
    insertLog(runId, message, level);
  } catch {
    // Un log qui ne s'écrit pas ne doit jamais faire tomber le run lui-même.
  }
}
function emitCost(runId: string, costUsd: number): void {
  publish(runId, { kind: "cost", runId, costUsd, ts: new Date().toISOString() });
}

/**
 * Racine d'ÉTAT de la classroom : `data/classroom` sous le repo.
 *
 * `classroom/` est en LECTURE SEULE pour le service (`ProtectHome=read-only` +
 * `ReadWritePaths` qui ne liste que `data/` et `.git/`) : y écrire faisait
 * échouer chaque run dès le premier log. `data/` est writable ET gitignoré,
 * donc les sorties de run ne salissent plus le repo — un repo sale faisant
 * par ailleurs refuser le clone du Moteur.
 * Audit ticket unique 2026-08-10, P0 #5 (et cause de #7).
 */
function classroomStateDir(ctx: PhaseCtx, ...parts: string[]): string {
  return join(ctx.repoRoot, "data", "classroom", ...parts);
}

/**
 * Réduit un stderr Python à une phrase affichable.
 *
 * Priorité au message d'une `ClassroomWriteError` (déjà rédigée pour un
 * humain) ; à défaut, la dernière ligne non vide du traceback, qui porte le
 * type d'exception. Le traceback complet reste dans les logs streamés.
 */
export function explainPythonFailure(stderr: string, exitCode: number): string {
  const lines = stderr.split("\n").map((l) => l.trim()).filter(Boolean);
  const explained = lines.find((l) => l.includes("ClassroomWriteError:"));
  if (explained) return explained.slice(explained.indexOf("ClassroomWriteError:") + 20).trim();
  const last = lines.at(-1);
  return last ? last.slice(0, 300) : `arrêt en code ${exitCode}, sans message`;
}

/**
 * Exécute un script Python local (extract/teachers/judge/eval) et
 * retourne le contenu de stdout. Stream les lignes log côté WS.
 */
async function runPython(
  ctx: PhaseCtx,
  scriptRelPath: string,
  args: string[],
  extraEnv?: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string }> {
  if (extraEnv === undefined) extraEnv = {};
  const scriptAbs = join(ctx.repoRoot, scriptRelPath);
  if (!existsSync(scriptAbs)) {
    throw new Error(`script absent: ${scriptAbs}`);
  }
  // Audit Codex v0.97.2 : scrub des creds adapter pour ne pas les fuiter
  // vers les jobs classroom Python.
  const child = spawn("python3", [scriptAbs, ...args], {
    cwd: ctx.repoRoot,
    env: scrubbedEnv({
      PYTHONUNBUFFERED: "1",
      // Journal de run (common.py) : hors de `classroom/`, en lecture seule
      // pour le service. Cf classroomStateDir().
      BOBY_CLASSROOM_STATE_DIR: classroomStateDir(ctx),
      ...extraEnv,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  ctx.signal.addEventListener("abort", () => {
    try { child.kill("SIGTERM"); } catch { /* */ }
    // `child.killed` vaut true dès l'ENVOI du SIGTERM : il ne dit pas la mort (mesuré).
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) try { child.kill("SIGKILL"); } catch { /* */ } }, 5000).unref();
  }, { once: true });

  let stdout = "";
  let bufErr = "";
  await new Promise<void>((resolve, reject) => {
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (c: string) => {
      stdout += c;
      for (const line of c.split("\n").filter(Boolean)) emitLog(ctx.runId, `[${scriptRelPath}] ${line}`);
    });
    child.stderr.on("data", (c: string) => {
      bufErr += c;
      for (const line of c.split("\n").filter(Boolean)) emitLog(ctx.runId, `[${scriptRelPath}:err] ${line}`, "warn");
    });
    child.on("close", () => resolve());
    child.on("error", (err) => reject(err));
  });
  const code = child.exitCode ?? -1;
  if (code !== 0) {
    // Un traceback Python brut ne dit rien d'exploitable dans l'UI. Quand le
    // script a levé une erreur EXPLIQUÉE (ClassroomWriteError), on ne remonte
    // que ce message ; sinon on garde la dernière ligne utile de stderr.
    throw new Error(`${scriptRelPath} : ${explainPythonFailure(bufErr, code)}`);
  }
  return { code, stdout };
}

async function scopedProviderConfig(ctx: PhaseCtx): Promise<string> {
  const sourcePath = join(ctx.repoRoot, "classroom", "configs", "providers.example.json");
  const raw = JSON.parse(await readFile(sourcePath, "utf8")) as {
    teachers?: { budget_usd: number; providers: Array<{ name: string }> };
    judges?: { budget_usd: number; providers: Array<{ name: string }> };
  };
  // Les faux scripts de tests historiques ignorent la config et peuvent
  // fournir un document minimal : on conserve alors le chemin source.
  if (!raw.teachers || !raw.judges) return sourcePath;
  if (!Array.isArray(raw.teachers.providers) || !Array.isArray(raw.judges.providers)) {
    throw new Error("configuration Classroom invalide : listes providers absentes");
  }
  const teachers = new Set(resolveClassroomProviderNames(ctx.config.teachers));
  const judges = new Set(resolveClassroomProviderNames(ctx.config.judges));
  const availableTeachers = new Set(raw.teachers.providers.map((provider) => provider.name));
  const availableJudges = new Set(raw.judges.providers.map((provider) => provider.name));
  const missingTeachers = [...teachers].filter((name) => !availableTeachers.has(name));
  const missingJudges = [...judges].filter((name) => !availableJudges.has(name));
  if (missingTeachers.length > 0 || missingJudges.length > 0) {
    const details = [
      missingTeachers.length > 0 ? `enseignants=${missingTeachers.join(",")}` : "",
      missingJudges.length > 0 ? `juges=${missingJudges.join(",")}` : "",
    ].filter(Boolean).join(" ; ");
    throw new Error(`providers Classroom absents de la configuration : ${details}`);
  }
  raw.teachers.providers = raw.teachers.providers.filter((p) => teachers.has(p.name));
  raw.judges.providers = raw.judges.providers.filter((p) => judges.has(p.name));
  raw.teachers.budget_usd = Number((ctx.config.budgetUsd * 0.6).toFixed(4));
  raw.judges.budget_usd = Number((ctx.config.budgetUsd * 0.4).toFixed(4));
  const path = classroomStateDir(ctx, "configs", `providers_${ctx.runId}.json`);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(raw, null, 2), { encoding: "utf8", mode: 0o600 });
  return path;
}

async function readJsonl<T>(path: string): Promise<T[]> {
  const raw = await readFile(path, "utf8");
  const out: T[] = [];
  for (const line of raw.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    try { out.push(JSON.parse(s) as T); } catch { /* skip ligne corrompue */ }
  }
  return out;
}

// --- Phases ---------------------------------------------------------------

async function phaseExtract(ctx: PhaseCtx): Promise<{ problemsPath: string; holdoutPath: string }> {
  emitPhaseStart(ctx.runId, "extract");
  const t0 = Date.now();
  const baseDir = classroomStateDir(ctx, "datasets", "raw");
  await mkdir(baseDir, { recursive: true });
  const problemsPath = join(baseDir, `problems_run_${ctx.runId}.jsonl`);
  const holdoutPath = join(baseDir, `holdout_run_${ctx.runId}.jsonl`);
  await runPython(ctx, "classroom/scripts/extract_dataset.py", [
    "--repo", ctx.repoRoot,
    "--out", problemsPath,
    "--holdout-out", holdoutPath,
    "--max", String(ctx.config.nProblems),
    "--holdout", String(Math.max(1, Math.floor(ctx.config.nProblems * 0.1))),
  ]);
  type ExtractedProblem = {
    id: string; messages: unknown; source?: string; metadata?: Record<string, unknown>;
    meta?: Record<string, unknown>; split?: "train" | "holdout";
  };
  const problems = await readJsonl<ExtractedProblem>(problemsPath);
  const holdouts = await readJsonl<ExtractedProblem>(holdoutPath);
  const heldIds = new Set(holdouts.map((problem) => problem.id));
  const training = problems.filter((problem) => !heldIds.has(problem.id) && problem.split !== "holdout");
  for (const [split, group] of [["train", training], ["holdout", holdouts]] as const) {
    for (const problem of group) {
      const meta = problem.metadata ?? problem.meta ?? {};
      insertProblem({
        id: problem.id ?? randomUUID(), runId: ctx.runId, split,
        source: problem.source ?? (typeof meta.source === "string" ? meta.source : "git"),
        prompt: JSON.stringify(problem.messages), meta,
      });
    }
  }
  emitLog(ctx.runId, `extract: ${training.length} train + ${holdouts.length} holdout`);
  emitPhaseEnd(ctx.runId, "extract", t0);
  return { problemsPath, holdoutPath };
}

// Le journal durable inclut les tentatives facturées ou de coût inconnu même
// lorsqu'aucune réponse exploitable n'a été produite. Les anciens scripts ne
// l'écrivent pas : l'import conserve alors leur somme de lignes historiques.
function recordPhaseCost(runId: string, output: string, fallback: number): number {
  let usd = fallback;
  if (existsSync(`${output}.budget.sqlite`)) {
    const ledger = new DatabaseSync(`${output}.budget.sqlite`, { readOnly: true });
    try {
      const row = ledger.prepare("SELECT nanos FROM budget WHERE id=1").get();
      if (!row || typeof row.nanos !== "number" || row.nanos < 0) throw new Error("Budget Classroom illisible");
      usd = row.nanos / 1e9;
    } finally { ledger.close(); }
  }
  if (usd > 0) { addRunCost(runId, usd); emitCost(runId, usd); }
  return usd;
}

async function phaseTeachers(ctx: PhaseCtx, problemsPath: string): Promise<string> {
  emitPhaseStart(ctx.runId, "teachers");
  const t0 = Date.now();
  const outDir = classroomStateDir(ctx, "datasets", "raw");
  await mkdir(outDir, { recursive: true });
  const outPath = join(outDir, `responses_run_${ctx.runId}.jsonl`);
  const configPath = await scopedProviderConfig(ctx);
  try {
    await runPython(ctx, "classroom/scripts/collect_teachers.py", [
      "--problems", problemsPath,
      "--config", configPath,
      "--out", outPath,
      "--limit", String(ctx.config.nProblems),
    ], classroomProviderEnvironment());
  } catch (error) {
    recordPhaseCost(ctx.runId, outPath, 0);
    throw error;
  }
  const responses = await readJsonl<{
    id?: string; problem_id: string; teacher: string; content?: string; answer?: string;
    latency_ms?: number; cost_usd?: number; error?: string | null;
  }>(outPath);
  let cost = 0;
  for (const r of responses) {
    // judge_filter.py rattache ses notes à l’identifiant émis par collect_teachers.py.
    // Les lignes historiques sans id suivent le même repli SHA-256 que Python.
    const id = r.id || `resp_${createHash("sha256").update(`${r.problem_id}\n${r.teacher}`).digest("hex").slice(0, 16)}`;
    const stored = insertResponse({
      id,
      runId: ctx.runId,
      problemId: r.problem_id,
      teacher: r.teacher,
      content: r.content ?? r.answer ?? "",
      latencyMs: r.latency_ms ?? null,
      costUsd: r.cost_usd ?? null,
      error: r.error ?? null,
    });
    if (stored.id !== id) throw new Error(`Identifiant de réponse Classroom incohérent pour ${r.problem_id}`);
    if (typeof r.cost_usd === "number") cost += r.cost_usd;
  }
  cost = recordPhaseCost(ctx.runId, outPath, cost);
  emitLog(ctx.runId, `teachers: ${responses.length} réponses (≈$${cost.toFixed(4)})`);
  emitPhaseEnd(ctx.runId, "teachers", t0);
  return outPath;
}

async function phaseJudge(ctx: PhaseCtx, problemsPath: string, responsesPath: string): Promise<{
  sftPath: string; pairsPath: string; judgmentsPath: string;
}> {
  emitPhaseStart(ctx.runId, "judge");
  const t0 = Date.now();
  const filteredDir = classroomStateDir(ctx, "datasets", "filtered");
  const rawDir = classroomStateDir(ctx, "datasets", "raw");
  await mkdir(filteredDir, { recursive: true });
  await mkdir(rawDir, { recursive: true });
  const sftPath = join(filteredDir, `sft_dataset_run_${ctx.runId}.jsonl`);
  const pairsPath = join(filteredDir, `preference_pairs_run_${ctx.runId}.jsonl`);
  const judgmentsPath = join(rawDir, `judgments_run_${ctx.runId}.jsonl`);
  const configPath = await scopedProviderConfig(ctx);
  try {
    await runPython(ctx, "classroom/scripts/judge_filter.py", [
      "--problems", problemsPath,
      "--responses", responsesPath,
      "--config", configPath,
      "--sft-out", sftPath,
      "--pairs-out", pairsPath,
      "--judgments-out", judgmentsPath,
    ], classroomProviderEnvironment());
  } catch (error) {
    recordPhaseCost(ctx.runId, judgmentsPath, 0);
    throw error;
  }
  const judgments = await readJsonl<{
    problem_id: string; response_id: string; judge: string;
    score: number; reasons?: string; rubric?: Record<string, unknown>; raw?: string | Record<string, unknown>;
    cost_usd?: number;
  }>(judgmentsPath);
  let cost = 0;
  for (const j of judgments) {
    insertJudgment({
      runId: ctx.runId,
      problemId: j.problem_id,
      responseId: j.response_id,
      judge: j.judge,
      score: j.score,
      reasons: j.reasons ?? (typeof j.rubric?.reason === "string" ? j.rubric.reason : ""),
      raw: typeof j.raw === "string" ? { text: j.raw, rubric: j.rubric ?? {} } : j.raw ?? {},
    });
    if (typeof j.cost_usd === "number") cost += j.cost_usd;
  }
  cost = recordPhaseCost(ctx.runId, judgmentsPath, cost);
  emitLog(ctx.runId, `judge: ${judgments.length} jugements (≈$${cost.toFixed(4)})`);
  emitPhaseEnd(ctx.runId, "judge", t0);
  return { sftPath, pairsPath, judgmentsPath };
}

async function phaseFilter(ctx: PhaseCtx, sftPath: string, pairsPath: string): Promise<void> {
  emitPhaseStart(ctx.runId, "filter");
  const t0 = Date.now();
  // judge_filter écrit déjà les datasets ; ici on les enregistre comme assets DB.
  const sft = await readJsonl<unknown>(sftPath);
  const pairs = await readJsonl<unknown>(pairsPath);
  insertDataset({ runId: ctx.runId, kind: "sft", path: sftPath, nRows: sft.length, sha256: null, meta: {} });
  insertDataset({ runId: ctx.runId, kind: "dpo", path: pairsPath, nRows: pairs.length, sha256: null, meta: {} });
  emitLog(ctx.runId, `filter: ${sft.length} SFT rows + ${pairs.length} preference pairs`);
  emitPhaseEnd(ctx.runId, "filter", t0);
}

async function phaseTraining(
  ctx: PhaseCtx,
  phase: "train_sft" | "train_dpo",
): Promise<void> {
  emitPhaseStart(ctx.runId, phase);
  const t0 = Date.now();
  const handle: PodRunHandle = phase === "train_sft" ? ctx.pod.trainSft() : ctx.pod.trainDpo();
  ctx.signal.addEventListener("abort", () => handle.cancel(), { once: true });
  (async () => {
    for await (const line of handle.stream()) {
      emitLog(ctx.runId, `[${phase}] ${line}`);
    }
  })().catch(() => { /* */ });
  const { code } = await handle.wait();
  if (code !== 0) throw new Error(`${phase} exit ${code}`);
  emitPhaseEnd(ctx.runId, phase, t0);
}

async function preflightPod(ctx: PhaseCtx): Promise<void> {
  emitLog(ctx.runId, "Prévalidation du GPU distant…");
  let reachable = false;
  try {
    reachable = await ctx.pod.ping();
  } catch {
    reachable = false;
  }
  if (!reachable) {
    throw new Error(
      "GPU distant indisponible : connexion SSH refusée ou cible non joignable. " +
      "Aucun appel enseignant ou juge n’a été lancé.",
    );
  }
  emitLog(ctx.runId, "GPU distant joignable — pipeline autorisé.");
}

async function phaseEval(ctx: PhaseCtx, holdoutPath: string): Promise<void> {
  emitPhaseStart(ctx.runId, "eval");
  const t0 = Date.now();
  const reportDir = classroomStateDir(ctx, "reports");
  await mkdir(reportDir, { recursive: true });
  const reportPath = join(reportDir, `eval_run_${ctx.runId}.md`);
  const handle = ctx.pod.evalLocal(holdoutPath, reportPath);
  ctx.signal.addEventListener("abort", () => handle.cancel(), { once: true });
  (async () => {
    for await (const line of handle.stream()) emitLog(ctx.runId, `[eval] ${line}`);
  })().catch(() => { /* */ });
  const { code } = await handle.wait();
  if (code !== 0) emitLog(ctx.runId, `eval exit ${code} — rapport partiel attendu`, "warn");
  // Best-effort : parse le rapport JSON s'il existe.
  const jsonPath = reportPath.replace(/\.md$/, ".json");
  if (existsSync(jsonPath)) {
    try {
      const text = await readFile(jsonPath, "utf8");
      const data = JSON.parse(text) as { setups?: Array<{ setup: string; rating?: number; beats_baseline?: boolean }> };
      for (const s of data.setups ?? []) {
        insertEval({
          runId: ctx.runId,
          setup: s.setup,
          problemId: null,
          rating: s.rating ?? null,
          beatsBaseline: s.beats_baseline ?? null,
          payload: s as unknown as Record<string, unknown>,
        });
      }
    } catch { /* tolérant */ }
  }
  emitPhaseEnd(ctx.runId, "eval", t0);
}

// --- Entrée publique ------------------------------------------------------

export interface StartClassroomInput {
  name: string;
  config: ClassroomConfig;
  /** Override pour tests (sinon: cwd du process). */
  repoRoot?: string;
  /** Pod runner injectable (pour tests). */
  pod?: PodRunner;
}

export function startClassroomRun(input: StartClassroomInput): ClassroomRun {
  const run = createRun({ name: input.name, config: input.config, jobId: null });
  const ctrl = new AbortController();
  activeControllers.set(run.id, ctrl);

  // Boucle async non-awaitée — le caller (HTTP) répond immédiatement avec
  // le run, et l'UI suit via WS.
  (async () => {
    updateRunStatus(run.id, "running", { phase: "extract" });
    publish(run.id, { kind: "status", runId: run.id, status: "running", phase: "extract" });
    insertAuditEvent("classroom.run.start", "classroom", {
      run_id: run.id, name: input.name, config: input.config,
    });

    const ctx: PhaseCtx = {
      runId: run.id,
      config: input.config,
      repoRoot: input.repoRoot ?? process.cwd(),
      signal: ctrl.signal,
      pod: input.pod ?? new PodRunner({ repoRoot: input.repoRoot ?? process.cwd() }),
    };

    try {
      // Un run avec entraînement ou évaluation distante ne doit pas dépenser le
      // budget des enseignants/juges avant de découvrir que le GPU est
      // injoignable. Le ping ne lit aucun secret et échoue fermé.
      if (!input.config.skipTraining || !input.config.skipEval) {
        await preflightPod(ctx);
      }

      const { problemsPath, holdoutPath } = await phaseExtract(ctx);
      if (ctrl.signal.aborted) throw new Error("cancelled");

      const responsesPath = await phaseTeachers(ctx, problemsPath);
      if (ctrl.signal.aborted) throw new Error("cancelled");

      const { sftPath, pairsPath } = await phaseJudge(ctx, problemsPath, responsesPath);
      if (ctrl.signal.aborted) throw new Error("cancelled");

      await phaseFilter(ctx, sftPath, pairsPath);
      if (ctrl.signal.aborted) throw new Error("cancelled");

      if (!input.config.skipTraining) {
        await phaseTraining(ctx, "train_sft");
        if (ctrl.signal.aborted) throw new Error("cancelled");
        await phaseTraining(ctx, "train_dpo");
        if (ctrl.signal.aborted) throw new Error("cancelled");
      } else {
        emitLog(run.id, "skipTraining=true — phases train_sft/train_dpo sautées");
      }

      if (!input.config.skipEval) {
        await phaseEval(ctx, holdoutPath);
      } else {
        emitLog(run.id, "skipEval=true — phase eval sautée");
      }

      updateRunStatus(run.id, "completed", { phase: "done" });
      publish(run.id, { kind: "status", runId: run.id, status: "completed", phase: "done" });
      publish(run.id, { kind: "done", runId: run.id, status: "completed", ts: new Date().toISOString() });
      insertAuditEvent("classroom.run.complete", "classroom", { run_id: run.id, ok: true });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isCancelled = errMsg === "cancelled" || ctrl.signal.aborted;
      const status = isCancelled ? "cancelled" : "failed";
      updateRunStatus(run.id, status, { error: errMsg });
      publish(run.id, { kind: "status", runId: run.id, status, phase: getRun(run.id)?.phase ?? "extract" });
      publish(run.id, { kind: "done", runId: run.id, status, ts: new Date().toISOString() });
      insertAuditEvent("classroom.run.error", "classroom", { run_id: run.id, error: errMsg });
      log("classroom", { run_id: run.id, error: errMsg });
    } finally {
      activeControllers.delete(run.id);
    }
  })().catch((e) => log("classroom", { run_id: run.id, fatal: String(e) }));

  return run;
}
