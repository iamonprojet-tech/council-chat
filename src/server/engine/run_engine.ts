// Boby builder — orchestrateur du MOTEUR multi-IA générique « tâche → livrable ».
//
// Pipeline en 4 phases : PLAN (council) → EXÉCUTION (agent sur workspace réel) →
// REVUE (council relit le diff) → LIVRAISON (patch que Bibi approuve).
//
// Ne throw JAMAIS : toute issue est capturée → bulle + engine.phase + état DB.
// Garde-fous : ASI01 sur le goal ET le plan (defense-in-depth, en plus de l'ASI01
// par appel d'outil dans loop.ts) ; le src/server/safety/ n'est que CONSOMMÉ.
// Injectable (driver/dispatch/workspaceProvider) → testable sans réseau ni git.

import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Emit } from "../protocol.ts";
import type { Connector } from "../connectors/types.ts";
import type { ToolDriver } from "../agentic/driver.ts";
import { resolveDriver } from "../agentic/driver.ts";
import { runEnginePlan } from "./planner.ts";
import { runAgenticLoop, type LoopDispatchFn } from "../agentic/loop.ts";
import { createRun } from "../agentic/store.ts";
import { dbRecorder } from "../agentic/run_recorder.ts";
import {
  bindConversationProjectIfUnset,
  db,
  getConversation,
  insertMessage,
  updateMessage,
  insertAuditEvent,
  createPatchProposal,
} from "../db.ts";
import { dispatchTool } from "../workflows/dispatch.ts";
import { collectTrustedWorkspaceDiff } from "../jobs/deploy.ts";
import { reviewPatchWithCouncil } from "../projects/review.ts";
import { createVerifiedPatchProposal } from "../projects/patch_verification.ts";
import { resolveReviewers, getConfiguredReviewers, connectorLineage, availableReviewers } from "../jobs/council_review.ts";
import { detect as detectAsi01 } from "../safety/asi01_detector.ts";
import { runInShadowGatewayContext } from "../mcp/gateway/gateway.ts";
import { closeFilesystemAdapter } from "../mcp/gateway/state.ts";
import { withMemoryPrefix } from "../memory/inject.ts";
import { withBobyContextPrefix } from "../prompts/boby_context.ts";
import { isEngineReviewEnabled, isEnginePlanApprovalEnabled } from "./config.ts";
import { resolveEngineContinuityPolicy } from "../continuity/policy.ts";
import { createPlanConfirm } from "./plan_approval.ts";
import { runWorkspaceVerify, isVerifyEnabled, type VerifyResult,
  verificationFromVerify,
  workspaceContentIdentity,
} from "./verify_step.ts";
import { runVerifyFixLoop, getAutofixMaxAttempts, buildFixGoal } from "./autofix.ts";
import {
  addEngineRunAgents,
  createEngineRun,
  updateEngineRun,
  getEngineRun,
  countActiveForConversation,
  countActiveForProject,
  type EngineRunRow,
  type EngineRunMode,
  type EnginePhase,
  type EngineRunStatus,
} from "./store.ts";
import {
  ensureEngineWorkspace,
  resolveExistingEngineWorkspace,
  prepareAgentWorkspace,
  buildWorkspaceSystemPrefix,
  buildEngineToolSpecs,
  engineConvId,
  type EngineWorkspace,
  type EngineWorkspaceAccessMode,
  type WorkspaceCleanliness,
  inspectProjectWorkspaceCleanliness,
  WorkspaceDirtyError,
} from "./workspace_context.ts";
import { log } from "../logger.ts";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import {
  computeContractSha256,
  getActiveMissionContract,
  type MissionContract,
} from "../continuity/contract.ts";
import {
  getMissionCapsule,
  verifyMissionCapsule,
  type MissionCapsule,
} from "../continuity/capsule.ts";
import {
  assertMissionFence,
  captureWorkerProcessIdentity,
  getMissionLease,
  getMissionRun,
  type MissionLease,
  type MissionRun,
} from "../continuity/lease.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "../continuity/canonical.ts";
import {
  createReceiptGuardedMissionDispatch,
  isReceiptGuardedMissionDispatch,
  previewReceiptGuardedMissionDispatch,
} from "../continuity/dispatch-guard.ts";
import { assertRecordedComprehensionGate } from "../continuity/gate.ts";
import { goalFingerprint } from "../audit_goal.ts";
import { assertEngineAdmissionsOpen, beginEngineExecution, isEngineShuttingDown } from "./runtime.ts";
import { missionCostLevel, runCostLedger, type GuardLevel } from "../guard/run_guard.ts";
import { getGuardSettings } from "../guard/config.ts";
import { assistantBuildBrief, assistantOfConversation } from "../assistants/store.ts";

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
  accessMode?: EngineWorkspaceAccessMode;
  maxAgentIterations?: number;
  /** PR#3 — utilisateur (pour la confirmation HMAC du plan). Défaut "bibi". */
  userId?: string;
  /** SELF_EVOLUTION_INTAKE_V1 — intention persistée sur le run ('audit' | 'evolution'). Défaut 'engine'. */
  mode?: EngineRunMode;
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
  /** Injection tests : contrôle lecture seule exécuté avant tout appel council. */
  workspacePreflight?: (projectId: string) => Promise<WorkspaceCleanliness>;
  /** Injection tests (4.1) : runner de vérification. Défaut runWorkspaceVerify. */
  verifyRunner?: (repoPath: string, signal?: AbortSignal) => Promise<VerifyResult>;
  /** Injection tests : collecte du diff. En production, exclusivement sandbox. */
  diffCollector?: (repoPath: string, baseRef: string) => Promise<string>;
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

const MUTATING_FILESYSTEM_TOOLS: ReadonlySet<string> = new Set([
  "filesystem.write_file",
  "filesystem.create_directory",
  "filesystem.edit_file",
]);

interface ContinuityExecution {
  contract: MissionContract;
  capsule: MissionCapsule;
  lease: MissionLease;
  missionRun: MissionRun;
}

function latestCanonicalCapsule(missionId: string): MissionCapsule {
  const rows = db.prepare(
    `SELECT c.capsule_id, c.capsule_sha256 FROM continuity_capsules c
     WHERE c.mission_id=? AND NOT EXISTS (
       SELECT 1 FROM continuity_capsules child
       WHERE child.mission_id=c.mission_id AND child.parent_capsule_id=c.capsule_id
     )`,
  ).all(missionId) as Array<{ capsule_id: string; capsule_sha256: string }>;
  if (rows.length !== 1) throw new Error("continuity: leaf Mission Capsule canonique unique requise");
  const row = rows[0]!;
  const capsule = getMissionCapsule(row.capsule_id);
  if (!capsule || capsule.capsule_sha256 !== row.capsule_sha256
      || verifyMissionCapsule(capsule).ok !== true) {
    throw new Error("continuity: hash Mission Capsule invalide");
  }
  return capsule;
}

function assertCapsuleDescendsFrom(capsule: MissionCapsule, ancestorId: string): void {
  let current: MissionCapsule | null = capsule;
  const seen = new Set<string>();
  while (current) {
    if (current.capsule_id === ancestorId) return;
    if (seen.has(current.capsule_id)) break;
    seen.add(current.capsule_id);
    current = current.parent_capsule_id === null
      ? null
      : getMissionCapsule(current.parent_capsule_id);
  }
  throw new Error("continuity: Capsule courante hors lignée du Gate");
}

