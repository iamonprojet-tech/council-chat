// Boby builder — Routes du moteur multi-IA générique (mode 'projet').
//
//   POST /api/engine/run               → lance un engine run (gated engine.enabled,
//                                         test_mode=dry-run). Le streaming live passe
//                                         par la WebSocket (mode 'projet') ; cette
//                                         route est un déclencheur/écho non-streamé.
//   GET  /api/engine/runs?conversation_id= → liste les runs (panneau).
//   GET  /api/engine/runs/:id          → un run (status + phase courante).
//   POST /api/engine/runs/:id/approve-plan → approuve le plan council (Phase1) et
//                                         déclenche l'exécution (Phase2). [P2]
//   POST /api/engine/runs/:id/stop     → arrête UNE mission (cf. stop.ts).
//   POST /api/engine/audit-self        → auto-audit de boby sur son clone isolé (mode 'audit').
//   POST /api/engine/evolve-self       → « Faire évoluer Boby » : objectif obligatoire
//                                         (20..4000), même clone isolé, mode 'evolution'.
//
// Calqué sur agentic/routes.ts. Gating par le setting `engine.enabled` (défaut OFF).

import { createHash } from "node:crypto";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Emit } from "../protocol.ts";
import { runEngine } from "./run_engine.ts";
import { withMissionIdentityBadge } from "../continuity/policy.ts";
import { isEngineEnabled, selfAuditGovernanceError } from "./config.ts";
import { stopEngineRun } from "./stop.ts";
import { isEngineShuttingDown } from "./runtime.ts";
import { getEngineRun, listActiveEngineRuns, listEngineRuns, updateEngineRun, countActiveForProject } from "./store.ts";
import {
  decidePlan,
  getVerifiedPendingPlan,
  isLegacyPendingPlanUpgradeAvailable,
  isPlanConfirmReissueAvailable,
  reissueExpiredPlanConfirm,
  isWorkspaceRetryPlanAvailable,
  migrateLegacyPendingPlan,
  prepareNewProjectRecoveryPlan,
  prepareWorkspaceRetryPlan,
} from "./plan_approval.ts";
import { ensureSelfAuditWorkspace, releaseSelfAudit, tryAcquireSelfAudit, SELF_AUDIT_GOAL, SELF_PROJECT_SLUG } from "./self_audit.ts";
import { getEnabledConnectors, getOperationalConnectors } from "../connectors/registry.ts";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import { createConversation, getConversation, getProject, getProjectBySlug, insertAuditEvent } from "../db.ts";
import {
  inspectWorkspaceCleanliness,
  inspectProjectWorkspaceCleanliness,
  isWorkspaceDirtyErrorMessage,
  projectRepoPath,
  stashWorkspaceChanges,
  WORKSPACE_DIRTY_ERROR_CODE,
  WorkspaceDirtyError,
} from "./workspace_context.ts";
import { extractEnginePlanPreview } from "./plan_preview.ts";
import { listMessages, db, getPatchProposal, getLatestCouncilVerdict } from "../db.ts";
import { spawn } from "node:child_process";
import { setSetting } from "../db.ts";
import { assertProjectRepoAllowed } from "../projects/guards.ts";
import { hostWorktreeEnabled } from "../executor.ts";
import { goalFingerprint } from "../audit_goal.ts";
import { missionCost } from "../billing/task_cost.ts";
import { decisionEffectState } from "../effect_log.ts";

// Emit no-op pour POST /api/engine/run (déclencheur dry-run/test, non-streamé).
// approve-plan, lui, streame l'exécution post-approbation via `broadcast` (la WS).
const noopEmit: Emit = () => {};
// Un run moteur réel doit pouvoir lire, éditer, tester puis conclure. Le plafond
// agentique générique de 8 tours coupait régulièrement l'auto-audit après son
// dernier outil, avant la réponse finale. Le cap reste dur et borné.
export const ENGINE_MAX_AGENT_ITERATIONS = 16;
/** SELF_EVOLUTION_INTAKE_V1 — bornes de l'objectif d'évolution (validées côté serveur). */
export const EVOLUTION_GOAL_MIN = 20;
export const EVOLUTION_GOAL_MAX = 4000;

// Identité de l'appelant (single-user boby : "bibi" par défaut). Même idiome que
// agentic/routes.ts — utilisé pour le user_id de la confirmation HMAC du plan.
function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

/** S.3 — la mission de l'appelant, sinon null : la route répond 404 sans révéler qu'elle existe. */
function ownedEngineRun(id: string, req: FastifyRequest) {
  const run = getEngineRun(id);
  return run && run.user_id === userIdFromReq(req) ? run : null;
}

