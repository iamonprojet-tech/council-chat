// PR-B v0.89.0 — Executor des workflows.
//
// Exécute les steps du DAG dans l'ordre topologique. Pour chaque step :
//   1. Vérifier que tool_id existe dans registry (sinon handleMissingTool +
//      typosquat check → mark failed avec warning).
//   2. Évaluer checkpoint (test_mode skip / requires_confirm → pause).
//   3. Substituer "input_step:N" / "text_from_step:N" par les résultats
//      des steps amont (résolution simple, suffisante pour le e2e).
//   4. Invoquer le tool via gateway. En mode mock (BOBY_WORKFLOWS_MOCK=1),
//      renvoyer un résultat synthétique sans appeler le réseau.
//   5. Stocker result + status, append audit.

import { allowExternalMcpDispatch, isRegistryEntryCallable } from "../mcp/external/callable.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { handleMissingTool } from "./discovery.ts";
import { evaluateCheckpoint, isDecided } from "./checkpoints.ts";
import {
  consumeApprovedConfirm,
  getPendingConfirm,
  isConfirmReissuable,
  revokeConfirm,
  type ApprovedDispatchReceipt,
} from "../mcp/gateway/human_confirm.ts";
import { toolRequiresHumanConfirm } from "../mcp/gateway/tool_confirm_gate.ts";
import { externalWriteRefusal } from "../broker/last_point.ts";
import { appendAudit } from "./audit_log.ts";
import { detect as detectAsi01 } from "../safety/asi01_detector.ts";
import { isAutonomyHalted } from "../autonomy/halt.ts";
import {
  getWorkflow,
  listSteps,
  updateStep,
  updateWorkflow,
  workflowProjectIds,
  type CreateWorkflowInput,
} from "./store.ts";
import type { WorkflowRow, WorkflowStepRow, WorkflowStepSpec } from "./types.ts";
// Brief 2 v0.91.0 — branchement live executor → tool dispatcher central.
// P1 v1 : la logique de routing (LIVE_INTEGRATIONS / gateway) vit désormais
// dans workflows/dispatch.ts (source unique partagée avec agentic/loop.ts).
import {
  authorizeToolDispatch,
  dispatchToServer,
  type DispatchCtx,
} from "./dispatch.ts";
import { getExistingFilesystemAdapter, getOrCreateFilesystemAdapter, setConvServerState } from "../mcp/gateway/state.ts";
import { listAll as listAllRegistryEntries } from "../mcp/gateway/tools_registry.ts";
import type { McpServerId } from "../mcp/gateway/types.ts";

const MOCK_MODE = () => process.env.BOBY_WORKFLOWS_MOCK === "1";

// Injection facultative pour tests : permet de remplacer le dispatcher live.
// Par défaut: undefined → utilise dispatchToServer (workflows/dispatch.ts).
let dispatchOverride: DispatchFn | null = null;
type DispatchFn = (
  tool_id: string,
  server_id: string,
  args: Record<string, unknown>,
  ctx: DispatchCtx,
) => Promise<{ ok: boolean; data?: unknown; error?: string }>;

/** Test-only: substitue le dispatcher live (réinitialiser à null après usage). */
export function _setDispatchForTest(fn: DispatchFn | null): void {
  dispatchOverride = fn;
}

export interface ExecuteResult {
  ok: boolean;
  workflow: WorkflowRow;
  needs_human?: { confirm_id: string; step_index: number; reason: string };
  error?: string;
}

