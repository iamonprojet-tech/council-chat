// Boby builder — orchestrateur du MOTEUR multi-IA générique « tâche → livrable ».
//
// Pipeline en 4 phases : PLAN (council) → EXÉCUTION (agent sur workspace réel) →
// REVUE (council relit le diff) → LIVRAISON (patch que Bibi approuve).
//
// Ne throw JAMAIS : toute issue est capturée → bulle + engine.phase + état DB.
// Garde-fous : ASI01 sur le goal ET le plan (defense-in-depth, en plus de l'ASI01
// par appel d'outil dans loop.ts) ; le src/server/safety/ n'est que CONSOMMÉ.
// Injectable (driver/dispatch/workspaceProvider) → testable sans réseau ni git.

import type { Emit } from "../protocol.ts";
import type { Connector } from "../connectors/types.ts";
import type { ToolDriver } from "../agentic/driver.ts";
import { resolveDriver } from "../agentic/driver.ts";
import { runEnginePlan } from "./planner.ts";
import { runAgenticLoop, type LoopDispatchFn } from "../agentic/loop.ts";
import { createRun } from "../agentic/store.ts";
import { dbRecorder } from "../agentic/run_recorder.ts";
import { insertMessage, updateMessage, insertAuditEvent, createPatchProposal } from "../db.ts";
import { collectWorkspaceDiffInSandbox } from "../projects/workspace-sandbox.ts";
import { reviewPatchWithCouncil } from "../projects/review.ts";
import { resolveReviewers, getConfiguredReviewers, connectorLineage, availableReviewers } from "../jobs/council_review.ts";
import { detect as detectAsi01 } from "../safety/asi01_detector.ts";
import { closeFilesystemAdapter } from "../mcp/gateway/state.ts";
import { withMemoryPrefix } from "../memory/inject.ts";
import { withBobyContextPrefix } from "../prompts/boby_context.ts";
import { isEngineReviewEnabled, isEnginePlanApprovalEnabled } from "./config.ts";
import { createPlanConfirm } from "./plan_approval.ts";
import { runWorkspaceVerify, isVerifyEnabled, type VerifyResult } from "./verify_step.ts";
import { runVerifyFixLoop, getAutofixMaxAttempts, buildFixGoal } from "./autofix.ts";
import {
  createEngineRun,
  updateEngineRun,
  getEngineRun,
  countActiveForProject,
  type EngineRunRow,
  type EnginePhase,
  type EngineRunStatus,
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
import { isAutonomyHalted } from "../autonomy/halt.ts";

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
  /** PR#3 — utilisateur (pour la confirmation HMAC du plan). Défaut "bibi". */
  userId?: string;
  /**
   * PR#3 — reprise après approbation du plan : réutilise un run EXISTANT, saute
   * la Phase 1 (planification) ET la pause d'approbation, et exécute directement
   * avec `approvedPlan`. Signal canonique d'un resume.
   */
  resumeRunId?: string;
  /** PR#3 — plan déjà approuvé à réinjecter (resume). Vide ⇒ exécution directe. */
  approvedPlan?: string;
  // Injection tests (défauts = impls réelles) :
  driver?: ToolDriver;
  dispatch?: LoopDispatchFn;
  workspaceProvider?: (o: {
    projectId?: string | null;
    goal: string;
    runId: string;
  }) => Promise<EngineWorkspace>;
  /** Injection tests (4.1) : runner de vérification. Défaut runWorkspaceVerify. */
  verifyRunner?: (repoPath: string, signal?: AbortSignal) => Promise<VerifyResult>;
  /** Injection tests : collecte du diff. En production, exclusivement sandbox. */
  diffCollector?: (repoPath: string) => Promise<string>;
}

// Dry-run : aucun outil réel exécuté.
const mockDispatch: LoopDispatchFn = async (tool_id, args) => ({
  ok: true,
  data: { mock: true, tool_id, echoed_args: args },
});

// testMode : workspace factice (PAS de provisionProjectWorkspace / git init réel).
const stubWorkspace = async (): Promise<EngineWorkspace> => ({
  projectId: "test-mode",
  slug: "test-mode",
  repoPath: "/tmp/boby-engine-testmode",
  targetRepoPath: "/tmp/boby-engine-testmode-target",
  baseRef: "0000000000000000000000000000000000000000",
  created: true,
});

