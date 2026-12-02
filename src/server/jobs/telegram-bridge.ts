// Bridge pipeline ↔ Telegram bot.
//
// Connecte :
// - Pipeline hook onAwaitingApproval(jobId, intent) → requestApproval
//   (envoie un message Telegram avec boutons inline approve/reject).
// - Callback approval (côté handlers.ts / approvals.ts) → appendRunEvent
//   pour faire la transition AWAITING_APPROVAL → ROUTED ou → CANCELLED.
//
// Les approvals créées par ce bridge stockent le jobId dans le subject
// (préfixe "job:") et dans payloadJson via createApproval — on récupère
// le jobId depuis l'approval au moment du callback.
//
// IMPORTANT : ce module n'attache PAS le handler de callback automatiquement.
// Il expose `onApprovalDecided(approvalId, decision)` que index.ts doit
// brancher après le decideApproval natif des handlers Telegram.

import { createHash } from "node:crypto";
import {
  getApproval,
  type Approval,
  type ApprovalDecision,
  type ApprovalStatus,
} from "../telegram/approvals.ts";
import { notifyInfo, requestDurableApproval } from "../telegram/notify.ts";
import {
  canTransition,
  IllegalTransitionError,
  type JobState,
} from "./state-machine.ts";
import { appendRunEvent, getJob, listJobEvents } from "./store.ts";
import { canonicalizePayload } from "./hash-chain.ts";
import { matchesRecordedReceipt } from "./approval_application.ts";
import {
  deployApprovalId,
  frozenPatchReceiptFromPayload,
  type FrozenPatch,
  type FrozenPatchReceipt,
} from "./deploy.ts";

const JOB_ID_PREFIX = "boby-job:";
const DEPLOY_ID_PREFIX = "boby-deploy:";
const TELEGRAM_FULL_DIFF_LIMIT_BYTES = 1800;
// TAB/LF/CR sont les seuls contrôles autorisés dans une vue humaine. Les
// séparateurs Unicode et tous les Default_Ignorable (bidi, BOM, soft hyphen,
// zero-width, variation selectors…) sont rejetés : plusieurs d'entre eux
// changent la lecture ou même la sémantique sans être visibles dans Telegram.
const UNSAFE_REVIEW_TEXT = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|\p{Zl}|\p{Zp}|\p{Default_Ignorable_Code_Point}/u;

interface ApprovalIdentity {
  id: string;
  kind: string;
  ref_id: string;
  subject: string;
  payload: Record<string, unknown>;
}

export function planApprovalId(jobId: string, generation?: number): string {
  if (generation === undefined) generation = 1;
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error("Génération d'approval plan invalide");
  }
  const material = generation === 1 ? jobId : `${jobId}\0generation:${generation}`;
  return `plan_${createHash("sha256").update(material, "utf8").digest("hex").slice(0, 40)}`;
}

function approvalGeneration(
  jobId: string,
  state: "AWAITING_APPROVAL" | "AWAITING_DEPLOY_APPROVAL",
): number {
  const generation = listJobEvents(jobId)
    .filter((event) => event.toState === state).length;
  if (generation < 1) {
    throw new Error(`Aucune génération ${state} durable pour ${jobId}`);
  }
  return generation;
}

export function currentPlanApprovalId(jobId: string): string {
  const job = getJob(jobId);
  if (!job) throw new Error("Job du plan introuvable");
  return planApprovalIdentity(jobId, job.intent).id;
}

export function currentDeployApprovalId(
  jobId: string,
  receipt: FrozenPatchReceipt,
): string {
  return deployApprovalId(
    jobId,
    receipt,
    approvalGeneration(jobId, "AWAITING_DEPLOY_APPROVAL"),
  );
}

function planApprovalIdentity(jobId: string, intent: unknown): ApprovalIdentity {
  const generation = approvalGeneration(jobId, "AWAITING_APPROVAL");
  const summary = typeof intent === "string" ? intent : JSON.stringify(intent);
  if (!summary?.trim()) throw new Error("Plan vide ou illisible");
  assertHumanReviewText("intent", summary);
  // Les anciens reçus courts contenaient déjà le texte intégral. Pour un plan long,
  // émettre un nouvel ID : un ancien bouton de résumé ne peut approuver ce reçu.
  const key = summary.length > 500 ? `${jobId}\0full-plan:${createHash("sha256").update(canonicalizePayload(intent), "utf8").digest("hex")}` : jobId;
  const payload: Record<string, unknown> = {
    job_id: jobId,
    intent_summary: summary,
  };
  if (generation > 1) payload.approval_generation = generation;
  return {
    id: planApprovalId(key, generation),
    kind: "boby.job.gate",
    ref_id: jobId,
    subject: `${JOB_ID_PREFIX}${jobId}`,
    payload,
  };
}