function resolveArgs(
  args: Record<string, unknown>,
  prior: Record<number, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "input_step" || k === "text_from_step") {
      const idx = typeof v === "number" ? v : Number(v);
      const upstream = prior[idx];
      out[k === "input_step" ? "input" : "text"] = upstream ?? "";
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function invokeTool(
  tool_id: string,
  args: Record<string, unknown>,
  ctx: DispatchCtx,
  test_mode: boolean,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  // FIX AUDIT (test_mode bypass) : un workflow test_mode est un DRY-RUN. Avant,
  // test_mode sautait la confirmation humaine (checkpoints.ts) MAIS invokeTool
  // dispatchait quand même EN LIVE (mock seulement si BOBY_WORKFLOWS_MOCK=1) →
  // des steps Slack/Telegram/write s'exécutaient sans approbation. On force donc
  // le mock pour test_mode (comme agentic/engine) : aucun effet de bord réel,
  // sauter le confirm devient inoffensif.
  if (MOCK_MODE() || test_mode) {
    // Mode mock pour CI/tests offline : retourne un résultat synthétique.
    return {
      ok: true,
      data: {
        mock: true,
        tool_id,
        echoed_args: args,
        synthetic_result: `[MOCK] ${tool_id} executed with args keys=${Object.keys(args).join(",")}`,
      },
    };
  }
  // Brief 2 v0.91.0 — Codex BLOQUANT #2 fix: branchement LIVE.
  // Plus de "mock-only" return ; on dispatche réellement via gateway ou
  // integrations selon le server_id du tool registry.
  const entry = getEntry(tool_id);
  if (!entry) {
    return { ok: false, error: `tool ${tool_id} not in registry` };
  }
  if (!isRegistryEntryCallable(entry)) {
    return { ok: false, error: "install_status not callable" };
  }
  if (entry.server_id.startsWith("mcp:")) {
    const allowed = allowExternalMcpDispatch(tool_id, entry.server_id);
    if (!allowed.ok) return { ok: false, error: allowed.error };
  }
  if (dispatchOverride) {
    const authorization = authorizeToolDispatch(tool_id, args, ctx, entry.server_id);
    if (!authorization.ok) return authorization.result;
    return dispatchOverride(tool_id, entry.server_id, args, ctx);
  }
  return dispatchToServer(tool_id, entry.server_id, args, ctx);
}

// Fix cross-audit Codex : strict whitelist par spec brief.
// - timeout générique retiré (matchait des messages applicatifs non-transient)
// - ECONNREFUSED retiré (= service down/misconfigured, le retry retarde le fail diagnostique)
const TRANSIENT_ERROR_RE = /\bETIMEDOUT\b|\bECONNRESET\b|HTTP 5\d\d/i;
const NON_REPLAYABLE_CAPABILITIES = new Set(["external_write", "monetary", "irreversible"]);

export function automaticRetryBudget(tool_id: string): number {
  const entry = getEntry(tool_id);
  if (entry?.capabilities.some((capability) => NON_REPLAYABLE_CAPABILITIES.has(capability))) {
    return 0;
  }
  return 3;
}

function isTransientError(err: string | undefined): boolean {
  if (!err) return false;
  return TRANSIENT_ERROR_RE.test(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}

// Arrêt : cancel() écrit `cancelled` en base ; l'exécution le relit à chaque
// frontière (tête de vague, avant chaque tentative, après la vague). Une étape
// déjà partie vers son outil n'est pas interrompue : l'arrêt est effectif à la
// fin de la vague en cours.
const STOPPED_ERROR = "workflow arrêté par l'utilisateur";

function isCancelled(workflow_id: string): boolean {
  return getWorkflow(workflow_id)?.status === "cancelled";
}

// Exécutions en cours DANS CE PROCESSUS. Un workflow `running` absent d'ici
// n'a plus d'exécution (état périmé) : son arrêt est immédiat.
const inFlight = new Map<string, Promise<ExecuteResult>>();

/** Fin de l'exécution en cours de ce workflow dans ce processus, sinon null. */
export function workflowInFlight(workflow_id: string): Promise<ExecuteResult> | null {
  return inFlight.get(workflow_id) ?? null;
}

// PR-PERF v0.94.0 — Phase d'invocation isolée pour pouvoir paralléliser
// les steps indépendants via Promise.all. Inclut le safety hook ASI01 +
// l'appel dispatcher + la persistance du résultat. NE touche PAS au status
// du workflow (responsabilité du caller pour rester déterministe entre vagues).
async function invokeStepWithSafety(opts: {
  workflow_id: string;
  s: WorkflowStepRow;
  spec: WorkflowStepSpec;
  priorResults: Record<number, unknown>;
  user_id: string;
  test_mode: boolean;
  confirmation_receipt?: ApprovedDispatchReceipt;
}): Promise<{ ok: true; data: unknown } | { ok: false; error: string; safety_blocked?: boolean }> {
  const { workflow_id, s, spec, priorResults, user_id, test_mode, confirmation_receipt } = opts;
  // Arrêté avant le départ de l'étape : elle n'a pas été exécutée, elle reste en attente.
  if (isCancelled(workflow_id)) return { ok: false, error: STOPPED_ERROR };
  const args = resolveArgs(spec.args, priorResults);

  // Safety hook ASI01 — defense-in-depth après approve (cf. Brief 3 bloquant #1).
  const safetyText = `${s.tool_id}\n${JSON.stringify(args)}`;
  const safetyVerdict = detectAsi01(safetyText);
  if (safetyVerdict.level === "high") {
    const reason = `safety ASI01 block (hits: ${safetyVerdict.hits.map((h) => h.id).join(",")})`;
    updateStep(workflow_id, s.step_index, {
      status: "failed",
      error: reason,
      finished_at: new Date().toISOString(),
    });
    appendAudit({
      ts: new Date().toISOString(),
      workflow_id,
      kind: "safety.blocked",
      payload: { step_index: s.step_index, tool_id: s.tool_id, hits: safetyVerdict.hits },
    });
    return { ok: false, error: reason, safety_blocked: true };
  }

  updateStep(workflow_id, s.step_index, {
    status: "running",
    started_at: new Date().toISOString(),
  });
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "step.start",
    payload: { step_index: s.step_index, tool_id: s.tool_id },
  });

  // Une écriture externe peut avoir réussi côté fournisseur avant un HTTP 500.
  // Sans clé d'idempotence prouvée, la rejouer créerait jusqu'à quatre effets.
  const MAX_RETRIES = automaticRetryBudget(s.tool_id);
  const BASE_DELAYS_MS = [1000, 2000, 4000];
  let lastError: string | undefined;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    // Kill-switch global : ne tente PAS (ni ne re-tente) un step si halt posé.
    if (isAutonomyHalted()) {
      lastError = 'autonomie suspendue (autonomy.halt actif)';
      break;
    }
    // Pas de nouvelle tentative après un arrêt (l'étape a déjà été tentée : échec).
    if (attempt > 0 && isCancelled(workflow_id)) {
      lastError = STOPPED_ERROR;
      break;
    }
    const result = await invokeTool(s.tool_id, args, {
      user_id,
      conversation_id: `workflow:${workflow_id}`,
      confirmation_receipt,
    }, test_mode);
    if (result.ok) {
      updateStep(workflow_id, s.step_index, {
        status: "done",
        result: result.data,
        finished_at: new Date().toISOString(),
      });
      appendAudit({
        ts: new Date().toISOString(),
        workflow_id,
        kind: "step.done",
        payload: { step_index: s.step_index, tool_id: s.tool_id },
      });
      return { ok: true, data: result.data };
    }

    lastError = result.error ?? "step failed";

    // Arrêté pendant la tentative : pas d'attente de nouvelle tentative.
    if (attempt < MAX_RETRIES && isTransientError(lastError) && !isCancelled(workflow_id)) {
      const jitter = 0.8 + Math.random() * 0.4; // ±20 %
      const delay = Math.round(BASE_DELAYS_MS[attempt]! * jitter);
      appendAudit({
        ts: new Date().toISOString(),
        workflow_id,
        kind: "step.retry",
        payload: { step_index: s.step_index, tool_id: s.tool_id, attempt: attempt + 1, error: lastError },
      });
      await sleep(delay);
      continue;
    }

    // Fatal ou retries épuisés → échec définitif.
    break;
  }

  updateStep(workflow_id, s.step_index, {
    status: "failed",
    error: lastError ?? "unknown",
    finished_at: new Date().toISOString(),
  });
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "step.failed",
    payload: { step_index: s.step_index, tool_id: s.tool_id, error: lastError },
  });
  return { ok: false, error: lastError ?? "step failed" };
}