function presentEngineRun(
  run: NonNullable<ReturnType<typeof getEngineRun>>,
  user_id = "bibi",
) {
  const project = run.project_id ? getProject(run.project_id) : null;
  const messagePlanPreview = [...listMessages(run.conversation_id)]
    .reverse()
    .map((message) => extractEnginePlanPreview(message.content))
    .find((preview) => preview !== null) ?? null;
  // En attente, seule la copie HMAC V2 doit être affichée comme approuvable.
  // Un vieux texte de chat ne doit pas rendre cliquable un confirm legacy.
  const verifiedPendingPlan = run.status === "awaiting_plan_approval"
    ? getVerifiedPendingPlan(run, user_id)
    : null;
  const plan_preview = run.status === "awaiting_plan_approval"
    ? verifiedPendingPlan === ""
      ? "Exécution directe de l'objectif (aucun plan council n'a été produit)."
      : verifiedPendingPlan
    : messagePlanPreview;
  return {
    ...withMissionIdentityBadge(run),
    plan_preview,
    // BOBY-AUDIT-0004 : l'interface ne doit jamais présenter comme « plan du
    // council » une exécution directe produite faute de participant. Le champ
    // est explicite au lieu de se déduire d'une phrase.
    planned_by_council: run.status === "awaiting_plan_approval"
      ? typeof verifiedPendingPlan === "string" && verifiedPendingPlan.length > 0
      : null,
    legacy_plan_upgrade_available: isLegacyPendingPlanUpgradeAvailable(run, user_id),
    // BOBY-AUDIT-0003 : une demande d'approbation expirée est réémissible ;
    // l'interface doit le montrer au lieu de laisser un bouton qui détruit la mission.
    plan_confirm_reissue_available: isPlanConfirmReissueAvailable(run, user_id),
    error_code: isWorkspaceDirtyErrorMessage(run.error) ? WORKSPACE_DIRTY_ERROR_CODE : null,
    workspace_retry_available: isWorkspaceRetryPlanAvailable(run, user_id),
    project_name: project?.name ?? null,
    project_slug: project?.slug ?? null,
    ...missionCost(run.id),
    // Plan v3 : premier effet parti de la mission (null : aucun) ; result_to_verify vient du run.
    effect_started_at: decisionEffectState({ conversation_id: `engine:${run.id}` }, "", false).effect_started_at,
  };
}