function deployApprovalIdentity(
  jobId: string,
  intent: unknown,
  receipt: FrozenPatchReceipt,
  agentSummary: string,
): ApprovalIdentity {
  const generation = approvalGeneration(jobId, "AWAITING_DEPLOY_APPROVAL");
  const payload: Record<string, unknown> = {
    job_id: jobId,
    intent_summary: summarizeIntent(intent),
    diff_bytes: receipt.diffBytes,
    diff_complete: true,
    diff_sha256: receipt.diffSha256,
    commit_sha: receipt.commitSha,
    base_sha: receipt.baseSha,
    tree_sha: receipt.treeSha,
    receipt_version: 2,
    branch: `feat/job-${jobId}`,
    agent_summary_bytes: Buffer.byteLength(agentSummary, "utf8"),
  };
  if (generation > 1) payload.approval_generation = generation;
  return {
    id: deployApprovalId(jobId, receipt, generation),
    kind: "boby.deploy.gate",
    ref_id: jobId,
    subject: `${DEPLOY_ID_PREFIX}${jobId}`,
    payload,
  };
}

function assertApprovalIdentity(
  approval: Approval,
  expected: ApprovalIdentity,
  label: string,
): void {
  if (!matchesRecordedReceipt(approval)) {
    throw new Error(`Empreinte de l'approval ${label} différente du reçu enregistré lors de la décision`);
  }
  const validStatuses: readonly ApprovalStatus[] = [
    "pending",
    "approved",
    "rejected",
    "deferred",
    "expired",
  ];
  const terminalStatus = approval.status !== "pending";
  if (
    !validStatuses.includes(approval.status) ||
    approval.id !== expected.id ||
    approval.kind !== expected.kind ||
    approval.ref_id !== expected.ref_id ||
    approval.subject !== expected.subject ||
    canonicalizePayload(approval.payload) !== canonicalizePayload(expected.payload) ||
    (terminalStatus &&
      (approval.decided_at === null || approval.decided_by === null)) ||
    (!terminalStatus &&
      (approval.decided_at !== null || approval.decided_by !== null))
  ) {
    throw new Error(`Identité de l'approval ${label} incohérente`);
  }
}

export function assertPlanApprovalIdentity(
  approval: Approval,
  jobId: string,
  intent: unknown,
): void {
  assertApprovalIdentity(approval, planApprovalIdentity(jobId, intent), "plan");
}

export function assertDeployApprovalIdentity(
  approval: Approval,
  jobId: string,
  intent: unknown,
  receipt: FrozenPatchReceipt,
  agentSummary: string,
): void {
  assertApprovalIdentity(
    approval,
    deployApprovalIdentity(jobId, intent, receipt, agentSummary),
    "deploy",
  );
}

function expectedStatusForDecision(decision: ApprovalDecision): ApprovalStatus {
  return decision === "approve"
    ? "approved"
    : decision === "reject"
    ? "rejected"
    : "deferred";
}

function assertDecisionPersisted(
  approval: Approval,
  decision: ApprovalDecision,
): void {
  const expected = expectedStatusForDecision(decision);
  if (approval.status !== expected || approval.decided_at === null) {
    throw new Error(
      `Décision ${decision} non persistée pour l'approval ${approval.id}`,
    );
  }
}

/**
 * Hook pipeline → Telegram. À passer à createPipeline({ onAwaitingApproval }).
 *
 * Envoie une requête d'approval Bibi via Telegram avec la totalité de
 * l’intention du reçu. Le jobId est encodé dans le subject pour pouvoir
 * récupérer le job au moment de la décision.
 */
export async function sendApprovalToTelegram(
  jobId: string,
  intent: unknown,
): Promise<void> {
  const identity = planApprovalIdentity(jobId, intent);
  // L'ID déterministe permet au pipeline de recréer/livrer la même demande et
  // de rejouer une décision durable après un crash du callback Telegram.
  const approval = await requestDurableApproval(identity);
  if (approval.tg_chat_id === null) {
    // Si Telegram n'a pas pu envoyer (token absent, chat down...), on
    // logge mais on ne casse pas le pipeline. L'approval reste en DB
    // et Bibi peut la voir via /approvals.
    console.warn(
      `[telegram-bridge] requestApproval failed pour job ${jobId} — approval reste en pending`,
    );
  }
}