export function execute(workflow_id: string, opts: { quietCheckpoint?: boolean } = {}): Promise<ExecuteResult> {
  // Une exécution déjà en cours ici est rendue telle quelle : un 2e appel
  // (reprise après pause, double /execute) ne relance jamais une étape.
  const current = inFlight.get(workflow_id);
  if (current) return current;
  const run = executeInner(workflow_id, opts.quietCheckpoint === true);
  // Inscription synchrone, avant toute attente.
  inFlight.set(workflow_id, run);
  const done = (): void => { if (inFlight.get(workflow_id) === run) inFlight.delete(workflow_id); };
  run.then(done, done);
  return run;
}

/** `quietCheckpoint` : la demande d'accord d'étape est créée sans notification (voir la route /approve). */
async function executeInner(workflow_id: string, quietCheckpoint = false): Promise<ExecuteResult> {
  let wf = getWorkflow(workflow_id);
  if (!wf) return { ok: false, workflow: null as unknown as WorkflowRow, error: "workflow not found" };
  if (wf.status === "done") return { ok: true, workflow: wf };
  if (wf.status === "cancelled") return { ok: false, workflow: wf, error: "workflow cancelled" };
  // Session nuit 28-mai R2 — gate pending_approval/expired/failed. Sans ces 3
  // gardes, execute(wfId) sur un workflow non-approuvé exécutait quand même
  // les steps via la boucle topologique → bypass de l'approval Bibi. Trouvé
  // par l'e2e test "write step → pending_approval (pas d'execute auto)".
  if (wf.status === "pending_approval") {
    return {
      ok: false,
      workflow: wf,
      error: "workflow requires explicit approval (POST /api/workflows/:id/approve)",
    };
  }
  if (wf.status === "expired") {
    return { ok: false, workflow: wf, error: "workflow expired (TTL exceeded)" };
  }
  if (wf.status === "failed") {
    return { ok: false, workflow: wf, error: "workflow already failed" };
  }
  // Anti-double-dispatch (fix audit) : un workflow déjà "running" = appel
  // concurrent (retry réseau, double /execute, /approve + retry). No-op idempotent.
  // execute() passe "planned"→"running" de façon SYNCHRONE avant son 1er await
  // (et marque les steps "running" de même) → ce garde attrape tout 2e appel
  // avant qu'il puisse re-dispatcher un step à effet de bord externe. Le resume
  // après pause tourne en statut "paused" (pas "running"), donc non impacté.
  if (wf.status === "running") {
    return { ok: true, workflow: wf };
  }
  // Un refus enregistré reste définitif même si la politique de l'outil a changé.
  if (wf.status === "paused" && wf.confirm_id && isDecided(wf.confirm_id) === "denied") {
    cancel(workflow_id, wf.confirm_id);
    return { ok: false, workflow: getWorkflow(workflow_id)!, error: "validation humaine refusée" };
  }
  // KILL-SWITCH GLOBAL (autonomy.halt) — audit Codex CRITICAL : un workflow
  // approuvé exécute des tools de façon autonome ; refuse de (re)lancer si halt.
  if (isAutonomyHalted()) {
    return { ok: false, workflow: wf, error: 'autonomie suspendue (autonomy.halt actif) — workflow non lancé' };
  }

  if (wf.status === "planned") {
    updateWorkflow(workflow_id, {
      status: "running",
      started_at: new Date().toISOString(),
    });
    wf = getWorkflow(workflow_id)!;
  }

  // Hardening 28-mai — auto-enable des servers requis pour la conv workflow.
  // Sans ça, le safety hook gateway refuse "server X not enabled for
  // conversation" parce que la conv `workflow:<wf_id>` est neuve. Single-user
  // boby : tous les servers ready sont accessibles aux workflows. On accorde
  // automatiquement les scopes requis par chaque tool du DAG.
  const convId = `workflow:${workflow_id}`;
  const dagServers = new Set<string>();
  const dagScopesByServer = new Map<string, Set<string>>();
  const allEntries = listAllRegistryEntries();
  const entriesById = new Map(allEntries.map((e) => [e.tool_id, e]));
  for (const step of wf.dag) {
    const entry = entriesById.get(step.tool_id);
    if (!entry) continue;
    dagServers.add(entry.server_id);
    const scopes = dagScopesByServer.get(entry.server_id) ?? new Set<string>();
    for (const s of entry.required_scopes) scopes.add(s);
    dagScopesByServer.set(entry.server_id, scopes);
  }
  for (const server of dagServers) {
    setConvServerState(convId, server as McpServerId, {
      enabled: true,
      grantedScopes: Array.from(dagScopesByServer.get(server) ?? []),
    });
  }

  // État partagé entre les vagues
  const priorResults: Record<number, unknown> = {};
  for (const s of listSteps(workflow_id)) {
    if (s.status === "done" && s.result !== null) {
      priorResults[s.step_index] = s.result;
    }
  }

  // PR-PERF v0.94.0 — exécution par VAGUES topologiques (Kahn's algorithm).
  // Chaque vague = ensemble de steps dont tous les depends_on sont done.
  // Les steps d'une même vague s'exécutent en parallèle via Promise.all.
  // Gain : workflow N→[A,B,C]→Z où A,B,C sont indépendants finit en
  // T(N) + max(T(A),T(B),T(C)) + T(Z) au lieu de la somme.
  while (true) {
    // Kill-switch global : fige le workflow ENTRE les vagues si halt posé en
    // cours d'exécution (audit Codex HIGH — pas seulement à l'entrée).
    if (isAutonomyHalted()) {
      return {
        ok: false,
        workflow: getWorkflow(workflow_id)!,
        error: 'autonomie suspendue (autonomy.halt actif) — workflow figé entre vagues',
      };
    }
    if (isCancelled(workflow_id)) {
      return { ok: false, workflow: getWorkflow(workflow_id)!, error: STOPPED_ERROR };
    }
    const stepsNow = listSteps(workflow_id);

    // Si un step a déjà failed (run antérieur), on signale immédiatement.
    const previouslyFailed = stepsNow.find((s) => s.status === "failed");
    if (previouslyFailed) {
      return {
        ok: false,
        workflow: getWorkflow(workflow_id)!,
        error: `step ${previouslyFailed.step_index} previously failed`,
      };
    }

    const doneSet = new Set(
      stepsNow.filter((s) => s.status === "done" || s.status === "skipped").map((s) => s.step_index),
    );
    // Tout fini ? → break
    if (stepsNow.every((s) => doneSet.has(s.step_index))) break;

    // Identification des steps "ready" : pending + tous depends_on done.
    // On accepte aussi "running" pour rattraper un état laissé en l'air après pause/redémarrage.
    const ready = stepsNow.filter((s) => {
      if (s.status !== "pending" && s.status !== "running") return false;
      const sp = wf!.dag.find((d) => d.index === s.step_index);
      if (!sp) return false;
      return sp.depends_on.every((d) => doneSet.has(d));
    });
    if (ready.length === 0) break; // deadlock ou tout est paused

    // Une vague peut contenir plusieurs écritures sensibles indépendantes.
    // On n'en présente qu'UNE au juge à la fois : sinon le 2e checkpoint
    // interromprait la vague après consommation du 1er et orphelinerait son
    // approbation. Les vagues sans checkpoint restent parallèles.
    const sensitive = ready.find((step) => {
      const entry = getEntry(step.tool_id);
      return entry ? toolRequiresHumanConfirm(step.tool_id, entry.server_id) : false;
    });
    const readyForWave = sensitive ? [sensitive] : ready;

    // --- Pré-validation séquentielle : discovery + checkpoint ---
    // Reste séquentielle car peut return early (pause/cancel/fail-fast).
    const validated: {
      s: WorkflowStepRow;
      spec: WorkflowStepSpec;
      confirmation_receipt?: ApprovedDispatchReceipt;
    }[] = [];
    for (const s of readyForWave) {
      const spec = wf.dag.find((d) => d.index === s.step_index);
      if (!spec) {
        updateStep(workflow_id, s.step_index, { status: "failed", error: "spec missing for step" });
        updateWorkflow(workflow_id, { status: "failed", error: `spec missing index=${s.step_index}` });
        return { ok: false, workflow: getWorkflow(workflow_id)!, error: "spec missing" };
      }

      // Discovery : tool_id existe ?
      const entry = getEntry(s.tool_id);
      if (entry && !isRegistryEntryCallable(entry)) {
        const warning = `tool ${s.tool_id} install_status not callable`;
        updateStep(workflow_id, s.step_index, { status: "failed", error: warning });
        updateWorkflow(workflow_id, { status: "failed", error: warning, finished_at: new Date().toISOString() });
        return { ok: false, workflow: getWorkflow(workflow_id)!, error: warning };
      }
      if (entry?.server_id.startsWith("mcp:")) {
        const allowed = allowExternalMcpDispatch(s.tool_id, entry.server_id);
        if (!allowed.ok) {
          updateStep(workflow_id, s.step_index, { status: "failed", error: allowed.error });
          updateWorkflow(workflow_id, { status: "failed", error: allowed.error, finished_at: new Date().toISOString() });
          return { ok: false, workflow: getWorkflow(workflow_id)!, error: allowed.error };
        }
      }
      // Spec 025 §5.4 : écriture directe hors courtier refusée avant tout checkpoint de confirmation.
      const lastPoint = entry ? externalWriteRefusal(entry.server_id, s.tool_id, "workflows.executor") : null;
      if (lastPoint) {
        updateStep(workflow_id, s.step_index, { status: "failed", error: lastPoint });
        updateWorkflow(workflow_id, { status: "failed", error: lastPoint, finished_at: new Date().toISOString() });
        return { ok: false, workflow: getWorkflow(workflow_id)!, error: lastPoint };
      }
      if (!entry) {
        const report = handleMissingTool(workflow_id, s.tool_id);
        const warning = report.warning
          ? `${report.warning} ; candidates: ${report.candidates.slice(0, 3).map((c) => c.id).join(", ") || "none"}`
          : `tool ${s.tool_id} absent ; candidates: ${report.candidates.slice(0, 3).map((c) => c.id).join(", ") || "none"}`;
        updateStep(workflow_id, s.step_index, { status: "failed", error: warning });
        appendAudit({
          ts: new Date().toISOString(),
          workflow_id,
          kind: "step.failed",
          payload: { step_index: s.step_index, tool_id: s.tool_id, reason: "missing_tool", typosquat_blocked: report.typosquat_blocked },
        });
        updateWorkflow(workflow_id, { status: "failed", error: warning, finished_at: new Date().toISOString() });
        appendAudit({
          ts: new Date().toISOString(),
          workflow_id,
          kind: "workflow.failed",
          payload: { error: warning },
        });
        return { ok: false, workflow: getWorkflow(workflow_id)!, error: warning };
      }

      // Le gateway n'ouvre pas de filesystem de lui-même pour une conversation workflow : sans adaptateur, l'étape
      // échoue APRÈS la validation humaine (accord consommé pour rien). Hors projet : l'atelier de la conversation,
      // comme en discussion. Projet : son dépôt isolé a disparu, on le dit avant de demander quoi que ce soit.
      if (entry.server_id === "filesystem" && !getExistingFilesystemAdapter(convId)) {
        if (workflowProjectIds(wf).length === 0) getOrCreateFilesystemAdapter(convId);
        else {
          const lost = "le dossier isolé de ce projet n'est plus ouvert : relance le projet pour exécuter cette étape";
          updateStep(workflow_id, s.step_index, { status: "failed", error: lost });
          updateWorkflow(workflow_id, { status: "failed", error: lost, finished_at: new Date().toISOString() });
          return { ok: false, workflow: getWorkflow(workflow_id)!, error: lost };
        }
      }

      // requires_confirm calculé côté serveur depuis registry (bloquant #2).
      const effectiveSpec: WorkflowStepSpec = {
        ...spec,
        requires_confirm: toolRequiresHumanConfirm(s.tool_id, entry.server_id),
      };
      let confirmationReceipt: ApprovedDispatchReceipt | undefined;

      // Checkpoint resume : confirm_id existant pour ce step ?
      if (effectiveSpec.requires_confirm && !wf.test_mode && wf.confirm_id && wf.current_step === s.step_index) {
        const decision = isDecided(wf.confirm_id);
        if (decision === "approved") {
          // CONSOMME le confirm (approved → used) avant de l'utiliser — fix audit
          // replay : sans ça, le confirm restait "approved" et pouvait être rejoué
          // via /api/tools/invoke (même classe que F2). Fail-closed si déjà consommé.
          const consumed = consumeApprovedConfirm(wf.confirm_id, wf.user_id);
          if (!consumed.ok || !consumed.receipt) {
            return { ok: false, workflow: getWorkflow(workflow_id)!, error: consumed.error ?? "confirm non consommable" };
          }
          confirmationReceipt = consumed.receipt;
          appendAudit({
            ts: new Date().toISOString(),
            workflow_id,
            kind: "checkpoint.approved",
            payload: { step_index: s.step_index, tool_id: s.tool_id, confirm_id: wf.confirm_id, resumed: true },
          });
          updateWorkflow(workflow_id, { confirm_id: null });
          wf = getWorkflow(workflow_id)!;
        } else if (decision === "expired" && isConfirmReissuable(getPendingConfirm(wf.confirm_id))) {
          // S.1 : une validation échue ne détruit plus le workflow (comme les plans,
          // BOBY-AUDIT-0003) : il reste en pause, sa confirmation se réémet, rien ne part.
          return {
            ok: false,
            workflow: getWorkflow(workflow_id)!,
            error: "validation humaine expirée — à renouveler (POST /api/workflows/:id/reissue-confirm)",
          };
        } else if (decision === "denied" || decision === "expired") {
          appendAudit({
            ts: new Date().toISOString(),
            workflow_id,
            kind: "checkpoint.denied",
            payload: { step_index: s.step_index, tool_id: s.tool_id, confirm_id: wf.confirm_id, decision },
          });
          updateWorkflow(workflow_id, {
            status: "cancelled",
            error: decision === "denied"
              ? "workflow annulé par décision humaine"
              : "workflow annulé car la validation humaine a expiré",
            finished_at: new Date().toISOString(),
          });
          appendAudit({
            ts: new Date().toISOString(),
            workflow_id,
            kind: "workflow.cancelled",
            payload: { reason: `confirm ${decision}` },
          });
          return {
            ok: false,
            workflow: getWorkflow(workflow_id)!,
            error: decision === "denied" ? "validation humaine refusée" : "validation humaine expirée",
          };
        } else {
          return {
            ok: false,
            workflow: getWorkflow(workflow_id)!,
            needs_human: {
              confirm_id: wf.confirm_id,
              step_index: s.step_index,
              reason: "awaiting approval (existing confirm)",
            },
          };
        }
      } else {
        const cp = evaluateCheckpoint(
          workflow_id,
          wf.user_id,
          { ...effectiveSpec, args: resolveArgs(effectiveSpec.args, priorResults) },
          wf.test_mode,
          { server: entry.server_id, conversationId: `workflow:${workflow_id}` },
          !quietCheckpoint,
        );
        if (cp.needs_human) {
          updateStep(workflow_id, s.step_index, { status: "pending" });
          updateWorkflow(workflow_id, {
            status: "paused",
            current_step: s.step_index,
            confirm_id: cp.confirm_id,
          });
          return {
            ok: false,
            workflow: getWorkflow(workflow_id)!,
            needs_human: {
              confirm_id: cp.confirm_id!,
              step_index: s.step_index,
              reason: cp.reason,
            },
          };
        }
      }

      validated.push({ s, spec, confirmation_receipt: confirmationReceipt });
    }

    if (validated.length === 0) break;

    // --- Phase parallèle : invoke + safety + persist via Promise.all ---
    const invocations = validated.map((v) =>
      invokeStepWithSafety({
        workflow_id,
        s: v.s,
        spec: v.spec,
        priorResults,
        user_id: wf!.user_id,
        test_mode: wf!.test_mode,
        confirmation_receipt: v.confirmation_receipt,
      }),
    );
    // Toute la vague est terminée avant de rendre la main, même si une étape
    // lève : l'exécution (et son entrée au registre) ne finit qu'ensuite.
    const settled = await Promise.allSettled(invocations);
    const rejected = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (rejected) {
      // L'étape qui a levé a démarré : elle est close en échec (compte rendu exact).
      settled.forEach((r, i) => {
        if (r.status !== "rejected") return;
        updateStep(workflow_id, validated[i]!.s.step_index, {
          status: "failed",
          error: r.reason instanceof Error ? r.reason.message : String(r.reason),
          finished_at: new Date().toISOString(),
        });
      });
      throw rejected.reason;
    }
    const results = settled.map((r) => (r as PromiseFulfilledResult<Awaited<(typeof invocations)[number]>>).value);
    // Arrêt pendant la vague : ses résultats sont gardés, rien d'autre n'est écrit.
    if (isCancelled(workflow_id)) {
      return { ok: false, workflow: getWorkflow(workflow_id)!, error: STOPPED_ERROR };
    }

    for (let i = 0; i < results.length; i++) {
      const r = results[i]!;
      const step_index = validated[i]!.s.step_index;
      if (r.ok) {
        priorResults[step_index] = r.data;
      } else {
        updateWorkflow(workflow_id, {
          status: "failed",
          error: r.error,
          finished_at: new Date().toISOString(),
        });
        appendAudit({
          ts: new Date().toISOString(),
          workflow_id,
          kind: "workflow.failed",
          payload: { error: r.error, blocked_by_safety: r.safety_blocked === true },
        });
        return { ok: false, workflow: getWorkflow(workflow_id)!, error: r.error };
      }
    }

    // current_step = max index réussi + 1 (compat resume path).
    const maxIdx = Math.max(...validated.map((v) => v.s.step_index));
    updateWorkflow(workflow_id, { current_step: maxIdx + 1 });
  }

  updateWorkflow(workflow_id, {
    status: "done",
    finished_at: new Date().toISOString(),
  });
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "workflow.done",
    payload: { steps: listSteps(workflow_id).length },
  });
  return { ok: true, workflow: getWorkflow(workflow_id)! };
}

