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
//       2) fait son travail (extract local, connecteurs CLI, puis training local)
//       3) parse le JSONL produit et insère dans la table fille
//       4) publie `phase.end` + métriques de qualité et d’appels
//   - Annulation coopérative : AbortController stocké dans
//     `activeControllers`. cancel(runId) le fire.
//   - Mode "test" / "skipTraining" / "skipEval" : pipeline tronqué pour
//     valider le câblage sans cramer du GPU.
//
// Seule l’extraction de dataset reste un script Python local. Les professeurs
// et juges passent par les connecteurs d’abonnement bornés du workspace.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { scrubbedEnv } from "../services/env_scrub.ts";

import { log } from "../logger.ts";
import { insertAuditEvent } from "../db.ts";
import { PodRunner, type PodRunHandle } from "../services/pod_runner.ts";
import {
  createRun,
  getRun,
  insertDataset,
  insertEval,
  insertJudgment,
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
import {
  buildSubscriptionDatasets,
  collectSubscriptionTeachers,
  judgeSubscriptionResponses,
  toJsonl,
  type ClassroomProblemRecord,
  type ConnectorResolver,
  type SubscriptionResponseRecord,
} from "../classroom/subscription_pipeline.ts";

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
  resolver?: ConnectorResolver;
}

function maxCallsFor(config: ClassroomConfig): number {
  const fallback = config.nProblems * (new Set(config.teachers).size + new Set(config.judges).size);
  const requested =
  typeof config.maxCalls === "number" && Number.isFinite(config.maxCalls)
    ? config.maxCalls
    : fallback;
  return Math.max(1, Math.min(1_000, Math.floor(requested)));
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
}

/**
 * Exécute un script Python local d’extraction et
 * retourne le contenu de stdout. Stream les lignes log côté WS.
 */