/**
 * Hook pipeline → Telegram pour le 2e approval (deploy gate). Envoyé
 * quand le job entre en PATCH_READY → AWAITING_DEPLOY_APPROVAL.
 *
 * Le subject utilise un préfixe distinct (`boby-deploy:`) pour qu'on
 * sache au moment de la décision qu'il s'agit du 2e approval (et
 * qu'il faut ouvrir une PR + DONE, pas avancer vers WORKTREE_READY).
 */
export async function sendPatchApprovalToTelegram(
  jobId: string,
  intent: unknown,
  diff: string,
  agentSummary = "",
  frozenPatch?: FrozenPatch,
): Promise<FrozenPatch> {
  if (!frozenPatch || frozenPatch.receiptVersion !== 2 || frozenPatch.diff !== diff ||
      frozenPatch.diffBytes !== Buffer.byteLength(diff, "utf8") ||
      !/^[0-9a-f]{40,64}$/.test(frozenPatch.baseSha) ||
      !/^[0-9a-f]{40,64}$/.test(frozenPatch.commitSha) ||
      !/^[0-9a-f]{40,64}$/.test(frozenPatch.treeSha) ||
      !/^[0-9a-f]{64}$/.test(frozenPatch.diffSha256)) {
    throw new Error("Patch figé invalide : aucune approbation ne sera créée");
  }
  const summary = summarizeIntent(intent);
  if (Buffer.byteLength(diff, "utf8") > TELEGRAM_FULL_DIFF_LIMIT_BYTES) {
    throw new Error(
      "Diff trop volumineux pour une revue Telegram intégrale : approval désactivée",
    );
  }
  assertHumanReviewText("intent", summary);
  assertHumanReviewText("diff", diff);
  const diffPreview = previewDiff(diff);
  const agentTail = previewAgentSummary(agentSummary);
  assertHumanReviewText("résumé agent", agentTail);
  const detailsParts = [
    `Patch prêt pour ${shortJobId(jobId)}`,
    "",
    `Intent: ${summary}`,
  ];
  if (agentTail) {
    detailsParts.push("", "Résumé claude:", agentTail);
  }
  detailsParts.push("", "Diff:", diffPreview);
  const approval = await requestDurableApproval({
    ...deployApprovalIdentity(jobId, intent, frozenPatch, agentSummary),
    details: detailsParts.join("\n"),
  });
  if (approval.tg_chat_id === null) {
    console.warn(
      `[telegram-bridge] requestApproval (deploy gate) failed pour job ${jobId}`,
    );
  }
  return frozenPatch;
}

/**
 * Hook callback Telegram → pipeline. À appeler après `decideApproval`
 * dans handlers.ts.
 *
 * Si l'approval correspond à un job pipeline (subject préfixé), avance
 * le job dans le state machine :
 *  - approve → ROUTED
 *  - reject  → CANCELLED
 *  - defer   → FROZEN
 *
 * NE REND PLUS DE BOOLÉEN IGNORABLE. L'ancienne signature rendait `true` aussi
 * bien pour « transition écrite » que pour « transition refusée et avalée », et
 * `false` pour « ce n'était pas un job » — trois issues très différentes que le
 * seul appelant traitait toutes comme un succès. Ici : ou bien l'application a
 * eu lieu (ou est PROUVÉE déjà faite au même reçu) et le résultat le dit, ou
 * bien la fonction LÈVE.
 */
export function onApprovalDecided(
  approvalId: string,
  decision: ApprovalDecision,
): ApprovalApplicationResult {
  const approval = getApproval(approvalId);
  if (!approval) throw new Error(`Approval ${approvalId} introuvable`);

  // Détection : 1er approval (plan) vs 2e approval (deploy gate)
  const deployJobId = extractDeployJobIdFromSubject(approval.subject);
  const planJobId = extractJobIdFromSubject(approval.subject);
  const isDeployApproval = approval.kind === "boby.deploy.gate" || deployJobId !== null;
  const isPlanApproval = approval.kind === "boby.job.gate" || planJobId !== null;
  if (!isDeployApproval && !isPlanApproval) {
    throw new Error(`Approval ${approvalId} n'est pas liée à un job pipeline`);
  }
  assertDecisionPersisted(approval, decision);
  if (isDeployApproval) {
    if (!deployJobId) throw new Error("Subject deploy invalide");
    return handleDeployDecision(deployJobId, decision, approval);
  }

  const jobId = planJobId;
  if (!jobId) throw new Error("Subject plan invalide");
  const job = getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} introuvable pour l'approval ${approvalId}`);
  assertPlanApprovalIdentity(approval, jobId, job.intent);
  const target = decisionTarget(false, decision);
  return applyDecisionEvent(
    { jobId, target, approvalId, decision, isDeployApproval: false },
    { via: "telegram-approval", approval_id: approvalId, decision },
  );
}