export function cancel(workflow_id: string, deniedConfirmId?: string): boolean {
  const wf = getWorkflow(workflow_id);
  if (!wf) return false;
  if (wf.status === "done" || wf.status === "cancelled" || wf.status === "failed") return false;
  if (deniedConfirmId !== undefined && wf.confirm_id !== deniedConfirmId) return false;
  updateWorkflow(workflow_id, {
    status: "cancelled",
    finished_at: new Date().toISOString(),
    ...(deniedConfirmId ? { error: "workflow annulé par décision humaine" } : {}),
  });
  if (deniedConfirmId) {
    appendAudit({
      ts: new Date().toISOString(), workflow_id, kind: "checkpoint.denied",
      payload: { step_index: wf.current_step, confirm_id: deniedConfirmId, decision: "denied", tool_id: wf.dag.find((step) => step.index === wf.current_step)?.tool_id },
    });
  }
  // Validation pendante (ou accordée non consommée) révoquée : plus utilisable ensuite.
  const confirmDenied = wf.confirm_id ? revokeConfirm(wf.confirm_id, wf.user_id) : false;
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "workflow.cancelled",
    payload: { previous_status: wf.status, in_flight: inFlight.has(workflow_id), confirm_denied: confirmDenied },
  });
  return true;
}

export type { CreateWorkflowInput };
