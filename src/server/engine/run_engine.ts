// Boby builder — orchestrateur du MOTEUR multi-IA générique « tâche → livrable ».
//
// Pipeline en 4 phases (cf. plan tidy-inventing-piglet) :
//   1. PLAN     — le council (plusieurs IA) découpe l'objectif      [Phase P2]
//   2. EXÉCUTION — la boucle agentique bosse sur un workspace réel   [Phase P1]
//   3. REVUE    — le council relit le diff                          [Phase P3]
//   4. LIVRAISON — patch/PR que Bibi approuve                        [Phase P3]
//
// Ne throw JAMAIS : toute issue est capturée et émise (engine.phase status:error
// + message). État cross-phase persisté via engine/store.ts (resumable).
//
// ⚠️ Incrément P0 : ce module pose le squelette (création du run + events de
// phase). Les phases réelles arrivent en P1→P3.

import type { Emit } from "../protocol.ts";
import { createEngineRun, updateEngineRun, getEngineRun, type EngineRunRow } from "./store.ts";
import { insertAuditEvent } from "../db.ts";
import { log } from "../logger.ts";

export interface RunEngineOptions {
  goal: string;
  conversationId: string;
  /** Projet ciblé (null → workspace auto-créé en P1). */
  projectId?: string | null;
  /** Connecteurs participants (pour le plan/revue council). */
  participants?: unknown[];
  emit: Emit;
  signal?: AbortSignal;
  /** Mocke les appels LLM (tests). */
  testMode?: boolean;
}

/**
 * Exécute le moteur de bout en bout. Crée le engine_run, séquence les phases.
 * (P0 : crée le run et émet un statut de squelette — l'exécution réelle suit.)
 */
export async function runEngine(opts: RunEngineOptions): Promise<EngineRunRow> {
  const run = createEngineRun({
    conversation_id: opts.conversationId,
    goal: opts.goal,
    project_id: opts.projectId ?? null,
    test_mode: opts.testMode === true,
  });
  insertAuditEvent("engine.start", "engine", {
    run_id: run.id,
    conversation_id: opts.conversationId,
    goal: opts.goal.slice(0, 300),
    project_id: opts.projectId ?? null,
    test_mode: opts.testMode === true,
  });

  // P0 — squelette : on signale que la fondation est posée. Les phases réelles
  // (exécution P1, plan P2, revue/livraison P3) remplaceront ce bloc.
  opts.emit({
    type: "engine.phase",
    runId: run.id,
    phase: "plan",
    status: "started",
    detail: "Moteur builder — fondation (P0) en place. Exécution sur workspace réel en cours d'implémentation.",
  });
  updateEngineRun(run.id, { status: "done", finished_at: new Date().toISOString() });
  opts.emit({ type: "engine.phase", runId: run.id, phase: "deliver", status: "done" });
  log("engine", { run_id: run.id, status: "done", phase: "p0-skeleton" });
  return getEngineRun(run.id) ?? run;
}