/**
 * Écrit la transition. Une transition ILLÉGALE n'est un succès que si le job
 * porte DÉJÀ cette décision, posée par CETTE approval — sinon elle est
 * propagée.
 *
 * L'ancienne version rendait `true` sur toute `IllegalTransitionError`, au motif
 * que « la décision Telegram doit être idempotente ». Mais l'idempotence, c'est
 * « déjà fait », pas « refusé » : un job annulé par une autre voie, un job en
 * quarantaine, un graphe qui a évolué — tous produisaient la même erreur, et
 * tous étaient annoncés à l'utilisateur comme « enregistré ».
 */
function applyDecisionEvent(
  input: {
    jobId: string;
    target: JobState;
    approvalId: string;
    decision: ApprovalDecision;
    isDeployApproval: boolean;
  },
  payload: Record<string, unknown>,
): ApprovalApplicationResult {
  const { jobId, target, approvalId, decision, isDeployApproval } = input;
  try {
    appendRunEvent(jobId, target, payload);
    return { jobId, target, transitioned: true, alreadyApplied: false };
  } catch (err) {
    if (!(err instanceof IllegalTransitionError)) throw err;
    if (decisionAlreadyApplied(jobId, target, approvalId, isDeployApproval, decision)) {
      return { jobId, target, transitioned: false, alreadyApplied: true };
    }
    throw err;
  }
}

/** Marqueur `via` écrit par chaque chemin de décision, pour les payloads anciens. */
const DECISION_VIA: Readonly<Record<string, string>> = {
  "plan:approve": "telegram-approval",
  "plan:reject": "telegram-approval",
  "plan:defer": "telegram-approval",
  "deploy:reject": "telegram-deploy-reject",
  "deploy:defer": "telegram-deploy-defer",
  "deploy:approve": "deploy-awaiting-explicit-remote-authorization",
};

/** Cible d'une décision dans le graphe d'états. Aucune écriture. */
export function decisionTarget(isDeployApproval: boolean, decision: ApprovalDecision): JobState {
  if (isDeployApproval) return decision === "reject" ? "CANCELLED" : "FROZEN";
  return decision === "approve" ? "ROUTED" : decision === "reject" ? "CANCELLED" : "FROZEN";
}

/**
 * Distingue « la transition est illégale parce qu'elle est interdite » de
 * « elle est illégale parce qu'elle a DÉJÀ eu lieu » — deux verdicts que la
 * pré-validation seule confond.
 */
export function isDecisionAlreadyApplied(
  approval: Approval,
  decision: ApprovalDecision,
): boolean {
  const deployJobId = extractDeployJobIdFromSubject(approval.subject);
  const planJobId = extractJobIdFromSubject(approval.subject);
  const isDeployApproval = approval.kind === "boby.deploy.gate" || deployJobId !== null;
  const jobId = isDeployApproval ? deployJobId : planJobId;
  if (!jobId) return false;
  return decisionAlreadyApplied(
    jobId,
    decisionTarget(isDeployApproval, decision),
    approval.id,
    isDeployApproval,
    decision,
  );
}

/**
 * L'HISTORIQUE porte-t-il déjà l'effet de cette approval précise ?
 *
 * La question est bien celle de l'historique, pas de l'état courant. La version
 * précédente exigeait `job.currentState === target` : un job approuvé puis
 * passé de `ROUTED` à `WORKTREE_READY` n'était donc plus reconnu comme
 * appliqué, et une reprise au boot aurait tenté de réécrire une transition déjà
 * faite — puis, la trouvant illégale, l'aurait signalée comme un échec. Un job
 * qui a AVANCÉ est la preuve la plus forte que la décision a été appliquée.
 *
 * `approve` et `defer` d'une gate deploy visent tous deux `FROZEN` : l'identité
 * de la décision est donc vérifiée en plus de la cible, sur `payload.decision`
 * (écrit désormais partout) ou sur le marqueur `via` des payloads antérieurs.
 */