export async function runEngine(opts: RunEngineOptions): Promise<EngineRunRow> {
  // PR#3 — resume : réutilise le run en pause (sinon en crée un neuf).
  const existing = opts.resumeRunId ? getEngineRun(opts.resumeRunId) : null;
  // Anti run-fantôme (revue H2) : un resume sur un run disparu NE doit PAS créer
  // un nouveau run silencieusement. On rejette en amont (le caller gère le 409).
  if (opts.resumeRunId && !existing) {
    throw new Error(`resume impossible : engine run ${opts.resumeRunId} introuvable`);
  }
  // Invariant resume (revue Codex M-2) : runEngine n'a pas confiance dans l'appelant
  // — un resume n'est légitime QUE sur un run réellement en attente d'approbation.
  // Défense en profondeur en plus du gate decidePlan de la route.
  if (existing && (existing.status !== "awaiting_plan_approval" || !existing.confirm_id)) {
    throw new Error(
      `resume refusé : run ${existing.id} n'est pas en attente d'approbation (status=${existing.status})`,
    );
  }
  const run =
    existing ??
    createEngineRun({
      conversation_id: opts.conversationId,
      goal: opts.goal,
      project_id: opts.projectId ?? null,
      test_mode: opts.testMode === true,
    });
  insertAuditEvent(existing ? "engine.resume" : "engine.start", "engine", {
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
  // Persistance best-effort : ne JAMAIS laisser un updateEngineRun throw casser
  // le contrat "ne throw jamais".
  const safeUpdate = (
    patch: Partial<{ status: EngineRunStatus; phase: EnginePhase; project_id: string | null; agentic_run_id: string | null; patch_proposal_id: string | null; confirm_id: string | null; error: string | null; finished_at: string | null }>,
  ): void => {
    try {
      updateEngineRun(run.id, patch);
    } catch (e) {
      log("engine", { run_id: run.id, persist_error: e instanceof Error ? e.message : String(e) });
    }
  };
  const finish = (status: "done" | "error"): EngineRunRow => {
    try {
      updateMessage(msg.id, { content, status });
    } catch { /* bulle best-effort */ }
    opts.emit({ type: "message.done", messageId: msg.id, status });
    return getEngineRun(run.id) ?? run;
  };
  // PR#3 — fin sur pause d'approbation : la bulle reste lisible ("done"), mais le
  // run garde son status 'awaiting_plan_approval' (posé par createPlanConfirm).
  const finishPaused = (): EngineRunRow => {
    try {
      updateMessage(msg.id, { content, status: "done" });
    } catch { /* bulle best-effort */ }
    opts.emit({ type: "message.done", messageId: msg.id, status: "done" });
    return getEngineRun(run.id) ?? run;
  };

  // convId scopé (défini dès qu'on connaît le run) — fermé en finally (anti-fuite).
  const convId = engineConvId(run.id);
  try {
    // ── SÉCURITÉ — ASI01 sur le goal (defense-in-depth, en plus de loop.ts). ──
    const goalVerdict = detectAsi01(opts.goal);
    if (goalVerdict.level === "high") {
      const reason = `ASI01 high sur l'objectif (hits: ${goalVerdict.hits.map((h) => h.id).join(",")})`;
      push("🛡️ Objectif bloqué par la sécurité (ASI01). Reformule sans instruction dangereuse.");
      insertAuditEvent("engine.safety_blocked", "engine", { run_id: run.id, where: "goal", hits: goalVerdict.hits.map((h) => h.id) });
      safeUpdate({ status: "error", error: reason, finished_at: new Date().toISOString() });
      return finish("error");
    }

    // ── KILL-SWITCH GLOBAL (autonomy.halt) — audit Codex HIGH. ──
    // Les sous-appels runAgenticLoop sont déjà gardés, mais les phases plan /
    // workspace / verify / review du moteur ne le seraient pas → on fige le
    // moteur ENTIER (start ET resume) dès l'entrée si le kill-switch est posé.
    if (isAutonomyHalted()) {
      push("\n⛔ Autonomie suspendue (kill-switch global « autonomy.halt »). Moteur arrêté.");
      insertAuditEvent("engine.halted", "engine", { run_id: run.id });
      safeUpdate({ status: "error", error: "autonomy.halt actif", finished_at: new Date().toISOString() });
      return finish("error");
    }

    // ── RESUME (PR#3) — sortir d'awaiting_plan_approval TÔT (sync, revue H1) +
    //    re-scanner ASI01 le plan APPROUVÉ (defense-in-depth, revue CRITICAL-2 :
    //    le plan a transité par la DB depuis le 1er scan). ──
    if (opts.resumeRunId) {
      safeUpdate({ status: "planning", confirm_id: null });
      if (opts.approvedPlan) {
        const v = detectAsi01(opts.approvedPlan);
        if (v.level === "high") {
          insertAuditEvent("engine.safety_blocked", "engine", { run_id: run.id, where: "approved_plan_resume", hits: v.hits.map((h) => h.id) });
          push("🛡️ Plan approuvé bloqué par la sécurité (ASI01) au resume. Exécution annulée.");
          safeUpdate({ status: "error", error: "ASI01 high sur le plan approuvé (resume)", finished_at: new Date().toISOString() });
          return finish("error");
        }
      }
    }

    // ── Garde anti-conflit ATOMIQUE (event-loop) : check puis réserve en sync,
    //    avant tout await, pour qu'un run concurrent sur le même projet voie
    //    celui-ci comme actif (status='planning'). ──
    //    (Sur resume, ce run est déjà réservé/awaiting → on SAUTE la garde, sinon
    //    countActiveForProject se compterait lui-même et avorterait.)
    if (opts.projectId && !opts.resumeRunId) {
      if (countActiveForProject(opts.projectId) > 0) {
        push("⚠️ Un autre run du moteur tourne déjà sur ce projet. Attends qu'il finisse.");
        safeUpdate({ status: "aborted", error: "run concurrent sur le projet", finished_at: new Date().toISOString() });
        return finish("error");
      }
      safeUpdate({ status: "planning" }); // réserve (sync, avant le 1er await)
    }

    // ── PHASE 1 — PLAN (council, plusieurs IA). Skippée sur resume (le plan est
    //    déjà approuvé et fourni via opts.approvedPlan). ──
    let planText = opts.approvedPlan ?? "";
    const conns = opts.participants ?? [];
    if (!opts.resumeRunId && !opts.testMode && conns.length > 0 && !opts.signal?.aborted) {
      safeUpdate({ status: "planning", phase: "plan" });
      opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "started" });
      push("🧠 Le council planifie…");
      try {
        const planned = await runEnginePlan({ goal: opts.goal, participants: conns, signal: opts.signal, onProgress: (l) => push(l) });
        // ASI01 sur le plan produit (un plan peut contenir des directives cachées).
        const planVerdict = detectAsi01(planned.plan);
        if (planVerdict.level === "high") {
          insertAuditEvent("engine.safety_blocked", "engine", { run_id: run.id, where: "plan", hits: planVerdict.hits.map((h) => h.id) });
          push("\n_(Plan écarté : contenu signalé par ASI01 — exécution directe sur l'objectif.)_\n");
        } else {
          planText = planned.plan;
          const who = [planned.chefId, ...planned.auditorIds].join(" + ");
          push(`\n\n📋 **Plan** (${who}) :\n${planText}\n`);
        }
        opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "done" });
      } catch (err) {
        // Plan non-fatal : fallback exécution directe.
        insertAuditEvent("engine.plan_error", "engine", { run_id: run.id, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
        push(`\n_(Planification indisponible — exécution directe.)_\n`);
        opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "error" });
      }
    }

    // ── PHASE 1.5 — PAUSE D'APPROBATION (PR#3, gated OFF) ───────────────────
    //    Si l'approbation est activée, on s'ARRÊTE ici : le run passe en
    //    'awaiting_plan_approval' avec un pending_confirm HMAC. L'exécution réelle
    //    (chemin executor host-spawn, audit egress NO-GO) n'a lieu qu'après POST
    //    /approve-plan → resume. FAIL-CLOSED (revue Codex HIGH-1) : on pause MÊME
    //    sans plan formel (ex. run REST sans participants) — sinon plan_approval
    //    ON laisserait fuir l'exécution non-approuvée. planText peut être "" (on
    //    approuve alors l'exécution de l'objectif). Skippé sur resume/testMode.
    //    Flag OFF (défaut) ⇒ branche morte (0 régression).
    if (
      !opts.resumeRunId &&
      !opts.testMode &&
      isEnginePlanApprovalEnabled() &&
      !opts.signal?.aborted
    ) {
      createPlanConfirm(run, planText, opts.goal, opts.userId ?? "bibi");
      // Le message affiché à Bibi ne doit pas contenir d'instruction machine :
      // « POST /api/engine/runs/<id>/approve-plan » fuitait tel quel dans le
      // chat (audit ticket unique 2026-08-10, P1 #17). L'approbation se fait
      // par le bouton du panneau Moteur, qui lit le run en attente.
      push(
        `\n\n⏸️ **Plan en attente d'approbation.** ` +
          `Ouvre le panneau **Moteur** pour l'approuver ou le refuser.`,
      );
      return finishPaused();
    }

    // ── PHASE 2 — EXÉCUTION sur workspace réel ──────────────────────────────
    push("\n📂 Préparation du workspace…");
    const provider = opts.workspaceProvider ?? (opts.testMode ? stubWorkspace : ensureEngineWorkspace);
    const ws = await provider({ projectId: opts.projectId, goal: opts.goal, runId: run.id });
    safeUpdate({ project_id: ws.projectId, status: "executing", phase: "execute" });
    push(` ${ws.created ? "workspace créé" : "projet ciblé"} : \`${ws.slug}\`\n`);

    // Re-check halt entre la phase PLAN et la phase EXÉCUTION (audit Codex) :
    // un halt posé pendant la planification ne doit pas laisser démarrer
    // l'exécution agentique sur le workspace réel.
    if (isAutonomyHalted()) {
      insertAuditEvent("engine.halted", "engine", { run_id: run.id, phase: "pre_execute" });
      push("\n⛔ Autonomie suspendue (kill-switch global « autonomy.halt »). Moteur arrêté avant l'exécution.");
      safeUpdate({ status: "error", phase: "execute", error: "autonomy.halt actif", finished_at: new Date().toISOString() });
      return finish("error");
    }
    if (opts.signal?.aborted) {
      safeUpdate({ status: "aborted", phase: "execute", finished_at: new Date().toISOString() });
      push("\n⏹️ Interrompu.");
      return finish("error");
    }

    const driver = opts.driver ?? resolveDriver({ timeoutMs: 240_000 });
    if (!driver) {
      push("\n⚠️ Aucun driver agentique (CLI Max indisponible et pas de clé OpenRouter).");
      safeUpdate({ status: "error", phase: "execute", error: "driver indisponible", finished_at: new Date().toISOString() });
      return finish("error");
    }

    prepareAgentWorkspace(convId, ws.repoPath);
    opts.emit({ type: "engine.phase", runId: run.id, phase: "execute", status: "started" });
    push(`\n🤖 L'agent (${driver.model}) travaille…\n`);

    const agRun = createRun({ user_id: "bibi", conversation_id: convId, goal: opts.goal, model: driver.model });
    safeUpdate({ agentic_run_id: agRun.id });

    // P4 — Contexte de Bibi : préférences/constitution (global) + mémoire du
    // projet ciblé. L'agent agit "à la boby" (connaît tes patterns), pas en agent
    // générique. testMode skip (pas de DB de contexte). touch:false (lecture seule).
    let ctxBlock = "";
    if (!opts.testMode) {
      const parts: string[] = [];
      const bc = withBobyContextPrefix("").trim();
      if (bc) parts.push(bc);
      if (ws.projectId) {
        const mc = withMemoryPrefix("", ws.projectId, { touch: false }).trim();
        if (mc) parts.push(mc);
      }
      if (parts.length > 0) ctxBlock = `\n\n[Contexte boby — préférences & mémoire]\n${parts.join("\n\n")}`;
    }
    const planBlock = planText ? `\n\n[Plan validé par le council — suis-le]\n${planText}` : "";
    const wsGoal = `${buildWorkspaceSystemPrefix(ws)}${ctxBlock}${planBlock}\n\n[Objectif]\n${opts.goal}`;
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
    const execOk = result.status === "done";
    opts.emit({ type: "engine.phase", runId: run.id, phase: "execute", status: execOk ? "done" : "error" });
    if (result.final_text) push(`\n\n${result.final_text}`);

    // ── PHASE 2.5 — VERIFY + AUTO-FIX (4.1) : lance les tests/build, et si rouge,
    //    re-exécute l'agent avec la sortie d'échec → re-verify, borné
    //    (engine.autofix.max_attempts, défaut 2). « Itère jusqu'au vert ». La
    //    livraison reste gatée par Bibi ; chaque tour de fix est borné par le
    //    kill-switch coût (6.A.1). ──
    if (!opts.testMode && execOk && isVerifyEnabled()) {
      opts.emit({ type: "engine.phase", runId: run.id, phase: "verify", status: "started" });
      push("\n\n🧪 Vérification (tests/build)…");
      try {
        const verifyRunner = opts.verifyRunner ?? runWorkspaceVerify;
        const fix = await runVerifyFixLoop({
          maxAttempts: getAutofixMaxAttempts(),
          signal: opts.signal,
          verify: (sig) => verifyRunner(ws.repoPath, sig),
          buildFixGoal: (v, n) => buildFixGoal(buildWorkspaceSystemPrefix(ws), v, n),
          reExecuteAgent: async (fixGoal, n) => {
            push(`\n\n🔧 Auto-fix (tentative ${n})…\n`);
            const fixRun = createRun({ user_id: "bibi", conversation_id: convId, goal: fixGoal, model: driver.model });
            const r = await runAgenticLoop({
              goal: fixGoal,
              user_id: "bibi",
              conversation_id: convId,
              driver,
              signal: opts.signal,
              maxIterations: opts.maxAgentIterations,
              toolSpecs: buildEngineToolSpecs(),
              dispatch: opts.dispatch,
              recorder: dbRecorder(fixRun.id),
              onToolEvent: (e) => {
                const label = e.tool_id ?? e.fn_name;
                const v = e.blocked_by_safety ? "🛡️ bloqué" : e.ok ? "✓" : `✗ ${(e.error ?? "").slice(0, 80)}`;
                push(`\n  🔧 ${label} ${v}`);
              },
            });
            insertAuditEvent("engine.autofix", "engine", { run_id: run.id, attempt: n, fix_status: r.status, agentic_run_id: fixRun.id });
            return { status: r.status };
          },
          onEvent: (e) => {
            if (e.kind !== "verify" || !e.verify) return;
            const v = e.verify;
            if (!v.ran) {
              push(` ${v.summary}.`);
              return;
            }
            const tail = v.summary.slice(-500).trim();
            const iso = v.isolated ? "🔒 isolé" : "⚠️ hôte";
            const att = e.attempt > 0 ? ` (après fix ${e.attempt})` : "";
            push(`\n   \`${v.command}\`${att} (${iso}) → ${v.ok ? "✅ PASS" : "❌ ÉCHEC"}${tail ? `\n   \`\`\`\n${tail}\n   \`\`\`` : ""}`);
            insertAuditEvent("engine.verify", "engine", { run_id: run.id, command: v.command, ok: v.ok, isolated: v.isolated, attempt: e.attempt });
          },
        });
        if (fix.attempts > 0) {
          push(`\n   ↳ auto-fix : ${fix.attempts} tentative(s) → ${fix.outcome === "pass" ? "✅ vert" : "toujours rouge, livraison gatée (revue humaine)"}.`);
        }
        // verify null (jamais lancé / aborté avant le 1er run) = PAS un succès :
        // statut de phase "error", pas un "done" trompeur (fix audit, cosmétique —
        // ne gate pas la livraison qui dépend d'execOk).
        const finalOk = fix.verify?.ok ?? false;
        opts.emit({ type: "engine.phase", runId: run.id, phase: "verify", status: finalOk ? "done" : "error" });
      } catch (err) {
        insertAuditEvent("engine.verify_error", "engine", { run_id: run.id, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
        push("\n   _(vérification indisponible)_");
        opts.emit({ type: "engine.phase", runId: run.id, phase: "verify", status: "error" });
      }
    }

    // ── PHASE 3 — REVUE (council) + PHASE 4 — LIVRAISON (patch). Seulement si
    //    l'exécution a réussi. testMode = pas de diff/patch réel. ──
    let patchId: string | null = null;
    if (!opts.testMode && execOk) {
      let diff = "";
      let diffFailed = false;
      try {
        const diffCollector = opts.diffCollector ?? collectWorkspaceDiffInSandbox;
        diff = await diffCollector(ws.repoPath);
      } catch (e) {
        diffFailed = true; // ex: ERR_CHILD_PROCESS_STDIO_MAXBUFFER (diff >10MB)
        insertAuditEvent("engine.diff_error", "engine", { run_id: run.id, error: e instanceof Error ? e.message : String(e) });
      }
      if (diffFailed) {
        push("\n\n⚠️ Diff illisible (trop volumineux ?) — pas de livraison automatique. Inspecte le workspace manuellement.");
      } else if (diff.trim().length === 0) {
        push("\n\n📦 Aucune modification de fichier — rien à livrer.");
      } else {
        const patch = createPatchProposal({
          projectId: ws.projectId,
          title: opts.goal.slice(0, 120),
          diffText: diff,
          baseRef: ws.baseRef,
          author: "boby-engine",
        });
        patchId = patch.id;
        safeUpdate({ patch_proposal_id: patch.id, status: "reviewing", phase: "review" });
        push(`\n\n📦 Patch produit (${diff.split("\n").length} lignes).`);

        // Revue croisée claude + codex (CLI gratuit), si activée. Non-fatale :
        // le patch est livré même si la revue échoue (verdict informatif).
        if (isEngineReviewEnabled() && conns.length > 0) {
          opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "started" });
          push("\n🔬 Revue croisée du council…");
          try {
            // 2.3 — revue DÉCORRÉLÉE : on garantit ≥1 reviewer d'une lignée
            // absente du planner (conns = participants du plan). Casse la revue
            // corrélée (le hardcode claude+codex était souvent = au pool du plan).
            const plannerLineages = conns.map((c) => connectorLineage(c.id));
            const { reviewers, correlated, lineages } = resolveReviewers({
              plannerLineages,
              configured: getConfiguredReviewers(),
              available: availableReviewers(),
            });
            if (correlated) {
              insertAuditEvent("engine.review.correlated", "engine", {
                run_id: run.id, patch_id: patch.id, planner_lineages: [...new Set(plannerLineages)], reviewers,
              });
              push(`\n   ⚠️ Revue non décorrélée (aucune lignée disjointe dispo) — verdict à prendre avec recul.`);
            }
            const review = await reviewPatchWithCouncil({ patch, projectId: ws.projectId, agents: reviewers });
            const votes = review.session.votes.map((v) => `${v.agent}:${v.verdict}`).join(", ");
            push(`\n   Verdict : **${review.verdict}** (${votes}) · lignées : ${lineages.join("+")}`);
            insertAuditEvent("engine.review", "engine", { run_id: run.id, patch_id: patch.id, verdict: review.verdict, reviewers, lineages });
            opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "done" });
          } catch (err) {
            insertAuditEvent("engine.review_error", "engine", { run_id: run.id, patch_id: patch.id, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
            push(`\n   _(revue indisponible — patch livré sans verdict.)_`);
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

    // ── État final cohérent (fix review adversariale) ──
    //  - exécution KO        → error / phase=execute.
    //  - OK + patch livré    → done  / phase=deliver.
    //  - OK + rien à livrer  → done  / phase=execute (pas de "deliver" trompeur).
    const finalStatus: "done" | "error" = execOk ? "done" : "error";
    const finalPhase: EnginePhase = !execOk ? "execute" : patchId ? "deliver" : "execute";
    safeUpdate({
      status: finalStatus,
      phase: finalPhase,
      patch_proposal_id: patchId,
      error: execOk ? null : (result.error ?? result.status).slice(0, 500),
      finished_at: new Date().toISOString(),
    });
    log("engine", { run_id: run.id, status: finalStatus, phase: finalPhase, patch: patchId });
    return finish(finalStatus);
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    try { insertAuditEvent("engine.error", "engine", { run_id: run.id, error: m.slice(0, 300) }); } catch { /* best-effort */ }
    push(`\n\n⚠️ Erreur moteur : ${m}`);
    safeUpdate({ status: "error", error: m.slice(0, 500), finished_at: new Date().toISOString() });
    return finish("error");
  } finally {
    // Anti-fuite : ferme l'adapter filesystem scopé de ce run (subprocess).
    if (!opts.testMode) {
      try { await closeFilesystemAdapter(convId); } catch { /* best-effort */ }
    }
  }
}