// `broadcast` = l'emit WebSocket (app.ts) : approve-plan streame les phases du moteur
// post-approbation à tous les clients. INVARIANT single-user (boby = Bibi) : la WS n'est
// pas scopée par conversation/user — acceptable en mono-utilisateur, mais à scoper
// (userId/conversationId) AVANT tout multi-user/invité (TODO bloquant). engine.phase ne
// porte qu'un runId+phase ; routing.* porte un `reason` (déjà diffusé en mode boby via runTurn).
export function registerEngineRoutes(app: FastifyInstance, broadcast: Emit): void {
  app.post("/api/engine/run", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      goal?: string;
      conversation_id?: string;
      project_id?: unknown;
      test_mode?: boolean;
      access_mode?: unknown;
    };
    if (typeof b.goal !== "string" || b.goal.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "goal requis" });
    }
    if (
      b.project_id !== undefined &&
      b.project_id !== null &&
      (typeof b.project_id !== "string" || b.project_id.length === 0)
    ) {
      return reply.code(400).send({ ok: false, error: "project_id invalide" });
    }
    if (
      b.access_mode !== undefined &&
      b.access_mode !== "READ_ONLY" &&
      b.access_mode !== "WRITE"
    ) {
      return reply.code(400).send({ ok: false, error: "access_mode invalide" });
    }
    const test_mode = b.test_mode === true;
    if (!isEngineEnabled() && !test_mode) {
      return reply.code(403).send({
        ok: false,
        error:
          "moteur builder désactivé (engine.enabled=false). " +
          "Passe test_mode=true pour un dry-run, ou active le flag.",
      });
    }
    // La conversation doit exister (insertMessage a une FK). Si l'appelant n'en
    // fournit pas une valide, on en crée une vraie (mode 'projet').
    const providedConversation =
      typeof b.conversation_id === "string" && b.conversation_id.length > 0
        ? getConversation(b.conversation_id)
        : null;
    const requestedProjectId = typeof b.project_id === "string" ? b.project_id : null;
    if (providedConversation && "project_id" in b && requestedProjectId !== providedConversation.project_id) {
      return reply.code(409).send({
        ok: false,
        error: "project_id différent de la cible persistée de la conversation",
      });
    }
    const conversation_id =
      providedConversation?.id ??
      createConversation(b.goal.slice(0, 60), "projet", requestedProjectId).id;
    const project_id = providedConversation?.project_id ?? requestedProjectId;
    const run = await runEngine({
      goal: b.goal,
      conversationId: conversation_id,
      projectId: project_id,
      accessMode: b.access_mode === "READ_ONLY" ? "READ_ONLY" : "WRITE",
      emit: noopEmit,
      testMode: test_mode,
      userId: userIdFromReq(req),
      maxAgentIterations: ENGINE_MAX_AGENT_ITERATIONS,
    });
    return reply.send({ ok: true, run: presentEngineRun(run, userIdFromReq(req)) });
  });

  // Missions sur le CLONE ISOLÉ de boby (auto-audit ET évolution) : provisionne
  // le clone, crée une conversation 'projet' qui le cible, et lance le moteur
  // (council plan → agent → council revue → patch). Le live n'est JAMAIS touché ;
  // la livraison reste gatée (approbation du plan puis du patch). Comme
  // approve-plan, l'exécution part EN ARRIÈRE-PLAN (streamée par la WS) →
  // réponse non bloquante. Seule l'intention (mode, titre, objectif) diffère
  // entre les deux routes : mêmes gardes, même verrou, même moteur.
  async function launchSelfMission(
    req: FastifyRequest,
    reply: FastifyReply,
    intent: { mode: "audit" | "evolution"; title: string; goal: string },
  ) {
    const governanceError = selfAuditGovernanceError();
    if (governanceError) {
      return reply.code(403).send({ ok: false, error: governanceError });
    }
    // Kill-switch global : ne pas même provisionner si l'autonomie est suspendue.
    if (isAutonomyHalted()) {
      return reply.code(403).send({ ok: false, error: "autonomie suspendue (kill-switch « autonomy.halt »)." });
    }

    // Anti-concurrence — fenêtre LONGUE : refuser si un run est déjà actif sur
    // boby-self (en attente d'approbation / exécution) — countActiveForProject.
    const selfProject = getProjectBySlug(SELF_PROJECT_SLUG);
    if (selfProject && countActiveForProject(selfProject.id) > 0) {
      return reply.code(409).send({ ok: false, error: "une mission (auto-audit ou évolution) est déjà en cours sur boby-self." });
    }
    // Anti-concurrence — fenêtre COURTE (cross-review HIGH) : verrou SYNCHRONE
    // test-and-set AVANT le 1er await (provisioning), sinon 2 requêtes quasi-
    // simultanées passeraient toutes deux countActiveForProject avant qu'un run
    // soit enregistré, et racreraient sur rmSync/clone du même workspace.
    if (!tryAcquireSelfAudit()) {
      return reply.code(409).send({ ok: false, error: "une mission boby-self est déjà en cours de lancement." });
    }

    let ws;
    try {
      ws = await ensureSelfAuditWorkspace();
    } catch (e) {
      releaseSelfAudit();
      return reply.code(500).send({
        ok: false,
        error: `provision du workspace boby-self échouée : ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    const userId = userIdFromReq(req);
    let conv;
    let participants;
    try {
      conv = createConversation(intent.title, "projet", ws.projectId);
      // SELF_EVOLUTION_INTAKE_V1 — la création d'une mission d'évolution est un
      // événement distinct (l'`engine.start` générique ne dit pas l'intention).
      // Cross-review HIGH : l'objectif est un texte externe libre (secret/PII
      // possibles) et la chaîne d'audit est ancrée en WORM → on n'y copie que son
      // empreinte et sa longueur, jamais le texte.
      if (intent.mode === "evolution") {
        insertAuditEvent("engine.evolve_self", userId, {
          conversation_id: conv.id,
          project_id: ws.projectId,
          mode: intent.mode,
          ...goalFingerprint(intent.goal),
          live_head: ws.baseRef,
        });
      }
      // Council complet pour le plan + la revue (pas de fast-pool : on veut toutes
      // les voix). mock écarté (déjà filtré par hideFromCouncil, défense en plus).
      participants = getOperationalConnectors();
    } catch (e) {
      // Cross-review MEDIUM : tout échec entre l'acquisition du verrou et le
      // transfert de propriété à runEngine (.finally ci-dessous) doit le relâcher,
      // sinon toutes les missions boby-self suivantes répondraient 409 jusqu'au
      // redémarrage.
      releaseSelfAudit();
      return reply.code(500).send({
        ok: false,
        error: `préparation de la mission boby-self échouée : ${e instanceof Error ? e.message : String(e)}`,
      });
    }

    // BOBY-AUDIT-0004 — FAIL-CLOSED : une mission boby-self est annoncée comme
    // PLANIFIÉE PAR LE COUNCIL. Sans participant à l'inférence validée, la phase
    // plan était silencieusement sautée et l'utilisateur se voyait proposer
    // d'approuver une « exécution directe » qu'aucune IA n'avait planifiée.
    // On refuse explicitement, en nommant les candidats et le chemin de
    // validation BORNÉ (une sonde par connecteur, jamais « Tester tous » qui
    // engloberait un connecteur sous kill switch).
    if (participants.length === 0) {
      releaseSelfAudit();
      const candidats = getEnabledConnectors().map((c) => ({
        id: c.id,
        display_name: c.displayName,
        validation_path: `/api/connectors/${c.id}/health`,
      }));
      insertAuditEvent("engine.council_unavailable", userId, {
        mode: intent.mode,
        candidate_count: candidats.length,
      });
      return reply.code(409).send({
        ok: false,
        code: "NO_COUNCIL_PARTICIPANTS",
        error: candidats.length === 0
          ? "Aucun connecteur n'est activé : la planification collective est impossible."
          : "Aucun participant n'a d'inférence validée (l'état de santé expire après 15 minutes " +
            "et n'est pas reconduit automatiquement). Valide au moins un connecteur avant de " +
            "lancer une mission planifiée par le council.",
        council_available: false,
        candidates: candidats,
      });
    }

    // Non bloquant : runEngine NE THROW JAMAIS (run_engine.ts) ; le seul rejet
    // possible est capturé → état DB + event WS (même robustesse qu'approve-plan).
    // Le verrou court est relâché quand le run initial s'achève (à la pause
    // d'approbation pour plan_approval) → countActiveForProject prend le relais.
    void runEngine({
      goal: intent.goal,
      conversationId: conv.id,
      projectId: ws.projectId,
      participants,
      emit: broadcast,
      userId,
      maxAgentIterations: ENGINE_MAX_AGENT_ITERATIONS,
      mode: intent.mode,
    }).catch((e) => {
      const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      broadcast({ type: "error", message: `mission boby-self impossible : ${msg.slice(0, 200)}` });
    }).finally(() => {
      releaseSelfAudit();
    });

    // 202 Accepted : la mission est LANCÉE (le live arrive par la WS, l'état par
    // le polling du panneau). conversation_id → l'UI bascule dessus pour suivre
    // le déroulé et approuver le plan.
    return reply.code(202).send({ ok: true, mode: intent.mode, conversation_id: conv.id, project_id: ws.projectId });
  }

  // Self-audit : objectif par défaut SELF_AUDIT_GOAL (surchargeable).
  app.post("/api/engine/audit-self", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { goal?: string };
    const goal = typeof b.goal === "string" && b.goal.trim().length > 0 ? b.goal.trim() : SELF_AUDIT_GOAL;
    return launchSelfMission(req, reply, { mode: "audit", title: "Auto-audit de boby", goal });
  });

  // SELF_EVOLUTION_INTAKE_V1 — « Faire évoluer Boby » : objectif OBLIGATOIRE et
  // borné, validé ICI (pas seulement dans le navigateur) AVANT les gardes de
  // gouvernance (précédent : /api/engine/run valide le body avant engine.enabled).
  // Le titre de la conversation rend l'évolution reconnaissable ; l'objectif est
  // conservé tel quel (seuls les blancs de bordure sont retirés).
  app.post("/api/engine/evolve-self", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { goal?: unknown };
    const goal = typeof b.goal === "string" ? b.goal.trim() : "";
    if (goal.length === 0) {
      return reply.code(400).send({ ok: false, error: "objectif d'évolution requis." });
    }
    if (goal.length < EVOLUTION_GOAL_MIN) {
      return reply.code(400).send({ ok: false, error: `objectif trop court : ${EVOLUTION_GOAL_MIN} caractères minimum.` });
    }
    if (goal.length > EVOLUTION_GOAL_MAX) {
      return reply.code(400).send({ ok: false, error: `objectif trop long : ${EVOLUTION_GOAL_MAX} caractères maximum.` });
    }
    return launchSelfMission(req, reply, {
      mode: "evolution",
      title: `Évolution de boby — ${goal.replace(/\s+/g, " ").slice(0, 60)}`,
      goal,
    });
  });

  app.get("/api/engine/runs", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { conversation_id?: string; limit?: string; scope?: string };
    const limit = q.limit ? Math.max(1, Math.min(500, Number(q.limit) || 50)) : 50;
    // P1 #20 — `scope=active` liste les missions EN COURS toutes conversations
    // confondues : une mission longue ne doit pas devenir invisible parce que
    // Bibi a changé de conversation.
    if (q.scope === "active") {
      const user_id = userIdFromReq(req);
      return reply.send({
        ok: true,
        runs: listActiveEngineRuns(limit, user_id).map((run) => presentEngineRun(run, user_id)),
      });
    }
    if (typeof q.conversation_id !== "string" || q.conversation_id.length === 0) {
      return reply.code(400).send({ ok: false, error: "conversation_id requis (ou scope=active)" });
    }
    const user_id = userIdFromReq(req);
    return reply.send({
      ok: true,
      runs: listEngineRuns(q.conversation_id, user_id, limit).map((run) => presentEngineRun(run, user_id)),
    });
  });

  // P0 #7 — état de propreté du repo d'un projet, en lecture seule. L'UI
  // l'affiche pour que Bibi sache QUELS fichiers bloquent le clone du moteur,
  // au lieu du seul « repo projet non propre ».
  app.get("/api/engine/workspace-status", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { project_id?: string };
    if (typeof q.project_id !== "string" || q.project_id.length === 0) {
      return reply.code(400).send({ ok: false, error: "project_id requis" });
    }
    try {
      const path = projectRepoPath(q.project_id);
      return reply.send({ ok: true, path, ...(await inspectWorkspaceCleanliness(path)) });
    } catch (err) {
      return reply.code(400).send({ ok: false, error: (err as Error).message });
    }
  });

  // P0 #7 — remisage explicite pour débloquer le moteur. Action MUTANTE :
  // bornée à PROJECTS_ROOT par `stashWorkspaceChanges`, réversible (git stash
  // pop), auditée ici, et confirmée côté UI. Aucun « forcer » n'est exposé :
  // un patch du moteur doit rester basé sur un HEAD exact.
  app.post("/api/engine/workspace-stash", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { project_id?: string; run_id?: string };
    if (typeof b.project_id !== "string" || b.project_id.length === 0) {
      return reply.code(400).send({ ok: false, error: "project_id requis" });
    }
    try {
      if (typeof b.run_id === "string") {
        const run = ownedEngineRun(b.run_id, req);
        if (!run || run.project_id !== b.project_id) {
          return reply.code(400).send({ ok: false, error: "run incompatible avec ce projet" });
        }
      }
      const conflict = listActiveEngineRuns(500).some((run) =>
        run.project_id === b.project_id && run.id !== b.run_id,
      );
      if (conflict) {
        return reply.code(409).send({
          ok: false,
          error: "remisage refusé : un autre run du moteur tourne sur ce projet",
        });
      }
      const path = projectRepoPath(b.project_id);
      const r = await stashWorkspaceChanges(path);
      insertAuditEvent("engine.workspace.stash", userIdFromReq(req), {
        project_id: b.project_id,
        path,
        ok: r.ok,
        detail: r.ok ? r.message : r.error,
      });
      return reply.code(r.ok ? 200 : 400).send(r);
    } catch (err) {
      return reply.code(400).send({ ok: false, error: (err as Error).message });
    }
  });

  // Reprise d'un run déjà payé qui a échoué uniquement sur WORKSPACE_DIRTY.
  // Cette route ne relance aucun connector : elle recrée une confirmation à
  // partir du plan HMAC approuvé, après preuve que le repo est désormais clean.
  app.post(
    "/api/engine/runs/:id/retry-workspace",
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!isEngineEnabled()) {
        return reply.code(403).send({ ok: false, error: "moteur désactivé" });
      }
      const id = (req.params as { id?: string }).id ?? "";
      const body = (req.body ?? {}) as { project_id?: string };
      const run = ownedEngineRun(id, req);
      if (!run) return reply.code(404).send({ ok: false, error: "engine run introuvable" });
      if (!run.project_id) {
        return reply.code(400).send({ ok: false, error: "run sans projet ciblé" });
      }
      // L'ancien format HMAC ne liait pas project_id. La reprise historique est
      // donc une confirmation explicite de la cible affichée, puis la nouvelle
      // confirmation créée par prepareWorkspaceRetryPlan la signe.
      if (body.project_id !== run.project_id) {
        return reply.code(409).send({
          ok: false,
          error: "confirmation explicite du projet ciblé requise",
        });
      }
      try {
        const state = await inspectProjectWorkspaceCleanliness(run.project_id);
        if (!state.clean) throw new WorkspaceDirtyError(state);
      } catch (err) {
        const dirty = err instanceof WorkspaceDirtyError;
        return reply.code(dirty ? 409 : 400).send({
          ok: false,
          code: dirty ? WORKSPACE_DIRTY_ERROR_CODE : "WORKSPACE_PREFLIGHT_FAILED",
          error: err instanceof Error ? err.message : String(err),
          ...(dirty ? { entries: err.state.entries, summary: err.state.summary } : {}),
        });
      }

      const prepared = prepareWorkspaceRetryPlan(id, userIdFromReq(req), body.project_id);
      if (!prepared.ok) return reply.code(409).send(prepared);
      const updated = getEngineRun(id);
      return reply.send({
        ok: true,
        reused_plan: true,
        run: updated ? presentEngineRun(updated, userIdFromReq(req)) : updated,
      });
    },
  );

  // Récupération sûre du plan historique quand la cible d'origine était la
  // mauvaise : nouveau run + nouvelle conversation auto-create, même plan
  // HMAC, zéro connector. Le projet réel n'est créé qu'après réapprobation.
  app.post(
    "/api/engine/runs/:id/recover-plan-new-project",
    async (req: FastifyRequest, reply: FastifyReply) => {
      if (!isEngineEnabled()) {
        return reply.code(403).send({ ok: false, error: "moteur désactivé" });
      }
      const id = (req.params as { id?: string }).id ?? "";
      if (!ownedEngineRun(id, req)) {
        return reply.code(404).send({ ok: false, error: "engine run introuvable" });
      }
      const prepared = prepareNewProjectRecoveryPlan(id, userIdFromReq(req));
      if (!prepared.ok || !prepared.runId || !prepared.conversationId) {
        return reply.code(409).send(prepared);
      }
      const replacement = getEngineRun(prepared.runId);
      return reply.send({
        ok: true,
        reused_plan: true,
        target_kind: "auto_create",
        conversation_id: prepared.conversationId,
        reused_existing_recovery: prepared.reusedExisting === true,
        run: replacement
          ? presentEngineRun(replacement, userIdFromReq(req))
          : replacement,
      });
    },
  );

  app.get("/api/engine/runs/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const run = ownedEngineRun(id, req);
    if (!run) return reply.code(404).send({ ok: false, error: "engine run introuvable" });
    return reply.send({ ok: true, run: presentEngineRun(run, userIdFromReq(req)) });
  });

  // Ce que l'écran doit savoir pour proposer « appliquer » puis « ouvrir le dossier », en un
  // appel : le patch livré, s'il est déjà appliqué, l'avis du council et le dossier du projet.
  app.get("/api/engine/runs/:id/delivery", async (req: FastifyRequest, reply: FastifyReply) => {
    const run = ownedEngineRun((req.params as { id?: string }).id ?? "", req);
    if (!run) return reply.code(404).send({ ok: false, error: "engine run introuvable" });
    const patch = run.patch_proposal_id ? getPatchProposal(run.patch_proposal_id) : null;
    const project = run.project_id ? getProject(run.project_id) : null;
    if (!patch || !project) return reply.send({ ok: true, delivery: null });
    // L'application n'est tracée que dans l'audit (append-only) : c'est la source de vérité.
    const applied = db.prepare("SELECT 1 FROM audit_events WHERE kind = 'patch.applied' AND payload_json LIKE ? LIMIT 1")
      .get(`%"patchId":"${patch.id}"%`) !== undefined;
    return reply.send({
      ok: true,
      delivery: {
        patchId: patch.id,
        status: patch.status,
        verification: patch.verification,
        applied,
        councilVerdict: getLatestCouncilVerdict(patch.id)?.verdict ?? null,
        lines: patch.diff_text.split("\n").length,
        projectId: project.id,
        projectName: project.name,
        projectPath: project.repo_path,
        // L'écran ne propose « sans tests » que si le serveur l'accepterait.
        canApplyUnverified: hostWorktreeEnabled(),
      },
    });
  });

  // Ouvre le dossier du projet dans le Finder. Le serveur tourne sur la machine de
  // l'utilisateur ; ailleurs que sur macOS, l'écran affiche simplement le chemin.
  app.post("/api/projects/:id/reveal", async (req: FastifyRequest, reply: FastifyReply) => {
    const project = getProject((req.params as { id?: string }).id ?? "");
    if (!project) return reply.code(404).send({ ok: false, error: "Projet introuvable" });
    let path: string;
    try { path = assertProjectRepoAllowed(project).repoPathCanonical; }
    catch { return reply.code(409).send({ ok: false, error: "Dossier du projet inaccessible." }); }
    if (process.platform !== "darwin") return reply.send({ ok: false, path, error: "Ouverture automatique disponible sur macOS seulement." });
    spawn("/usr/bin/open", [path], { detached: true, stdio: "ignore" }).unref();
    return reply.send({ ok: true, path });
  });

  // Interrupteur du mode Projet (réglage `engine.enabled`), tracé dans l'audit.
  app.post("/api/settings/engine", async (req: FastifyRequest, reply: FastifyReply) => {
    const { enabled } = (req.body ?? {}) as { enabled?: unknown };
    if (typeof enabled !== "boolean") return reply.code(400).send({ ok: false, error: "champ 'enabled' (boolean) requis" });
    setSetting("engine.enabled", enabled ? "true" : "false");
    insertAuditEvent("engine.enabled_setting", "user", { enabled });
    return reply.send({ ok: true, engineEnabled: isEngineEnabled() });
  });

  // Arrêt ciblé d'une mission. Pas de gate engine.enabled : arrêter reste
  // toujours possible, mais seulement par le propriétaire de la mission (S.3).
  app.post("/api/engine/runs/:id/stop", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    if (!ownedEngineRun(id, req)) return reply.code(404).send({ ok: false, error: "engine run introuvable" });
    const r = await stopEngineRun(id);
    return reply.code(r.code).send(r.body);
  });

  // PR#3 — approuve/refuse le plan council (Phase 1) d'un run en pause, puis (si
  // approuvé) relance l'exécution avec le plan approuvé. Réutilise la state-
  // machine human_confirm (decideConfirm atomique). Gated engine.enabled pour
  // l'exécution. Bloquant comme POST /api/engine/run (le live passe par la WS).
  app.post(
    "/api/engine/runs/:id/approve-plan",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const b = (req.body ?? {}) as {
        decision?: "approved" | "denied" | "approve" | "reject";
        confirm_id?: string;
      };
      const user_id = userIdFromReq(req);
      const run = ownedEngineRun(id, req);
      if (!run) return reply.code(404).send({ ok: false, error: "engine run introuvable" });

      // FAIL-SAFE (revue MEDIUM-1) : un gate de gouvernance refuse par défaut.
      // L'exécution n'a lieu QUE si le body dit explicitement "approved"/"approve".
      // Body vide / malformé / inconnu ⇒ "denied" (jamais d'approbation accidentelle).
      const decision: "approved" | "denied" =
        b.decision === "approved" || b.decision === "approve" ? "approved" : "denied";

      // Gate AVANT de consommer l'approbation (revue Codex MEDIUM-1) : si le moteur
      // est OFF, on refuse SANS consommer le confirm — sinon le run resterait
      // coincé en 'awaiting' avec un confirm déjà 'approved' (irrécupérable).
      // Le refus (denied) reste toujours possible, lui.
      if (decision === "approved" && !isEngineEnabled()) {
        return reply.code(403).send({
          ok: false,
          error: "moteur désactivé (engine.enabled=false) — approbation refusée.",
        });
      }

      // La décision porte sur la confirmation effectivement affichée au client,
      // pas seulement sur le run. Cela bloque une réponse UI périmée et empêche
      // qu'un double POST V1 approuve par accident la V2 fraîchement migrée.
      if (
        typeof b.confirm_id !== "string" ||
        !run.confirm_id ||
        b.confirm_id !== run.confirm_id
      ) {
        return reply.code(409).send({
          ok: false,
          code: "PLAN_CONFIRM_STALE",
          error: "la confirmation affichée n'est plus la confirmation active — rafraîchis le plan",
        });
      }

      // Une confirmation historique ne signait pas la conversation et la
      // cible. Le premier clic la remplace transactionnellement par une V2,
      // sans lancer le moteur ni rappeler le council. L'utilisateur doit voir
      // cette cible signée puis cliquer une seconde fois pour l'approuver.
      if (decision === "approved") {
        const migration = migrateLegacyPendingPlan(run.id, user_id);
        if (!migration.ok) {
          return reply.code(400).send({ ok: false, error: migration.error });
        }
        if (migration.migrated) {
          const migrated = getEngineRun(id);
          return reply.code(409).send({
            ok: false,
            code: "PLAN_CONFIRM_UPGRADED",
            error:
              "Ancienne confirmation sécurisée sans nouvel appel IA. Vérifie la cible affichée puis approuve de nouveau.",
            requires_reapproval: true,
            run: migrated ? presentEngineRun(migrated, user_id) : migrated,
          });
        }
      }

      // BOBY-AUDIT-0003 : une demande expirée ne doit PAS être envoyée à
      // `decidePlan`, qui terminaliserait la mission en `error` (« plan
      // expired ») et la rendrait irrécupérable. On réémet la même demande et
      // on redemande une décision explicite — exactement le patron
      // PLAN_CONFIRM_UPGRADED ci-dessus, appliqué à l'expiration.
      if (isPlanConfirmReissueAvailable(run, user_id)) {
        const reprise = reissueExpiredPlanConfirm(run.id, user_id);
        if (!reprise.ok) {
          return reply.code(400).send({ ok: false, error: reprise.error });
        }
        const repris = getEngineRun(id);
        return reply.code(409).send({
          ok: false,
          code: "PLAN_CONFIRM_REISSUED",
          error:
            "La demande d'approbation avait expiré. Le même plan a été réémis sans nouvel appel IA — vérifie-le puis approuve de nouveau.",
          requires_reapproval: true,
          run: repris ? presentEngineRun(repris, user_id) : repris,
        });
      }

      // Préflight AVANT decidePlan : si le repo est devenu sale pendant la
      // planification, on conserve la confirmation pending. Après remisage ou
      // commit, le même plan peut être approuvé sans repayer le council.
      if (decision === "approved" && run.project_id && !run.test_mode) {
        try {
          const state = await inspectProjectWorkspaceCleanliness(run.project_id);
          if (!state.clean) throw new WorkspaceDirtyError(state);
        } catch (err) {
          const dirty = err instanceof WorkspaceDirtyError;
          return reply.code(dirty ? 409 : 400).send({
            ok: false,
            code: dirty ? WORKSPACE_DIRTY_ERROR_CODE : "WORKSPACE_PREFLIGHT_FAILED",
            error: err instanceof Error ? err.message : String(err),
            ...(dirty ? { entries: err.state.entries, summary: err.state.summary } : {}),
          });
        }
      }

      const res = decidePlan(run, user_id, decision);
      if (!res.ok) return reply.code(400).send({ ok: false, error: res.error });

      if (decision === "denied") {
        const denied = getEngineRun(id);
        return reply.send({
          ok: true,
          decision,
          run: denied ? presentEngineRun(denied, user_id) : denied,
        });
      }

      // Approbation consommée atomiquement ci-dessus (decidePlan → decideConfirm HMAC) :
      // double-approbation impossible (confirm consommé), gate engine.enabled franchi. On
      // relance l'exécution EN ARRIÈRE-PLAN et on streame les phases via la WS (broadcast)
      // au lieu de bloquer la réponse HTTP toute la durée de l'exécution (robustesse
      // Cloudflare Tunnel + bouton UI non figé). runEngine NE THROW JAMAIS (run_engine.ts:6 :
      // toute issue interne → engine.phase + état DB) ; le seul rejet possible (resume
      // impossible / run disparu) est capturé → état DB 'error' + event WS, pas de run
      // fantôme. NB : un crash process pendant l'exécution est rattrapé par
      // reconcileEngineRunsAtBoot() au redémarrage (run → 'interrupted') — même fenêtre que
      // la version awaited précédente, pas une régression.
      const decidedAt = new Date().toISOString();
      void runEngine({
        goal: run.goal,
        conversationId: run.conversation_id,
        projectId: run.project_id,
        accessMode: run.access_mode,
        emit: broadcast,
        resumeRunId: run.id,
        approvedPlan: res.approvedPlan ?? "",
        testMode: run.test_mode,
        userId: user_id,
        // MISSION-11 — sans cette ligne, la REVUE du patch n'a jamais lieu.
        // `runEngine` lit ses reviewers dans `opts.participants` ; la reprise
        // après approbation ne les transmettait pas, donc `conns` valait `[]` et
        // le bloc de revue était sauté SANS TRACE. Or l'approbation humaine est
        // le parcours NORMAL : la revue croisée annoncée n'avait donc jamais lieu
        // en usage réel. Le council est recomposé comme à l'aller (routes.ts:246,
        // « Council complet pour le plan + la revue »).
        participants: getOperationalConnectors(),
        maxAgentIterations: ENGINE_MAX_AGENT_ITERATIONS,
      }).catch((e) => {
        const msg = (e instanceof Error ? e.message : String(e)).slice(0, 500);
        try {
          updateEngineRun(run.id, {
            // Admissions fermées par l'extinction : la mission est coupée, pas en échec (plan v3, question 15).
            status: isEngineShuttingDown() ? "aborted" : "error",
            error: `resume impossible: ${msg}`,
            finished_at: new Date().toISOString(),
          });
        } catch {
          /* best-effort : les events WS restent la trace si la DB est inaccessible */
        }
        // Event STRUCTURÉ rattaché au run (le panneau peut relier l'échec sans attendre
        // le polling DB — audit Codex après MED) + event error générique (handler global
        // front). Les deux messages bornés (audit Codex après LOW).
        broadcast({ type: "engine.phase", runId: run.id, phase: "execute", status: "error", detail: msg.slice(0, 200) });
        broadcast({ type: "error", message: `resume moteur impossible (run ${run.id}): ${msg.slice(0, 200)}` });
      });
      // 202 Accepted : l'exécution est LANCÉE, pas terminée. Le run renvoyé est un
      // instantané (peut être transitoire) ; le live arrive par la WS, l'état final par
      // le polling du panneau. `resumed:true` distingue ce cas du `denied` synchrone.
      const resumed = getEngineRun(id);
      const open = resumed !== null && !isEngineShuttingDown()
        && !["done", "aborted", "error", "interrupted"].includes(resumed.status);
      return reply.code(202).send({
        ok: true,
        decision,
        run: resumed ? presentEngineRun(resumed, user_id) : resumed,
        resumed: true,
        // Plan v3 : « Annuler » (= arrêter la mission) tant qu'aucun effet n'est parti depuis l'accord.
        ...decisionEffectState({ conversation_id: `engine:${id}` }, decidedAt, open),
      });
    },
  );
}