function decisionAlreadyApplied(
  jobId: string,
  target: JobState,
  approvalId: string,
  isDeployApproval: boolean,
  decision: ApprovalDecision,
): boolean {
  if (!getJob(jobId)) return false;
  const expectedVia = DECISION_VIA[`${isDeployApproval ? "deploy" : "plan"}:${decision}`] ?? "";
  return listJobEvents(jobId).some(function isSameDecision(event) {
    if (event.toState !== target) return false;
    const payload = asPayload(event.payload);
    if (payload.approval_id !== approvalId) return false;
    if (payload.decision === decision) return true;
    return expectedVia !== "" && payload.via === expectedVia;
  });
}

/** Issue d'une application de décision. Toute autre issue LÈVE. */
export interface ApprovalApplicationResult {
  jobId: string;
  target: JobState;
  /** True si CET appel a écrit la transition. */
  transitioned: boolean;
  /** True si le job la portait déjà, posée par la MÊME approval. */
  alreadyApplied: boolean;
}

export interface ApprovalActionVerdict {
  /** True si la décision peut être appliquée maintenant. */
  ok: boolean;
  /** Motif du refus, destiné à l'utilisateur. Vide si `ok`. */
  reason: string;
  /** Code stable pour l'audit. */
  code: string;
  jobId: string;
  /** État cible de la transition, vide si refusé. */
  target: string;
}

function refuse(code: string, reason: string, jobId: string): ApprovalActionVerdict {
  return { ok: false, reason, code, jobId, target: "" };
}

/**
 * PRÉ-VALIDATION d'un clic, AVANT toute écriture. Ne lève jamais.
 *
 * Pourquoi (validation contradictoire du 2026-08-20, NO-GO C) : le handler
 * écrivait la décision en base AVANT de tenter la transition, avalait l'échec
 * de celle-ci, retirait quand même les boutons et annonçait « enregistré ».
 * Sur une approval legacy (job gelé, pas de reçu v2), le résultat était le pire
 * possible : approval brûlée définitivement (`decideApproval` filtre sur
 * `status='pending'`), job inchangé, aucun bouton, et un message mensonger.
 *
 * On refuse donc en amont tout ce qui ne pourra pas s'appliquer, sans rien
 * consommer. Ce qui passe ici a été vérifié jusqu'à la légalité de la
 * transition dans le graphe.
 */
export function describeApprovalAction(
  approval: Approval,
  decision: ApprovalDecision,
): ApprovalActionVerdict {
  const deployJobId = extractDeployJobIdFromSubject(approval.subject);
  const planJobId = extractJobIdFromSubject(approval.subject);
  const isDeployApproval = approval.kind === "boby.deploy.gate" || deployJobId !== null;
  const isPlanApproval = approval.kind === "boby.job.gate" || planJobId !== null;
  if (!isDeployApproval && !isPlanApproval) {
    return refuse("not_a_job_approval", "cette approval n'est pas liée à un job", "");
  }
  const jobId = isDeployApproval ? deployJobId : planJobId;
  if (!jobId) return refuse("subject_invalid", "sujet d'approval illisible", "");
  const job = getJob(jobId);
  if (!job) return refuse("job_missing", "job introuvable", jobId);

  const lastEvent = listJobEvents(jobId).at(-1);
  const lastPayload = asPayload(lastEvent?.payload);
  if (job.currentState === "FROZEN" && lastPayload.quarantine === true) {
    const reason = typeof lastPayload.reason === "string" ? lastPayload.reason : "inconnu";
    return refuse(
      "job_quarantined",
      `job en quarantaine (${reason}) — reprends-le avec /resume avant de décider`,
      jobId,
    );
  }

  const target: JobState = isDeployApproval
    ? (decision === "approve" ? "FROZEN" : decision === "reject" ? "CANCELLED" : "FROZEN")
    : (decision === "approve" ? "ROUTED" : decision === "reject" ? "CANCELLED" : "FROZEN");

  if (isDeployApproval) {
    const receiptEvent = [...listJobEvents(jobId)].reverse()
      .find(function isDeployApprovalEvent(event) {
        return event.toState === "AWAITING_DEPLOY_APPROVAL";
      });
    const receipt = frozenPatchReceiptFromPayload(receiptEvent?.payload);
    if (!receipt) {
      return refuse("receipt_v2_absent", "reçu deploy v2 absent : décision impossible", jobId);
    }
    const receiptPayload = asPayload(receiptEvent?.payload);
    const agentSummary = typeof receiptPayload.agent_summary === "string"
      ? receiptPayload.agent_summary
      : "";
    try {
      assertDeployApprovalIdentity(approval, jobId, job.intent, receipt, agentSummary);
    } catch (error) {
      return refuse(
        "identity_mismatch",
        `identité d'approval périmée : ${error instanceof Error ? error.message : String(error)}`,
        jobId,
      );
    }
  } else {
    try {
      assertPlanApprovalIdentity(approval, jobId, job.intent);
    } catch (error) {
      return refuse(
        "identity_mismatch",
        `identité d'approval périmée : ${error instanceof Error ? error.message : String(error)}`,
        jobId,
      );
    }
  }

  if (!canTransition(job.currentState, target)) {
    return refuse(
      "illegal_transition",
      `transition impossible depuis ${job.currentState}`,
      jobId,
    );
  }
  return { ok: true, reason: "", code: "actionable", jobId, target };
}

