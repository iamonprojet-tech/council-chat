// Boby builder — orchestrateur du MOTEUR multi-IA générique « tâche → livrable ».
//
// Pipeline en 4 phases (cf. plan tidy-inventing-piglet) :
//   1. PLAN     — le council découpe l'objectif                     [P2 — à venir]
//   2. EXÉCUTION — la boucle agentique bosse sur un workspace RÉEL   [P1 — ici]
//   3. REVUE    — le council relit le diff                          [P3 — à venir]
//   4. LIVRAISON — patch que Bibi approuve                          [P3 — à venir]
//
// Ne throw JAMAIS : toute issue est capturée → message bulle + engine.phase error.
// État cross-phase persisté via engine/store.ts (resumable). Injectable (driver,
// dispatch, workspaceProvider) → testable sans réseau ni git réel.

import type { Emit } from "../protocol.ts";
import type { Connector } from "../connectors/types.ts";
import type { ToolDriver } from "../agentic/driver.ts";
import { resolveDriver } from "../agentic/driver.ts";
import { runEnginePlan } from "./planner.ts";
import { runAgenticLoop, type LoopDispatchFn } from "../agentic/loop.ts";
import { createRun } from "../agentic/store.ts";
import { dbRecorder } from "../agentic/run_recorder.ts";
import { insertMessage, updateMessage, insertAuditEvent, createPatchProposal } from "../db.ts";
import { getRepoStagedDiff } from "../projects/workspace.ts";
import { reviewPatchWithCouncil } from "../projects/review.ts";
import { isEngineReviewEnabled } from "./config.ts";
import {
  createEngineRun,
  updateEngineRun,
  getEngineRun,
  countActiveForProject,
  type EngineRunRow,
} from "./store.ts";
import {
  ensureEngineWorkspace,
  prepareAgentWorkspace,
  buildWorkspaceSystemPrefix,
  buildEngineToolSpecs,
  engineConvId,
  type EngineWorkspace,
} from "./workspace_context.ts";
import { log } from "../logger.ts";

export interface RunEngineOptions {
  goal: string;
  conversationId: string;
  /** Projet ciblé (null → workspace auto-créé). */
  projectId?: string | null;
  /** Connecteurs council pour la phase plan (Phase 1). Vide → exécution directe. */
  participants?: Connector[];
  emit: Emit;
  signal?: AbortSignal;
  testMode?: boolean;
  maxAgentIterations?: number;
  // Injection tests (défauts = impls réelles) :
  driver?: ToolDriver;
  dispatch?: LoopDispatchFn;
  workspaceProvider?: (o: { projectId?: string | null; goal: string }) => Promise<EngineWorkspace>;
}