async function runPython(
  ctx: PhaseCtx,
  scriptRelPath: string,
  args: string[],
): Promise<{ code: number; stdout: string }> {
  const scriptAbs = join(ctx.repoRoot, scriptRelPath);
  if (!existsSync(scriptAbs)) {
    throw new Error(`script absent: ${scriptAbs}`);
  }
  // Audit Codex v0.97.2 : scrub des creds adapter pour ne pas les fuiter
  // vers les jobs classroom Python.
  const child = spawn("python3", [scriptAbs, ...args], {
    cwd: ctx.repoRoot,
    env: scrubbedEnv({ PYTHONUNBUFFERED: "1" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  ctx.signal.addEventListener("abort", () => {
    try { child.kill("SIGTERM"); } catch { /* */ }
    setTimeout(() => { if (!child.killed) try { child.kill("SIGKILL"); } catch { /* */ } }, 5000).unref();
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
    throw new Error(`python ${scriptRelPath} exit ${code}\n${bufErr.slice(0, 500)}`);
  }
  return { code, stdout };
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
  const baseDir = join(ctx.repoRoot, "classroom", "datasets", "raw");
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
  const problems = await readJsonl<{ id: string; messages: unknown; meta?: Record<string, unknown> }>(problemsPath);
  const holdouts = await readJsonl<{ id: string; messages: unknown; meta?: Record<string, unknown> }>(holdoutPath);
  for (const p of problems) {
    insertProblem({
      id: p.id ?? randomUUID(),
      runId: ctx.runId,
      split: "train",
      source: typeof p.meta?.source === "string" ? p.meta.source : "git",
      prompt: JSON.stringify(p.messages),
      meta: p.meta ?? {},
    });
  }
  for (const h of holdouts) {
    insertProblem({
      id: h.id ?? randomUUID(),
      runId: ctx.runId,
      split: "holdout",
      source: typeof h.meta?.source === "string" ? h.meta.source : "git",
      prompt: JSON.stringify(h.messages),
      meta: h.meta ?? {},
    });
  }
  emitLog(ctx.runId, `extract: ${problems.length} train + ${holdouts.length} holdout`);
  emitPhaseEnd(ctx.runId, "extract", t0);
  return { problemsPath, holdoutPath };
}

async function phaseTeachers(
  ctx: PhaseCtx,
  problemsPath: string,
): Promise<{ responsesPath: string; callsUsed: number }> {
  emitPhaseStart(ctx.runId, "teachers");
  const t0 = Date.now();
  const outDir = join(ctx.repoRoot, "classroom", "datasets", "raw");
  await mkdir(outDir, { recursive: true });
  const responsesPath = join(outDir, `responses_run_${ctx.runId}.jsonl`);
  const problems = await readJsonl<ClassroomProblemRecord>(problemsPath);
  const totalLimit = maxCallsFor(ctx.config);
  const judgeReserve = problems.length * new Set(ctx.config.judges).size;
  const teacherLimit = Math.max(0, totalLimit - judgeReserve);
  if (teacherLimit === 0) {
    throw new Error(`maxCalls=${totalLimit} ne laisse aucun appel aux professeurs après la réserve jury`);
  }

  const result = await collectSubscriptionTeachers({
    problems,
    teacherIds: ctx.config.teachers,
    maxCalls: teacherLimit,
    signal: ctx.signal,
    resolver: ctx.resolver,
    onEvent: (event) => emitLog(ctx.runId, event.message, event.level),
  });
  if (result.responses.length === 0) {
    throw new Error("aucun professeur CLI n'a produit de réponse valide");
  }
  await writeFile(responsesPath, toJsonl(result.responses), "utf8");

  for (const response of result.responses) {
    insertResponse({
      id: response.id,
      runId: ctx.runId,
      problemId: response.problem_id,
      teacher: response.teacher,
      content: response.content,
      latencyMs: response.latency_ms,
      costUsd: null,
      error: null,
    });
  }
  emitLog(
    ctx.runId,
    `teachers: ${result.responses.length} réponse(s), ${result.callsUsed} appel(s) abonnement, ${result.failures} échec(s)`,
  );
  emitPhaseEnd(ctx.runId, "teachers", t0);
  return { responsesPath, callsUsed: result.callsUsed };
}

async function phaseJudge(
  ctx: PhaseCtx,
  problemsPath: string,
  responsesPath: string,
  maxCalls: number,
): Promise<{ sftPath: string; pairsPath: string; judgmentsPath: string }> {
  emitPhaseStart(ctx.runId, "judge");
  const t0 = Date.now();
  const filteredDir = join(ctx.repoRoot, "classroom", "datasets", "filtered");
  const rawDir = join(ctx.repoRoot, "classroom", "datasets", "raw");
  await mkdir(filteredDir, { recursive: true });
  await mkdir(rawDir, { recursive: true });
  const sftPath = join(filteredDir, `sft_dataset_run_${ctx.runId}.jsonl`);
  const pairsPath = join(filteredDir, `preference_pairs_run_${ctx.runId}.jsonl`);
  const judgmentsPath = join(rawDir, `judgments_run_${ctx.runId}.jsonl`);
  const problems = await readJsonl<ClassroomProblemRecord>(problemsPath);
  const responses = await readJsonl<SubscriptionResponseRecord>(responsesPath);

  const result = await judgeSubscriptionResponses({
    problems,
    responses,
    judgeIds: ctx.config.judges,
    maxCalls,
    signal: ctx.signal,
    resolver: ctx.resolver,
    onEvent: (event) => emitLog(ctx.runId, event.message, event.level),
  });
  if (result.judgments.length === 0) {
    throw new Error("aucun juge CLI n'a produit de classement JSON valide");
  }
  const datasets = buildSubscriptionDatasets({
    problems,
    responses,
    judgments: result.judgments,
  });
  if (datasets.sft.length === 0) {
    throw new Error("aucune réponse n'atteint le seuil de qualité SFT");
  }

  await Promise.all([
    writeFile(judgmentsPath, toJsonl(result.judgments), "utf8"),
    writeFile(sftPath, toJsonl(datasets.sft), "utf8"),
    writeFile(pairsPath, toJsonl(datasets.preferences), "utf8"),
  ]);
  for (const judgment of result.judgments) {
    insertJudgment({
      runId: ctx.runId,
      problemId: judgment.problem_id,
      responseId: judgment.response_id,
      judge: judgment.judge,
      score: judgment.score,
      reasons: judgment.reasons,
      raw: judgment.raw,
    });
  }
  emitLog(
    ctx.runId,
    `judge: ${result.judgments.length} note(s), ${result.callsUsed} appel(s) abonnement, ` +
      `${datasets.sft.length} ligne(s) SFT, ${datasets.preferences.length} paire(s) DPO`,
  );
  emitPhaseEnd(ctx.runId, "judge", t0);
  return { sftPath, pairsPath, judgmentsPath };
}

async function phaseFilter(ctx: PhaseCtx, sftPath: string, pairsPath: string): Promise<void> {
  emitPhaseStart(ctx.runId, "filter");
  const t0 = Date.now();
  // Les datasets construits par le jury CLI sont enregistrés comme assets DB.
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

async function phaseEval(ctx: PhaseCtx, holdoutPath: string): Promise<void> {
  emitPhaseStart(ctx.runId, "eval");
  const t0 = Date.now();
  const reportDir = join(ctx.repoRoot, "classroom", "reports");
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
  /** Résolution de connecteurs injectable, sans réseau, pour les tests. */
  resolver?: ConnectorResolver;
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
      resolver: input.resolver,
    };

    try {
      const { problemsPath, holdoutPath } = await phaseExtract(ctx);
      if (ctrl.signal.aborted) throw new Error("cancelled");

      const teacherResult = await phaseTeachers(ctx, problemsPath);
      if (ctrl.signal.aborted) throw new Error("cancelled");

      const remainingCalls = maxCallsFor(ctx.config) - teacherResult.callsUsed;
      if (remainingCalls <= 0) {
        throw new Error("plafond d'appels épuisé avant le jury");
      }
      const { sftPath, pairsPath } = await phaseJudge(
        ctx,
        problemsPath,
        teacherResult.responsesPath,
        remainingCalls,
      );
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