/**
 * 2e approval (deploy gate) :
 *   - approve → reçu local gelé, sans push ni transition distante
 *   - reject  → CANCELLED
 *   - defer   → FROZEN (pause durable, sans reprise automatique implicite)
 */
function handleDeployDecision(
  jobId: string,
  decision: ApprovalDecision,
  approval: Approval,
): ApprovalApplicationResult {
  const job = getJob(jobId);
  if (!job) throw new Error(`Job deploy ${jobId} introuvable pour l'approval ${approval.id}`);
  const receiptEvent = [...listJobEvents(jobId)].reverse()
    .find((event) => event.toState === "AWAITING_DEPLOY_APPROVAL");
  const receipt = frozenPatchReceiptFromPayload(receiptEvent?.payload);
  if (!receipt) throw new Error("Reçu deploy v2 absent");
  const receiptPayload = asPayload(receiptEvent?.payload);
  const agentSummary = typeof receiptPayload.agent_summary === "string"
    ? receiptPayload.agent_summary
    : "";
  assertDeployApprovalIdentity(
    approval,
    jobId,
    job.intent,
    receipt,
    agentSummary,
  );

  if (decision === "reject" || decision === "defer") {
    return applyDecisionEvent(
      {
        jobId,
        target: decisionTarget(true, decision),
        approvalId: approval.id,
        decision,
        isDeployApproval: true,
      },
      {
        via: decision === "reject" ? "telegram-deploy-reject" : "telegram-deploy-defer",
        approval_id: approval.id,
        decision,
      },
    );
  }

  // Le gel a-t-il DÉJÀ été posé par cette approval ? La question porte sur
  // l'historique, pas sur l'état courant : un job approuvé puis repris a pu
  // quitter `FROZEN` depuis, sans que la décision cesse d'avoir été appliquée.
  if (decisionAlreadyApplied(jobId, "FROZEN", approval.id, true, "approve")) {
    return { jobId, target: "FROZEN", transitioned: false, alreadyApplied: true };
  }
  finalizeApprovedDeployReceipt(jobId, approval.id);
  return { jobId, target: "FROZEN", transitioned: true, alreadyApplied: false };
}

/**
 * Finalise uniquement l'état local après une approval durable. Cette fonction
 * est rejouable au boot et ne produit aucun effet réseau.
 */