function assertLeaseHistory(lease: MissionLease): void {
  const event = db.prepare(
    `SELECT kind, payload_json, event_sha256 FROM continuity_lease_events
     WHERE mission_id=? AND run_id=? AND lease_id=? AND fencing_token=?
       AND kind IN ('ACQUIRED','RENEWED')
     ORDER BY rowid DESC LIMIT 1`,
  ).get(lease.mission_id, lease.run_id, lease.lease_id, lease.fencing_token) as
    | { kind: "ACQUIRED" | "RENEWED"; payload_json: string; event_sha256: string }
    | undefined;
  if (!event) throw new Error("continuity: preuve historique de lease absente");
  const payload = JSON.parse(event.payload_json) as Record<string, JsonValue>;
  if (event.event_sha256 !== sha256Canonical(payload)
      || payload.kind !== event.kind
      || payload.mission_id !== lease.mission_id
      || payload.run_id !== lease.run_id
      || payload.lease_id !== lease.lease_id
      || payload.fencing_token !== lease.fencing_token
      || payload.expires_at_ms !== lease.expires_at_ms) {
    throw new Error("continuity: preuve historique de lease incohérente");
  }
}

function assertRecoveryGate(
  missionRun: MissionRun,
  contract: MissionContract,
  capsule: MissionCapsule,
): void {
  if (missionRun.recovered_from_run_id === null) return;
  const rows = db.prepare(
    `SELECT g.gate_result_id, g.recovery_id, g.contract_sha256, g.capsule_id,
            g.capsule_sha256, g.response_json, g.checks_json, g.passed,
            g.result_sha256, r.previous_run_id, r.rebuilt_capsule_id,
            r.rebuilt_capsule_sha256, r.status
     FROM continuity_gate_results g
     JOIN continuity_recoveries r ON r.recovery_id=g.recovery_id
     WHERE g.mission_id=? AND g.run_id=?`,
  ).all(missionRun.mission_id, missionRun.run_id) as Array<{
    gate_result_id: string;
    recovery_id: string;
    contract_sha256: string;
    capsule_id: string;
    capsule_sha256: string;
    response_json: string;
    checks_json: string;
    passed: number;
    result_sha256: string;
    previous_run_id: string;
    rebuilt_capsule_id: string;
    rebuilt_capsule_sha256: string;
    status: string;
  }>;
  if (rows.length !== 1) throw new Error("continuity: Gate canonique unique requis");
  const gate = rows[0]!;
  if (gate.passed !== 1 || gate.status !== "GRANTED"
      || gate.previous_run_id !== missionRun.recovered_from_run_id
      || gate.contract_sha256 !== contract.contract_sha256
      || gate.capsule_id !== gate.rebuilt_capsule_id
      || gate.capsule_sha256 !== gate.rebuilt_capsule_sha256) {
    throw new Error("continuity: historique Recovery/Gate incohérent");
  }
  const gateCapsule = getMissionCapsule(gate.capsule_id);
  if (!gateCapsule || gateCapsule.capsule_sha256 !== gate.capsule_sha256) {
    throw new Error("continuity: Capsule du Gate invalide");
  }
  if (gate.gate_result_id !== `gate-${sha256Canonical({
    recovery_id: gate.recovery_id,
    run_id: missionRun.run_id,
    result_sha256: gate.result_sha256,
  })}`) {
    throw new Error("continuity: identifiant Gate canonique invalide");
  }
  assertRecordedComprehensionGate({
    mission_id: missionRun.mission_id,
    contract_sha256: gate.contract_sha256,
    capsule_id: gate.capsule_id,
    capsule_sha256: gate.capsule_sha256,
    response: JSON.parse(gate.response_json) as unknown,
    checks: JSON.parse(gate.checks_json) as unknown,
    passed: gate.passed === 1,
    result_sha256: gate.result_sha256,
  }, gateCapsule.mission_contract, gateCapsule);
  assertCapsuleDescendsFrom(capsule, gate.capsule_id);
  const previous = getMissionRun(missionRun.recovered_from_run_id);
  if (!previous || previous.mission_id !== missionRun.mission_id
      || previous.provider !== missionRun.provider || previous.cli !== missionRun.cli
      || previous.state !== "INTERRUPTED" || previous.access_mode !== "READ_ONLY") {
    throw new Error("continuity: run Recovery source incohérent");
  }
}

function resolveContinuityExecution(missionId: string, projectId: string | null): ContinuityExecution {
  if (!projectId) throw new Error("continuity: project_id serveur requis");
  const contract = getActiveMissionContract(missionId);
  if (!contract || contract.mission_id !== missionId || contract.project_id !== projectId
      || computeContractSha256(contract) !== contract.contract_sha256) {
    throw new Error("continuity: Mission Contract actif canonique requis");
  }
  const capsule = latestCanonicalCapsule(missionId);
  if (capsule.mission_id !== missionId || capsule.project_id !== projectId
      || capsule.contract_id !== contract.contract_id
      || capsule.contract_sha256 !== contract.contract_sha256) {
    throw new Error("continuity: Capsule/Contract/mission incohérents");
  }
  const lease = getMissionLease(missionId);
  if (!lease) throw new Error("continuity: write lease required");
  const missionRun = getMissionRun(lease.run_id);
  if (!missionRun || missionRun.mission_id !== missionId
      || missionRun.state !== "ACTIVE" || missionRun.access_mode !== "WRITE"
      || missionRun.fencing_token !== lease.fencing_token) {
    throw new Error("continuity: mission run writer actif requis");
  }
  const worker = captureWorkerProcessIdentity(process.pid);
  if (missionRun.worker_pid !== worker.pid || missionRun.worker_start_token !== worker.start_token) {
    throw new Error("continuity: identité processus writer différente du serveur courant");
  }
  assertMissionFence(lease, Date.now());
  assertLeaseHistory(lease);
  assertRecoveryGate(missionRun, contract, capsule);
  return { contract, capsule, lease, missionRun };
}