// Dry-run : aucun outil réel exécuté.
const mockDispatch: LoopDispatchFn = async (tool_id, args) => ({
  ok: true,
  data: { mock: true, tool_id, echoed_args: args },
});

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

  // Bulle de chat unique qui streame la progression du moteur.
  const msg = insertMessage({
    conversation_id: opts.conversationId,
    role: "assistant",
    author_id: "engine",
    author_name: "🏗️ Moteur boby",
    tier: 1,
    round: 0,
    content: "",
    status: "streaming",
  });
  opts.emit({ type: "message.created", message: msg });
  let content = "";
  const push = (line: string): void => {
    content += line;
    opts.emit({ type: "message.chunk.batch", messageId: msg.id, delta: line });
  };
  const finish = (status: "done" | "error"): EngineRunRow => {
    updateMessage(msg.id, { content, status });
    opts.emit({ type: "message.done", messageId: msg.id, status });
    return getEngineRun(run.id) ?? run;
  };

  try {
    // Garde anti-conflit : un seul run actif par projet ciblé.
    if (opts.projectId && countActiveForProject(opts.projectId) > 0) {
      push("⚠️ Un autre run du moteur tourne déjà sur ce projet. Attends qu'il finisse.");
      updateEngineRun(run.id, { status: "aborted", error: "run concurrent sur le projet", finished_at: new Date().toISOString() });
      return finish("error");
    }

    // ── PHASE 1 — PLAN (council, plusieurs IA) ──────────────────────────────
    // Flux continu : le plan guide ensuite l'exécution. (La pause d'approbation
    // explicite est gated par engine.plan.approval — câblée avec l'UI en P4.)
    let planText = "";
    const conns = opts.participants ?? [];
    if (!opts.testMode && conns.length > 0 && !opts.signal?.aborted) {
      updateEngineRun(run.id, { status: "planning", phase: "plan" });
      opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "started" });
      push("🧠 Le council planifie…");
      try {
        const planned = await runEnginePlan({
          goal: opts.goal,
          participants: conns,
          signal: opts.signal,
          onProgress: (l) => push(l),
        });
        planText = planned.plan;
        const who = [planned.chefId, ...planned.auditorIds].join(" + ");
        push(`\n\n📋 **Plan** (${who}) :\n${planText}\n`);
        opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "done" });
      } catch (err) {
        // Pas de plan → on enchaîne en exécution directe (fallback).
        push(`\n_(Planification indisponible : ${err instanceof Error ? err.message : String(err)} — exécution directe.)_\n`);
        opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "error" });
      }
    }

    // ── PHASE 2 — EXÉCUTION sur workspace réel ──────────────────────────────
    push("\n📂 Préparation du workspace…");
    const provider = opts.workspaceProvider ?? ensureEngineWorkspace;
    const ws = await provider({ projectId: opts.projectId, goal: opts.goal });
    updateEngineRun(run.id, { project_id: ws.projectId, status: "executing", phase: "execute" });
    push(` ${ws.created ? "workspace créé" : "projet ciblé"} : \`${ws.slug}\`\n`);

    if (opts.signal?.aborted) {
      updateEngineRun(run.id, { status: "aborted", finished_at: new Date().toISOString() });
      push("\n⏹️ Interrompu.");
      return finish("done");
    }

    // Timeout CLI rallongé (240s) : chaque tour = spawn `claude` à froid +
    // ToolSearch + raisonnement ; 120s était trop court pour des étapes lourdes.
    const driver = opts.driver ?? resolveDriver({ timeoutMs: 240_000 });
    if (!driver) {
      push("\n⚠️ Aucun driver agentique (CLI Max indisponible et pas de clé OpenRouter).");
      updateEngineRun(run.id, { status: "error", error: "driver indisponible", finished_at: new Date().toISOString() });
      return finish("error");
    }

    // Scope le filesystem de l'agent vers le repo du projet.
    const convId = engineConvId(run.id);
    prepareAgentWorkspace(convId, ws.repoPath);

    opts.emit({ type: "engine.phase", runId: run.id, phase: "execute", status: "started" });
    push(`\n🤖 L'agent (${driver.model}) travaille…\n`);

    const agRun = createRun({ user_id: "bibi", conversation_id: convId, goal: opts.goal, model: driver.model });
    updateEngineRun(run.id, { agentic_run_id: agRun.id });

    const planBlock = planText ? `\n\n[Plan validé par le council — suis-le]\n${planText}` : "";
    const wsGoal = `${buildWorkspaceSystemPrefix(ws)}${planBlock}\n\n[Objectif]\n${opts.goal}`;
    const result = await runAgenticLoop({
      goal: wsGoal,
      user_id: "bibi",
      conversation_id: convId,
      driver,
      signal: opts.signal,
      maxIterations: opts.maxAgentIterations,
      toolSpecs: opts.testMode ? undefined : buildEngineToolSpecs(),
      dispatch: opts.testMode ? mockDispatch : opts.dispatch,
      recorder: dbRecorder(agRun.id),
      onToolEvent: (e) => {
        const label = e.tool_id ?? e.fn_name;
        const v = e.blocked_by_safety ? "🛡️ bloqué" : e.ok ? "✓" : `✗ ${(e.error ?? "").slice(0, 80)}`;
        push(`\n  🔧 ${label} ${v}`);
      },
    });
    opts.emit({ type: "engine.phase", runId: run.id, phase: "execute", status: result.status === "done" ? "done" : "error" });

    if (result.final_text) push(`\n\n${result.final_text}`);

    // ── PHASE 3 — REVUE (council) + PHASE 4 — LIVRAISON (patch) ──────────────
    let patchId: string | null = null;
    if (!opts.testMode && result.status === "done") {
      const diff = await getRepoStagedDiff(ws.repoPath).catch(() => "");
      if (diff.trim().length === 0) {
        push("\n\n📦 Aucune modification de fichier — rien à livrer.");
      } else {
        const patch = createPatchProposal({
          projectId: ws.projectId,
          title: opts.goal.slice(0, 120),
          diffText: diff,
          author: "boby-engine",
        });
        patchId = patch.id;
        updateEngineRun(run.id, { patch_proposal_id: patch.id, status: "reviewing", phase: "review" });
        push(`\n\n📦 Patch produit (${diff.split("\n").length} lignes).`);

        // Revue croisée claude + codex (CLI gratuit), si activée.
        if (isEngineReviewEnabled() && (opts.participants ?? []).length > 0) {
          opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "started" });
          push("\n🔬 Revue croisée du council…");
          try {
            const review = await reviewPatchWithCouncil({
              patch,
              projectId: ws.projectId,
              agents: ["claude", "codex"],
            });
            const votes = review.session.votes.map((v) => `${v.agent}:${v.verdict}`).join(", ");
            push(`\n   Verdict : **${review.verdict}** (${votes})`);
            opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "done" });
          } catch (err) {
            push(`\n   _(revue indisponible : ${err instanceof Error ? err.message : String(err)})_`);
            opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "error" });
          }
        }

        opts.emit({ type: "engine.phase", runId: run.id, phase: "deliver", status: "started" });
        push(
          `\n\n✅ **Livrable prêt** — patch \`${patch.id.slice(0, 8)}\` dans le projet \`${ws.slug}\`. ` +
            `Tu restes seul à décider : approuve puis applique ` +
            `(POST /api/patches/${patch.id}/approve → /apply, ou via l'UI projets).`,
        );
        opts.emit({ type: "engine.phase", runId: run.id, phase: "deliver", status: "done" });
      }
    }

    updateEngineRun(run.id, {
      status: result.status === "done" ? "done" : "error",
      phase: "deliver",
      patch_proposal_id: patchId,
      error: result.status === "done" ? null : result.error ?? result.status,
      finished_at: new Date().toISOString(),
    });
    log("engine", { run_id: run.id, status: result.status, patch: patchId });
    return finish(result.status === "done" ? "done" : "error");
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    insertAuditEvent("engine.error", "engine", { run_id: run.id, error: m.slice(0, 300) });
    push(`\n\n⚠️ Erreur moteur : ${m}`);
    updateEngineRun(run.id, { status: "error", error: m.slice(0, 500), finished_at: new Date().toISOString() });
    return finish("error");
  }
}