export function finalizeApprovedDeployReceipt(jobId: string, approvalId?: string): void {
  const job = getJob(jobId);
  if (!job) throw new Error("Job deploy introuvable");
  if (job.currentState !== "AWAITING_DEPLOY_APPROVAL" && job.currentState !== "FROZEN") {
    throw new Error(`État ${job.currentState} incompatible avec le gel deploy`);
  }
  const events = listJobEvents(jobId);
  const receiptEvent = [...events].reverse()
    .find((event) => event.toState === "AWAITING_DEPLOY_APPROVAL");
  const receipt = frozenPatchReceiptFromPayload(receiptEvent?.payload);
  if (!receipt) throw new Error("Reçu deploy v2 absent");
  const expectedApprovalId = currentDeployApprovalId(jobId, receipt);
  if (approvalId !== undefined && approvalId !== expectedApprovalId) {
    throw new Error("Approval deploy différente du reçu durable");
  }
  const approval = getApproval(expectedApprovalId);
  if (!approval || approval.status !== "approved" || approval.decided_at === null) {
    throw new Error("Le reçu doit être approuvé intégralement avant son gel");
  }
  const receiptPayload = asPayload(receiptEvent?.payload);
  const agentSummary = typeof receiptPayload.agent_summary === "string"
    ? receiptPayload.agent_summary
    : "";
  assertDeployApprovalIdentity(
    approval,
    jobId,
    job.intent,
    receipt,
    agentSummary,
  );
  if (job.currentState === "FROZEN") {
    const frozenPayload = asPayload(events.at(-1)?.payload);
    if (
      events.at(-1)?.toState !== "FROZEN" ||
      frozenPayload.approval_id !== expectedApprovalId ||
      frozenPayload.remote_side_effect !== false
    ) {
      throw new Error("Gel deploy existant non lié au reçu approuvé");
    }
    return;
  }
  appendRunEvent(jobId, "FROZEN", {
    receipt_version: 2,
    // `decision` est écrite explicitement : `approve` et `defer` visent tous
    // deux `FROZEN`, et sans elle l'historique ne permet pas de distinguer
    // laquelle des deux a produit ce gel.
    decision: "approve",
    base_sha: receipt.baseSha,
    commit_sha: receipt.commitSha,
    tree_sha: receipt.treeSha,
    diff_sha256: receipt.diffSha256,
    diff_bytes: receipt.diffBytes,
    via: "deploy-awaiting-explicit-remote-authorization",
    approval_id: expectedApprovalId,
    remote_side_effect: false,
  });
  void notifyInfo(
    `🔒 Job ${shortJobId(jobId)} approuvé et gelé sans push. ` +
    "La destination GitHub doit être autorisée explicitement après les gates.",
  );
}

// --- Helpers --------------------------------------------------------------

function extractJobIdFromSubject(subject: string): string | null {
  if (!subject.startsWith(JOB_ID_PREFIX)) return null;
  return subject.slice(JOB_ID_PREFIX.length);
}

function extractDeployJobIdFromSubject(subject: string): string | null {
  if (!subject.startsWith(DEPLOY_ID_PREFIX)) return null;
  return subject.slice(DEPLOY_ID_PREFIX.length);
}

function asPayload(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

// Une séquence d'emoji (sélecteur U+FE0F, joint U+200D, touche encadrée) se lit telle quelle : seuls ses
// invisibles collés à un pictogramme sont tolérés, ceux placés ailleurs restent refusés.
const EMOJI_SEQUENCE = /\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*|[0-9#*]\uFE0F\u20E3/gu;

function assertHumanReviewText(label: string, value: string): void {
  if (UNSAFE_REVIEW_TEXT.test(value.replace(EMOJI_SEQUENCE, "x"))) {
    throw new Error(
      `Texte ${label} contenant des contrôles Unicode/terminal ambigus refusé`,
    );
  }
}

function previewDiff(diff: string, maxBytes = 2 * 1024): string {
  if (diff.length === 0) return "(diff vide)";
  if (Buffer.byteLength(diff, "utf8") <= maxBytes) return diff;
  throw new Error("Diff incomplet interdit dans une approval");
}

/**
 * Garde le dernier paragraphe du résumé claude (le "résumé final" qu'on
 * lui demande d'écrire dans agent-builder.wrapPromptForWorktree). Cap à
 * ~500 bytes pour que le 2e approval reste lisible sur mobile.
 */
function previewAgentSummary(s: string, maxBytes = 500): string {
  if (!s) return "";
  const trimmed = s.trim();
  if (!trimmed) return "";
  if (trimmed.length <= maxBytes) return trimmed;
  return "…" + trimmed.slice(-maxBytes);
}

function shortJobId(jobId: string): string {
  // UUIDs sont longs ; pour le subject Telegram on garde 8 chars.
  return jobId.length > 8 ? jobId.slice(0, 8) : jobId;
}

function summarizeIntent(intent: unknown): string {
  if (typeof intent === "string") {
    return intent.length > 500 ? `${intent.slice(0, 497)}...` : intent;
  }
  try {
    const j = JSON.stringify(intent);
    return j.length > 500 ? `${j.slice(0, 497)}...` : j;
  } catch {
    return "(intent non-sérialisable)";
  }
}