function isUnder(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function canonicalProspectivePath(rootPath: string, inputPath: string): string {
  if (!isAbsolute(inputPath) || inputPath.includes("\0") || inputPath.includes("\\")) {
    throw new Error("continuity: chemin filesystem absolu canonique requis");
  }
  if (inputPath.split("/").includes("..")) {
    throw new Error("continuity: segment '..' interdit dans le chemin filesystem");
  }
  const root = realpathSync.native(rootPath);
  const lexical = resolve(inputPath);
  if (!isUnder(root, lexical)) throw new Error("continuity: chemin filesystem hors workspace");
  let probe = lexical;
  const suffix: string[] = [];
  while (!existsSync(probe)) {
    const parent = dirname(probe);
    if (parent === probe) throw new Error("continuity: parent filesystem introuvable");
    suffix.unshift(basename(probe));
    probe = parent;
  }
  const canonical = resolve(realpathSync.native(probe), ...suffix);
  if (!isUnder(root, canonical)) throw new Error("continuity: chemin filesystem via symlink hors workspace");
  return canonical;
}

function normalizedContractScope(rootPath: string, scope: string): string {
  if (scope.includes("\0") || scope.includes("\\") || isAbsolute(scope)
      || scope.split("/").includes("..")) {
    throw new Error("continuity: entrée contract.scope invalide");
  }
  const root = realpathSync.native(rootPath);
  const canonical = canonicalProspectivePath(root, resolve(root, scope));
  const rel = relative(root, canonical).split(sep).join("/");
  return rel === "" ? "." : rel;
}

function assertFilesystemActionInScope(
  contract: MissionContract,
  workspaceRoot: string,
  toolId: string,
  args: Record<string, unknown>,
): void {
  if (!MUTATING_FILESYSTEM_TOOLS.has(toolId)) return;
  if (typeof args.path !== "string" || args.path.trim() === "") {
    throw new Error("continuity: path requis pour une mutation filesystem");
  }
  const root = realpathSync.native(workspaceRoot);
  const candidate = canonicalProspectivePath(root, args.path);
  const rel = relative(root, candidate).split(sep).join("/") || ".";
  const allowed = contract.scope.some((scope) => {
    const normalized = normalizedContractScope(root, scope);
    return normalized === "." || rel === normalized || rel.startsWith(`${normalized}/`);
  });
  if (!allowed) throw new Error("continuity: prochaine action filesystem hors contract.scope");
}

function capsuleRequest(capsule: MissionCapsule): {
  tool_id: string;
  args: Record<string, unknown>;
  context: { user_id: string; conversation_id: string };
} {
  const data = capsule.next_safe_action.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("continuity: next_safe_action invalide");
  }
  const request = data as Record<string, unknown>;
  if (typeof request.tool_id !== "string"
      || request.args === null || typeof request.args !== "object" || Array.isArray(request.args)
      || request.context === null || typeof request.context !== "object" || Array.isArray(request.context)) {
    throw new Error("continuity: requête next_safe_action invalide");
  }
  const context = request.context as Record<string, unknown>;
  if (typeof context.user_id !== "string" || typeof context.conversation_id !== "string") {
    throw new Error("continuity: contexte next_safe_action invalide");
  }
  return {
    tool_id: request.tool_id,
    args: request.args as Record<string, unknown>,
    context: { user_id: context.user_id, conversation_id: context.conversation_id },
  };
}

function auditContinuityBoundary(
  allowed: boolean,
  missionId: string,
  execution: ContinuityExecution | null,
  reason: string,
): void {
  insertAuditEvent(
    allowed ? "continuity.engine.allowed" : "continuity.engine.refused",
    "continuity",
    {
      mission_id: missionId,
      run_id: execution?.missionRun.run_id ?? null,
      contract_sha256: execution?.contract.contract_sha256 ?? null,
      capsule_sha256: execution?.capsule.capsule_sha256 ?? null,
      fencing_token: execution?.lease.fencing_token ?? null,
      reason,
    },
  );
}

function assertContinuityDispatchAuthorized(input: {
  missionId: string;
  execution: ContinuityExecution;
  workspace: EngineWorkspace;
  toolId: string;
  args: Record<string, unknown>;
  context: { user_id: string; conversation_id: string };
}): void {
  const active = getActiveMissionContract(input.missionId);
  if (!active || active.contract_id !== input.execution.contract.contract_id
      || active.contract_sha256 !== input.execution.contract.contract_sha256
      || computeContractSha256(active) !== active.contract_sha256) {
    throw new Error("continuity: Mission Contract actif changé pendant le run");
  }
  const capsule = latestCanonicalCapsule(input.missionId);
  if (capsule.project_id !== input.workspace.projectId
      || capsule.contract_id !== active.contract_id
      || capsule.contract_sha256 !== active.contract_sha256) {
    throw new Error("continuity: Capsule courante hors contrat actif");
  }
  const expected = capsuleRequest(capsule);
  const observed = {
    tool_id: input.toolId,
    args: input.args,
    context: {
      user_id: input.context.user_id,
      conversation_id: input.context.conversation_id,
    },
  };
  if (canonicalJson(expected as unknown as JsonValue)
      !== canonicalJson(observed as unknown as JsonValue)) {
    throw new Error("continuity: dispatch différent de next_safe_action canonique");
  }
  assertFilesystemActionInScope(active, input.workspace.repoPath, input.toolId, input.args);
}

export async function runEngine(opts: RunEngineOptions): Promise<EngineRunRow> {
  const execution = beginEngineExecution(opts.signal);
  try {
    return await runEngineInternal({ ...opts, signal: execution.signal }, execution);
  } finally {
    execution.release();
  }
}

async function runEngineInternal(
  opts: RunEngineOptions,
  execution: ReturnType<typeof beginEngineExecution>,
): Promise<EngineRunRow> {
  // PR#3 — resume : réutilise le run en pause (sinon en crée un neuf).
  const existing = opts.resumeRunId ? getEngineRun(opts.resumeRunId) : null;
  const accessMode = opts.accessMode ?? existing?.access_mode ?? "WRITE";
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
  if (
    existing &&
    (
      opts.conversationId !== existing.conversation_id ||
      opts.goal !== existing.goal ||
      (opts.projectId ?? null) !== existing.project_id
      || accessMode !== existing.access_mode
    )
  ) {
    throw new Error(`resume refusé : identité ou cible différente du run ${existing.id}`);
  }
  const targetProjectBusyAtStart = !existing && opts.projectId != null && countActiveForProject(opts.projectId) > 0;
  const run =
    existing ??
    createEngineRun({
      conversation_id: opts.conversationId,
      goal: opts.goal,
      project_id: targetProjectBusyAtStart ? null : (opts.projectId ?? null),
      access_mode: accessMode,
      test_mode: opts.testMode === true,
      mode: opts.mode,
      // Sans userId (chat WebSocket, Telegram) : « bibi » par défaut, car ces canaux n'ont pas
      // d'identité utilisateur (session sans utilisateur) et l'interface web n'envoie jamais
      // `x-boby-user` : elle lit donc bien ces missions comme « bibi ».
      user_id: opts.userId,
    });
  // Arrêt ciblé (POST /api/engine/runs/:id/stop) : lié avant le premier await.
  execution.bindRun(run.id);
  const conversationAtStart = getConversation(run.conversation_id);
  const targetAtStart = existing?.project_id ?? opts.projectId ?? null;
  let continuityPolicy = resolveEngineContinuityPolicy({
    missionId: run.id,
  });
  let continuityGuardEnabled = continuityPolicy.enforce;
  let continuityShadowDecision: {
    allow: boolean;
    reason: string;
    wouldDispatch?: boolean;
  } | null = null;
  insertAuditEvent(existing ? "engine.resume" : "engine.start", "engine", {
    run_id: run.id,
    conversation_id: opts.conversationId,
    ...goalFingerprint(opts.goal),
    project_id: opts.projectId ?? null,
    test_mode: opts.testMode === true,
    ...(continuityPolicy.mode === "off" ? {} : {
      continuity_mode: continuityPolicy.mode,
      continuity_guard: continuityGuardEnabled,
    }),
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
    meta: { engine_run_id: run.id },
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
    patch: Partial<{ status: EngineRunStatus; phase: EnginePhase; project_id: string | null; agentic_run_id: string | null; patch_proposal_id: string | null; confirm_id: string | null; error: string | null; finished_at: string | null; guard_level: string | null; guard_reason: string | null }>,
  ): void => {
    try {
      updateEngineRun(run.id, patch);
    } catch (e) {
      log("engine", { run_id: run.id, persist_error: e instanceof Error ? e.message : String(e) });
    }
  };
  // Attribution best-effort, même contrat que safeUpdate.
  const safeAgents = (ids: ReadonlyArray<string | null>): void => {
    try {
      addEngineRunAgents(run.id, ids);
    } catch (e) {
      log("engine", { run_id: run.id, persist_error: e instanceof Error ? e.message : String(e) });
    }
  };
  const auditShadowOutcome = (fallbackStatus: string): void => {
    if (!continuityShadowDecision) return;
    try {
      insertAuditEvent("continuity.shadow.outcome", "continuity", {
        mission_id: run.id,
        simulated_allow: continuityShadowDecision.allow,
        actual_status: getEngineRun(run.id)?.status ?? fallbackStatus,
        decision_applied: false,
      });
    } catch { /* shadow telemetry reste fail-open */ }
  };
  const finish = (status: "done" | "error"): EngineRunRow => {
    try {
      updateMessage(msg.id, { content, status });
    } catch (error) {
      // Si la bulle finale ne peut pas être enregistrée, le chemin d'erreur ne doit pas publier « done ».
      if (status === "done") throw error;
    }
    opts.emit({ type: "message.done", messageId: msg.id, status });
    auditShadowOutcome(status);
    return getEngineRun(run.id) ?? run;
  };
  // PR#3 — fin sur pause d'approbation : la bulle reste lisible ("done"), mais le
  // run garde son status 'awaiting_plan_approval' (posé par createPlanConfirm).
  const finishPaused = (): EngineRunRow => {
    try {
      updateMessage(msg.id, { content, status: "done" });
    } catch { /* bulle best-effort */ }
    opts.emit({ type: "message.done", messageId: msg.id, status: "done" });
    auditShadowOutcome("awaiting_plan_approval");
    return getEngineRun(run.id) ?? run;
  };

  // Spec 007 — garde-fou de MISSION : Σ coût des runs agentiques de la mission
  // (mission_id = run.id, registre en mémoire) évalué à chaque frontière de phase
  // et avant chaque tentative d'auto-fix. Le cap $ de mission
  // (`guard.engine.max_usd_per_mission`) est une borne budgétaire, famille
  // `cost_exceeded` : atteint, il arrête sans attendre `guard.hard_stop` ;
  // à 75 % il ne fait que marquer la mission (badge `steering`).
  const missionGuard: { level: GuardLevel } = { level: "healthy" };
  const missionGuardBeat = (beat: string): boolean => {
    const settings = getGuardSettings();
    if (!settings.enabled) return false;
    const spentUsd = runCostLedger.missionSpendUsd(run.id);
    const capUsd = settings.engine_max_usd_per_mission;
    const level = missionCostLevel(spentUsd, capUsd, settings.run_cost_soft_ratio);
    if (level !== missionGuard.level) {
      const reason = level === "healthy"
        ? null
        : `${Math.round((spentUsd / capUsd) * 100)} % du plafond $ de la mission (${capUsd.toFixed(2)} $) atteint`;
      insertAuditEvent("engine.guard", "engine", {
        run_id: run.id, from: missionGuard.level, to: level, trigger: ["mission_cost"], reason, beat,
        spent_usd: Number(spentUsd.toFixed(4)), cap_usd: capUsd,
      });
      safeUpdate({ guard_level: level, guard_reason: reason });
      opts.emit({ type: "run.guard", surface: "engine", runId: run.id, level, reason });
      missionGuard.level = level;
    }
    return level === "stopped";
  };
  const guardStopped = (): EngineRunRow => {
    push("\n⛔ Garde-fou : plafond $ de la mission atteint. Aucun nouvel appel IA, aucune livraison.");
    // Un arrêt demandé en même temps reste `aborted` ; le motif du garde-fou est gardé.
    safeUpdate({ status: opts.signal?.aborted ? "aborted" : "error", error: "garde-fou : plafond $ de la mission atteint", finished_at: new Date().toISOString() });
    return finish("error");
  };

  // convId scopé (défini dès qu'on connaît le run) — fermé en finally (anti-fuite).
  const convId = engineConvId(run.id);
  try {
    // Invariant global, y compris REST et Boby→act : un appel interne ne peut
    // pas retargeter une conversation vers un autre projet. Placé avant le
    // council et avant tout workspace mutateur.
    if (!conversationAtStart || conversationAtStart.project_id !== targetAtStart) {
      insertAuditEvent("engine.target_mismatch", "engine", {
        run_id: run.id,
        conversation_id: run.conversation_id,
        requested_project_id: targetAtStart,
        conversation_project_id: conversationAtStart?.project_id ?? null,
      });
      push("⚠️ Cible Projet incohérente avec la conversation. Aucun appel IA lancé.");
      safeUpdate({
        status: "error",
        error: "cible projet incohérente avec la conversation",
        finished_at: new Date().toISOString(),
      });
      return finish("error");
    }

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
    if (!opts.resumeRunId && !opts.projectId) {
      if (countActiveForConversation(opts.conversationId) > 0) {
        push("⚠️ Un autre run du moteur tourne déjà dans cette conversation. Attends qu'il finisse.");
        safeUpdate({ status: "aborted", error: "run concurrent sur la conversation", finished_at: new Date().toISOString() });
        return finish("error");
      }
      // Réservation synchrone avant le premier await : couvre la cible null.
      safeUpdate({ status: "planning" });
    } else if (opts.projectId && !opts.resumeRunId) {
      if (countActiveForProject(opts.projectId) > 0) {
        push("⚠️ Un autre run du moteur tourne déjà sur ce projet. Attends qu'il finisse.");
        safeUpdate({ status: "aborted", error: "run concurrent sur le projet", finished_at: new Date().toISOString() });
        return finish("error");
      }
      safeUpdate({ status: "planning" }); // réserve (sync, avant le 1er await)
    }

    // Préflight déterministe AVANT le council : un repo ciblé déjà sale ne doit
    // consommer aucun appel IA. Le clone refait le même contrôle juste avant sa
    // création pour fermer la fenêtre TOCTOU.
    if (opts.projectId && !opts.resumeRunId && !opts.testMode) {
      const inspect = opts.workspacePreflight ?? inspectProjectWorkspaceCleanliness;
      const state = await inspect(opts.projectId);
      if (!state.clean) throw new WorkspaceDirtyError(state);
    }

    // ── PHASE 1 — PLAN (council, plusieurs IA). Skippée sur resume (le plan est
    //    déjà approuvé et fourni via opts.approvedPlan). ──
    let planText = opts.approvedPlan ?? "";
    const conns = opts.participants ?? [];
    // Mission lancée dans la conversation d'un assistant personnel : son IA mène le plan, son
    // rôle et son carnet accompagnent le plan puis l'exécution. Relu ici : vrai aussi à la reprise.
    const assistant = assistantOfConversation(opts.conversationId);
    const brief = assistant ? assistantBuildBrief(assistant) : "";
    if (continuityGuardEnabled && !opts.resumeRunId && !opts.testMode
        && conns.length > 0 && !opts.signal?.aborted) {
      // Les connecteurs council (dont les CLI) ne sont pas couverts par une
      // action Capsule/receipt. Aucun appel externe avant la validation du Gate.
      insertAuditEvent("continuity.engine.plan_skipped", "continuity", {
        mission_id: run.id,
        reason: "plan council sans receipt interdit avant validation",
      });
    }
    if (!continuityGuardEnabled && !opts.resumeRunId && !opts.testMode
        && conns.length > 0 && !opts.signal?.aborted) {
      safeUpdate({ status: "planning", phase: "plan" });
      opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "started" });
      push("🧠 Le council planifie…");
      try {
        const planned = await runEnginePlan({ goal: brief ? `${brief}\n\n[Demande]\n${opts.goal}` : opts.goal, participants: conns, chefId: assistant?.connector_id, signal: opts.signal, onProgress: (l) => push(l), onCast: safeAgents });
        // Bureau v3 : IA dont le plan est transmis à l'exécutant (aucune si le plan est écarté).
        let planners: string[] = [];
        // ASI01 sur le plan produit (un plan peut contenir des directives cachées).
        const planVerdict = detectAsi01(planned.plan);
        if (planVerdict.level === "high") {
          insertAuditEvent("engine.safety_blocked", "engine", { run_id: run.id, where: "plan", hits: planVerdict.hits.map((h) => h.id) });
          push("\n_(Plan écarté : contenu signalé par ASI01 — exécution directe sur l'objectif.)_\n");
        } else {
          planText = planned.plan;
          planners = [planned.chefId, ...planned.auditorIds];
          const who = planners.join(" + ");
          push(`\n\n📋 **Plan** (${who}) :\n${planText}\n`);
        }
        opts.emit({ type: "engine.phase", runId: run.id, phase: "plan", status: "done", agents: planners });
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

    // Arrêt demandé pendant la planification : aucun workspace préparé ensuite.
    if (opts.signal?.aborted) {
      safeUpdate({ status: "aborted", finished_at: new Date().toISOString() });
      push("\n⏹️ Interrompu.");
      return finish("error");
    }

    // ── PHASE 2 — EXÉCUTION sur workspace réel ──────────────────────────────
    // V3.29 : sous mode enforce/canary autorisé, mission/contrat/Capsule/run/lease sont déjà
    // provisionnés. On valide tout AVANT de rouvrir le clone existant ; jamais
    // d'auto-création ou de workspaceProvider potentiellement mutateur.
    push("\n📂 Préparation du workspace…");
    continuityPolicy = resolveEngineContinuityPolicy({ missionId: run.id });
    continuityGuardEnabled = continuityPolicy.enforce;
    let continuityExecution: ContinuityExecution | null = null;
    let continuityShadowExecution: ContinuityExecution | null = null;
    let continuityShadowWorkspace: EngineWorkspace | null = null;
    let ws: EngineWorkspace;
    if (continuityGuardEnabled) {
      try {
        if (opts.dispatch && isReceiptGuardedMissionDispatch(opts.dispatch)) {
          throw new Error("continuity: double receipt guard refusé");
        }
        continuityExecution = resolveContinuityExecution(run.id, run.project_id);
        ws = await resolveExistingEngineWorkspace({
          projectId: continuityExecution.contract.project_id,
          runId: run.id,
        });
        const next = capsuleRequest(continuityExecution.capsule);
        if (next.context.user_id !== "bibi" || next.context.conversation_id !== convId) {
          throw new Error("continuity: contexte next_safe_action différent du runtime serveur");
        }
        assertFilesystemActionInScope(
          continuityExecution.contract,
          ws.repoPath,
          next.tool_id,
          next.args,
        );
        auditContinuityBoundary(true, run.id, continuityExecution, "runtime continuity ready");
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        auditContinuityBoundary(false, run.id, continuityExecution, reason);
        throw error;
      }
    } else {
      if (continuityPolicy.shadow) {
        try {
          if (opts.dispatch && isReceiptGuardedMissionDispatch(opts.dispatch)) {
            throw new Error("continuity: double receipt guard refusé");
          }
          continuityShadowExecution = resolveContinuityExecution(run.id, run.project_id);
          continuityShadowWorkspace = await resolveExistingEngineWorkspace({
            projectId: continuityShadowExecution.contract.project_id,
            runId: run.id,
          });
          const next = capsuleRequest(continuityShadowExecution.capsule);
          if (next.context.user_id !== "bibi" || next.context.conversation_id !== convId) {
            throw new Error("continuity: contexte next_safe_action différent du runtime serveur");
          }
          assertFilesystemActionInScope(
            continuityShadowExecution.contract,
            continuityShadowWorkspace.repoPath,
            next.tool_id,
            next.args,
          );
          continuityShadowDecision = { allow: true, reason: "runtime continuity ready" };
        } catch (error) {
          continuityShadowExecution = null;
          continuityShadowWorkspace = null;
          continuityShadowDecision = {
            allow: false,
            reason: error instanceof Error ? error.message : String(error),
          };
        }
        try {
          insertAuditEvent("continuity.shadow.guard_decision", "continuity", {
            mission_id: run.id,
            project_id: run.project_id,
            simulated_allow: continuityShadowDecision.allow,
            simulated_reason: continuityShadowDecision.reason,
            decision_applied: false,
          });
        } catch { /* shadow telemetry reste fail-open */ }
      }
      const provider = opts.workspaceProvider ?? (opts.testMode ? stubWorkspace : ensureEngineWorkspace);
      ws = await provider({ projectId: opts.projectId, goal: opts.goal, runId: run.id });
    }
    if (opts.projectId && ws.projectId !== opts.projectId) {
      throw new Error("le workspace résolu ne correspond pas au projet ciblé");
    }
    safeUpdate({ project_id: ws.projectId });
    if (opts.projectId == null) {
      if (!bindConversationProjectIfUnset(opts.conversationId, ws.projectId)) {
        insertAuditEvent("engine.conversation_project_bind_refused", "engine", {
          run_id: run.id,
          conversation_id: opts.conversationId,
          provisioned_project_id: ws.projectId,
          current_project_id: getConversation(opts.conversationId)?.project_id ?? null,
        });
        throw new Error("la cible de la conversation a changé pendant la création du projet");
      }
      opts.emit({
        type: "conversation.project_bound",
        conversationId: opts.conversationId,
        projectId: ws.projectId,
      });
    }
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
    // Spec 007 — frontière plan→execute.
    if (missionGuardBeat("plan→execute")) return guardStopped();

    const driver = opts.driver ?? resolveDriver({ timeoutMs: 240_000 });
    if (!driver) {
      push("\n⚠️ Aucun driver agentique (CLI Max indisponible et pas de clé OpenRouter).");
      safeUpdate({ status: "error", phase: "execute", error: "driver indisponible", finished_at: new Date().toISOString() });
      return finish("error");
    }

    const rawDispatch = opts.dispatch ?? (opts.testMode ? mockDispatch : dispatchTool);
    let effectiveDispatch: LoopDispatchFn | undefined;
    if (continuityExecution) {
      const enforcedExecution = continuityExecution;
      effectiveDispatch = createReceiptGuardedMissionDispatch({
        mission_id: run.id,
        run_id: enforcedExecution.missionRun.run_id,
        dispatch: rawDispatch,
        authorize: (toolId, args, context) => {
          assertContinuityDispatchAuthorized({
            missionId: run.id,
            execution: enforcedExecution,
            workspace: ws,
            toolId,
            args,
            context,
          });
        },
      });
    } else if (continuityPolicy.shadow) {
      const simulatedExecution = continuityShadowExecution;
      effectiveDispatch = async (toolId, args, context) => {
        let decision = continuityShadowDecision ?? {
          allow: false,
          reason: "continuity: runtime guard non évalué",
        };
        if (simulatedExecution && continuityShadowWorkspace) {
          try {
            const currentExecution = resolveContinuityExecution(run.id, run.project_id);
            if (currentExecution.contract.contract_id !== simulatedExecution.contract.contract_id
                || currentExecution.contract.contract_sha256 !== simulatedExecution.contract.contract_sha256
                || currentExecution.missionRun.run_id !== simulatedExecution.missionRun.run_id) {
              throw new Error("continuity: autorité runtime changée pendant le run");
            }
            const currentWorkspace = await resolveExistingEngineWorkspace({
              projectId: currentExecution.contract.project_id,
              runId: run.id,
            });
            const preview = previewReceiptGuardedMissionDispatch({
              mission_id: run.id,
              run_id: simulatedExecution.missionRun.run_id,
              tool_id: toolId,
              args,
              context,
              authorize: () => {
                assertContinuityDispatchAuthorized({
                  missionId: run.id,
                  execution: simulatedExecution,
                  workspace: currentWorkspace,
                  toolId,
                  args,
                  context,
                });
              },
            });
            decision = {
              allow: preview.allow,
              reason: preview.reason,
              wouldDispatch: preview.would_dispatch,
            };
          } catch (error) {
            decision = {
              allow: false,
              reason: error instanceof Error ? error.message : String(error),
            };
          }
        }
        continuityShadowDecision = decision;
        try {
          insertAuditEvent("continuity.shadow.dispatch_decision", "continuity", {
            mission_id: run.id,
            tool_id: toolId,
            simulated_allow: decision.allow,
            simulated_reason: decision.reason,
            simulated_would_dispatch: decision.wouldDispatch ?? false,
            decision_applied: false,
          });
        } catch { /* shadow telemetry reste fail-open */ }
        try {
          const actual = decision.allow && decision.wouldDispatch !== false
            ? await runInShadowGatewayContext({
              conversationId: context.conversation_id,
              tool: toolId,
              args,
              effect: () => rawDispatch(toolId, args, context),
            })
            : await rawDispatch(toolId, args, context);
          try {
            insertAuditEvent("continuity.shadow.dispatch_comparison", "continuity", {
              mission_id: run.id,
              tool_id: toolId,
              simulated_allow: decision.allow,
              simulated_would_dispatch: decision.wouldDispatch ?? false,
              actual_dispatch_called: true,
              actual_ok: actual.ok,
              decision_applied: false,
            });
          } catch { /* shadow telemetry reste fail-open */ }
          return actual;
        } catch (error) {
          try {
            insertAuditEvent("continuity.shadow.dispatch_comparison", "continuity", {
              mission_id: run.id,
              tool_id: toolId,
              simulated_allow: decision.allow,
              simulated_would_dispatch: decision.wouldDispatch ?? false,
              actual_dispatch_called: true,
              actual_ok: false,
              actual_threw: true,
              decision_applied: false,
            });
          } catch { /* shadow telemetry reste fail-open */ }
          throw error;
        }
      };
    }

    prepareAgentWorkspace(convId, ws.repoPath, accessMode);
    push(`\n🤖 L'agent (${driver.model}) travaille…\n`);

    const agRun = createRun({ user_id: "bibi", conversation_id: convId, goal: opts.goal, model: driver.model, driver_identity: driver.identity });
    safeUpdate({ agentic_run_id: agRun.id });
    safeAgents(agRun.agent_ids);
    opts.emit({ type: "engine.phase", runId: run.id, phase: "execute", status: "started", agents: agRun.agent_ids });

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
    const wsGoal = `${buildWorkspaceSystemPrefix(ws)}${ctxBlock}${planBlock}${brief ? `\n\n${brief}` : ""}\n\n[Objectif]\n${opts.goal}`;
    const result = await runAgenticLoop({
      goal: wsGoal,
      user_id: "bibi",
      conversation_id: convId,
      mission_id: run.id,
      driver,
      signal: opts.signal,
      maxIterations: opts.maxAgentIterations,
      toolSpecs: opts.testMode ? undefined : buildEngineToolSpecs(accessMode),
      confirmationExemptToolIds: MUTATING_FILESYSTEM_TOOLS,
      dispatch: effectiveDispatch ?? (opts.testMode ? mockDispatch : opts.dispatch),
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
    // Spec 007 — frontière execute→verify : plafond $ de la mission atteint ⇒
    // aucun verify, aucun auto-fix, aucune livraison.
    if (missionGuardBeat("execute→verify")) return guardStopped();

    // Sous continuity, seule la next_safe_action canonique est autorisée à
    // muter le workspace et elle vient d'être receiptée par effectiveDispatch.
    // VERIFY peut exécuter le repo sur un bind RW, AUTO-FIX redéclenche l'agent,
    // et la collecte du diff fait `git add -A` : ces chemins restent donc
    // fermés tant qu'ils ne sont pas eux-mêmes modélisés comme actions Capsule.
    if (continuityExecution && execOk) {
      insertAuditEvent("continuity.engine.post_dispatch_skipped", "continuity", {
        mission_id: run.id,
        run_id: continuityExecution.missionRun.run_id,
        skipped_phases: ["verify", "autofix", "diff", "review", "delivery"],
        reason: "actions post-dispatch sans receipt interdites",
      });
      push("\n\n🔒 Continuity : phases post-dispatch non receiptées désactivées.");
    }

    // ── PHASE 2.5 — VERIFY + AUTO-FIX (4.1) : lance les tests/build, et si rouge,
    //    re-exécute l'agent avec la sortie d'échec → re-verify, borné
    //    (engine.autofix.max_attempts, défaut 2). « Itère jusqu'au vert ». La
    //    livraison reste gatée par Bibi ; chaque tour de fix est borné par le
    //    kill-switch coût (6.A.1). ──
    // Statut de vérification du travail produit. Initialisé à « non vérifié » :
    // tant qu'une exécution de test n'a pas RÉELLEMENT eu lieu et réussi, aucun
    // chemin ne doit pouvoir le rendre positif. Verify désactivé, cage
    // indisponible, aucune commande détectée, interruption : tout cela reste
    // `unverified`. Seul un `ran === true && ok === true` le fait basculer.
    let verification: "verified" | "unverified" | "failed" = "unverified";
    // Identité du contenu au moment du DERNIER verify. Hissée ici pour pouvoir
    // être recomparée au contenu réellement livré (cf. création du patch).
    let contenuTesté: string | null = null;
    let lastVerifyResult: VerifyResult | null = null;
    if (accessMode === "WRITE" && !continuityExecution && !opts.testMode && execOk && isVerifyEnabled()) {
      opts.emit({ type: "engine.phase", runId: run.id, phase: "verify", status: "started" });
      push("\n\n🧪 Vérification (tests/build)…");
      try {
        const verifyRunner = opts.verifyRunner ?? runWorkspaceVerify;
        // L'identité vient de la copie privée présentée à la cage. Hacher le
        // workspace partagé avant l'appel ne prouve pas quelle entrée a tourné.
        const fix = await runVerifyFixLoop({
          maxAttempts: getAutofixMaxAttempts(),
          signal: opts.signal,
          verify: async (sig) => {
            const result = await verifyRunner(ws.repoPath, sig);
            lastVerifyResult = result;
            contenuTesté = result.contentIdentity ?? null;
            return result;
          },
          buildFixGoal: (v, n) => buildFixGoal(wsGoal, v, n),
          reExecuteAgent: async (fixGoal, n) => {
            // Spec 007 — battement avant chaque tentative : au cap, aucun nouveau run agentique.
            if (missionGuardBeat(`autofix:${n}`)) return { status: "guard_stopped" };
            push(`\n\n🔧 Auto-fix (tentative ${n})…\n`);
            const fixRun = createRun({ user_id: "bibi", conversation_id: convId, goal: fixGoal, model: driver.model, driver_identity: driver.identity });
            const r = await runAgenticLoop({
              goal: fixGoal,
              user_id: "bibi",
              conversation_id: convId,
              mission_id: run.id,
              driver,
              signal: opts.signal,
              maxIterations: opts.maxAgentIterations,
              toolSpecs: buildEngineToolSpecs(accessMode),
              confirmationExemptToolIds: MUTATING_FILESYSTEM_TOOLS,
              dispatch: effectiveDispatch ?? opts.dispatch,
              recorder: dbRecorder(fixRun.id),
              onToolEvent: (e) => {
                const label = e.tool_id ?? e.fn_name;
                const v = e.blocked_by_safety ? "🛡️ bloqué" : e.ok ? "✓" : `✗ ${(e.error ?? "").slice(0, 80)}`;
                push(`\n  🔧 ${label} ${v}`);
              },
            });
            insertAuditEvent("engine.autofix", "engine", { run_id: run.id, attempt: n, fix_status: r.status, agentic_run_id: fixRun.id });
            // Spec 007 — battement AU RETOUR de la tentative (finding Codex #197) : la
            // dépense du fix compte avant re-verify et livraison, sans dépendre du
            // démarrage d'une tentative suivante (verify vert ou dernière tentative).
            if (missionGuardBeat(`autofix:${n}→verify`)) return { status: "guard_stopped" };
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
            insertAuditEvent("engine.verify", "engine", {
              run_id: run.id, command: v.command, ok: v.ok, isolated: v.isolated,
              attempt: e.attempt, exit_code: v.exitCode, timed_out: v.timedOut,
              duration_ms: v.durationMs, content_tree: contenuTesté,
            });
          },
        });
        // Spec 007 — une tentative refusée par le garde-fou de mission termine la mission.
        if (missionGuard.level === "stopped") return guardStopped();
        if (fix.outcome === "aborted") {
          insertAuditEvent("engine.verify_interrupted", "engine", {
            run_id: run.id, attempts: fix.attempts, verification: "unverified",
          });
          safeUpdate({ status: "aborted", phase: "verify", finished_at: new Date().toISOString() });
          opts.emit({ type: "engine.phase", runId: run.id, phase: "verify", status: "error" });
          push("\n⏹️ Vérification interrompue. Aucun patch livré.");
          return finish("error");
        }
        if (fix.attempts > 0) {
          push(`\n   ↳ auto-fix : ${fix.attempts} tentative(s) → ${fix.outcome === "pass" ? "✅ vert" : "toujours rouge, livraison gatée (revue humaine)"}.`);
        }
        // `ok` seul ne suffit PAS : `runWorkspaceVerify` rend `ran:false, ok:true`
        // quand aucune commande de test n'est détectée. Sans le `ran`, un projet
        // SANS TESTS était présenté comme vérifié — un faux succès. On exige donc
        // qu'une commande ait réellement tourné ET qu'elle soit verte.
        const aRéellementTourné = fix.verify?.ran === true;
        verification = verificationFromVerify(fix.verify);
        // Revue indépendante (HIGH `verification-content-binding`) : un verify
        // vert ne suffit pas à dire « vérifié ». Encore faut-il savoir SUR QUOI
        // il a porté. Si l'identité du contenu testé est inconnue (workspace
        // illisible, trop de fichiers, budget dépassé), le résultat n'est lié à
        // rien : on retombe sur « non vérifié » plutôt que d'affirmer.
        if (verification === "verified" && contenuTesté === null) {
          verification = "unverified";
        }
        const finalOk = verification === "verified";
        insertAuditEvent("engine.verify_outcome", "engine", {
          run_id: run.id,
          verification,
          autofix_outcome: fix.outcome,
          attempts: fix.attempts,
          ran: aRéellementTourné,
          command: fix.verify?.command ?? null,
          content_tree: contenuTesté,
          reason: aRéellementTourné
            ? (contenuTesté === null ? "identité du contenu testé inconnue" : null)
            : (fix.verify?.summary ?? "verify jamais exécuté").slice(0, 300),
        });
        if (!finalOk) {
          push(
            `\n   ⚠️ Travail NON VALIDÉ : ${
              aRéellementTourné ? "les tests ne passent pas" : "aucune exécution de test n'a eu lieu"
            }.`,
          );
        }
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
    let deliveryError: string | null = null;
    // Arrêt demandé : aucune collecte, aucun patch, aucune revue ni livraison ensuite.
    const stopped = (): boolean => opts.signal?.aborted === true;
    // Collecte du diff, relevé du contenu livré et patch vérifié sont synchrones :
    // une demande d'arrêt reçue pendant ce temps n'est traitée qu'en rendant la
    // main à la boucle (un tour pour lire le socket, un pour router la requête).
    const yieldForStop = async (): Promise<void> => {
      for (let i = 0; i < 2; i++) await new Promise<void>((resolve) => setImmediate(resolve));
    };
    if (accessMode === "WRITE" && !continuityExecution && !opts.testMode && execOk && !stopped()) {
      let diff = "";
      let diffFailed = false;
      try {
        assertEngineAdmissionsOpen();
        const diffCollector = opts.diffCollector ?? (async (repoPath: string, baseRef: string) =>
          collectTrustedWorkspaceDiff(repoPath, baseRef));
        diff = await diffCollector(ws.repoPath, ws.baseRef);
        assertEngineAdmissionsOpen();
      } catch (e) {
        diffFailed = true;
        deliveryError = String(e);
        insertAuditEvent("engine.diff_error", "engine", { run_id: run.id, error: deliveryError });
      }
      const contenuLivré = !diffFailed && diff.trim().length > 0 ? workspaceContentIdentity(ws.repoPath) : null;
      await yieldForStop();
      if (diffFailed) {
        push("\n\n❌ Livraison impossible : le diff n'a pas pu être figé sans modifier le workspace. Le run est en erreur ; aucune livraison n'est annoncée.");
      } else if (stopped()) {
        push("\n\n⏹️ Interrompu avant la livraison. Aucun patch créé.");
      } else if (diff.trim().length === 0) {
        push("\n\n📦 Aucun fichier modifié : la réponse est dans le texte ci-dessus, il n'y a pas de fichier à livrer.");
      } else {
        // Revue indépendante (HIGH `verification-content-binding`) : le statut
        // doit porter sur ce qui est LIVRÉ, pas seulement sur ce qui a été testé.
        // Si le contenu a bougé entre le dernier test et la collecte du diff, le
        // vert ne vaut plus pour ce patch.
        if (verification === "verified" && (contenuLivré === null || contenuLivré !== contenuTesté)) {
          insertAuditEvent("engine.verification_content_mismatch", "engine", {
            run_id: run.id,
            content_tested: contenuTesté,
            content_delivered: contenuLivré,
          });
          push("\n   ⚠️ Le contenu livré ne correspond pas à celui qui a été testé — patch NON VALIDÉ.");
          verification = "unverified";
        }
        const proposal = {
          projectId: ws.projectId,
          title: opts.goal.slice(0, 120),
          diffText: diff,
          baseRef: ws.baseRef,
          author: "boby-engine",
          // Un patch exportable doit dire s'il a été testé. Sans ce champ, rien
          // ne distinguait « testé vert » de « jamais testé » : les deux
          // sortaient identiques.
          verification,
        };
        // Test injections may exercise presentation contracts, but cannot mint
        // a runtime receipt that authorizes a later application.
        const patch = verification === "verified" && lastVerifyResult && !opts.verifyRunner && !opts.diffCollector
          ? createVerifiedPatchProposal({ proposal, workspacePath: ws.repoPath, engineRunId: run.id, result: lastVerifyResult })
          : createPatchProposal(proposal);
        patchId = patch.id;
        safeUpdate({ patch_proposal_id: patch.id, status: "reviewing", phase: "review" });
        await yieldForStop();
        const sceau = verification === "verified"
          ? "✅ vérifié (tests exécutés et verts)"
          : verification === "failed"
            ? "❌ NON VALIDÉ — tests exécutés et ROUGES"
            : "⚠️ NON VALIDÉ — aucun test n'a été exécuté";
        push(`\n\n📦 Patch produit (${diff.split("\n").length} lignes) — ${sceau}.`);

        // Revue croisée claude + codex (CLI gratuit), si activée. Non-fatale :
        // le patch est livré même si la revue échoue (verdict informatif).
        if (!isEngineReviewEnabled() || conns.length === 0) {
          // Une revue annoncée qui n'a pas lieu doit se voir. Elle était
          // simplement absente du déroulé : ni ligne, ni événement, ni indice.
          insertAuditEvent("engine.review_skipped", "engine", {
            run_id: run.id,
            patch_id: patch.id,
            reason: !isEngineReviewEnabled() ? "engine.review.enabled=false" : "aucun participant council",
          });
          push("\n   _(revue non exécutée : " +
            (!isEngineReviewEnabled() ? "désactivée par réglage" : "aucun participant council") + ".)_");
        }
        if (isEngineReviewEnabled() && conns.length > 0 && !stopped()) {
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
            opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "started", agents: reviewers });
            safeAgents(reviewers);
            const review = await reviewPatchWithCouncil({ patch, projectId: ws.projectId, agents: reviewers, signal: opts.signal });
            if (stopped()) {
              // Les votes annulés ne sont pas une revue : rien n'est présenté comme fait.
              push("\n   _(revue interrompue par l'arrêt.)_");
              opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "error" });
            } else {
              const votes = review.session.votes.map((v) => `${v.agent}:${v.verdict}`).join(", ");
              push(`\n   Verdict : **${review.verdict}** (${votes}) · lignées : ${lineages.join("+")}`);
              insertAuditEvent("engine.review", "engine", { run_id: run.id, patch_id: patch.id, verdict: review.verdict, reviewers, lineages });
              opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "done" });
            }
          } catch (err) {
            insertAuditEvent("engine.review_error", "engine", { run_id: run.id, patch_id: patch.id, error: (err instanceof Error ? err.message : String(err)).slice(0, 200) });
            push(`\n   _(revue indisponible — patch livré sans verdict.)_`);
            opts.emit({ type: "engine.phase", runId: run.id, phase: "review", status: "error" });
          }
        }

        if (stopped()) {
          push("\n\n⏹️ Interrompu : le patch reste à revoir, il n'est pas annoncé comme livrable.");
        } else {
          opts.emit({ type: "engine.phase", runId: run.id, phase: "deliver", status: "started", agents: agRun.agent_ids });
        }
      }
    }

    // ── État final cohérent (fix review adversariale) ──
    //  - exécution KO        → error / phase=execute.
    //  - diff non figé       → error / phase=execute (jamais de faux DONE).
    //  - OK + patch livré    → done  / phase=deliver.
    //  - OK + rien à livrer  → done  / phase=execute (pas de "deliver" trompeur).
    const completed = execOk && deliveryError === null;
    const finalStatus: "done" | "error" = completed ? "done" : "error";
    // Un arrêt demandé (signal) reste `aborted` : ne pas l'écraser en done/error.
    // Un échec pendant l'extinction aussi : la mission a été coupée (plan v3, question 15).
    const finalDbStatus: EngineRunStatus = opts.signal?.aborted || (finalStatus === "error" && isEngineShuttingDown())
      ? "aborted" : finalStatus;
    const finalPhase: EnginePhase = completed && patchId ? (stopped() ? "review" : "deliver") : "execute";
    let finalError: string | null = null;
    if (deliveryError !== null) finalError = deliveryError.slice(0, 500);
    else if (!execOk) finalError = String(result.error ?? result.status).slice(0, 500);
    const terminal = {
      status: finalDbStatus,
      phase: finalPhase,
      patch_proposal_id: patchId,
      error: finalError,
      finished_at: new Date().toISOString(),
    };
    if (continuityGuardEnabled) {
      // Sous continuité, la clôture appartient à la finalisation continuity : son garde peut refuser
      // l'écriture directe et la mission reste « executing » jusqu'au reçu (comportement attendu).
      safeUpdate(terminal);
      if (finalDbStatus === "done" && finalPhase === "deliver" && patchId) {
        push(
          `\n\n✅ **Livrable prêt** — patch \`${patchId.slice(0, 8)}\` dans le projet \`${ws.slug}\`. ` +
            `Rien n'est écrit dans le projet tant que vous ne l'appliquez pas : ` +
            `utilisez les boutons sous ce message.`,
        );
        opts.emit({ type: "engine.phase", runId: run.id, phase: "deliver", status: "done" });
      }
      log("engine", { run_id: run.id, status: finalDbStatus, phase: finalPhase, patch: patchId });
      return finish(finalDbStatus === "aborted" ? "error" : finalStatus);
    }
    // Hors continuité, une écriture terminale refusée doit passer par le traitement d'erreur, sans réexécuter la mission.
    updateEngineRun(run.id, terminal);
    const stored = getEngineRun(run.id);
    // L'écriture conditionnelle du store préserve un arrêt intervenu dans un autre processus.
    if (stored?.status === "aborted") return finish("error");
    if (stored?.status !== finalDbStatus || !stored.finished_at) {
      throw new Error("La clôture de la mission n’a pas pu être confirmée.");
    }
    if (stored.status === "done" && finalPhase === "deliver" && patchId) {
      push(
        `\n\n✅ **Livrable prêt** — patch \`${patchId.slice(0, 8)}\` dans le projet \`${ws.slug}\`. ` +
          `Rien n'est écrit dans le projet tant que vous ne l'appliquez pas : ` +
          `utilisez les boutons sous ce message.`,
      );
      opts.emit({ type: "engine.phase", runId: run.id, phase: "deliver", status: "done" });
    }
    log("engine", { run_id: run.id, status: stored.status, phase: finalPhase, patch: patchId });
    return finish(finalStatus);
  } catch (err) {
    const m = err instanceof Error ? err.message : String(err);
    try { insertAuditEvent("engine.error", "engine", { run_id: run.id, error: m.slice(0, 300) }); } catch { /* best-effort */ }
    push(`\n\n⚠️ Erreur moteur : ${m}`);
    safeUpdate({ status: opts.signal?.aborted || isEngineShuttingDown() ? "aborted" : "error", error: m.slice(0, 500), finished_at: new Date().toISOString() });
    return finish("error");
  } finally {
    // Spec 007 — la mission n'est plus active : son cumul sort du registre.
    runCostLedger.forgetMission(run.id);
    // Anti-fuite : ferme l'adapter filesystem scopé de ce run (subprocess).
    if (!opts.testMode) {
      try { await closeFilesystemAdapter(convId); } catch { /* best-effort */ }
    }
  }
}
