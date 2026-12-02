// PR-AGENCY v0.93.0 — Bandeau d'approbation d'un workflow proposé par IA.
//
// Apparaît au-dessus d'un message assistant si message.meta.workflow_id est
// présent. Affiche : résumé, N étapes, hash 8 chars (traçabilité), expiration,
// boutons Approuver/Refuser, détails expandables. Une fois approuvé, poll
// toutes 2 s pour afficher l'avancement step par step, et le résultat final.

import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../lib/api_error.ts";
import { bannerCheckpoint, findPendingTool, type PendingTool } from "../lib/a_valider.ts";

interface WorkflowMeta {
  workflow_id?: string;
  workflow_summary?: string;
  workflow_n_steps?: number;
  workflow_payload_sha256?: string;
  workflow_expires_at?: string;
}

interface StepRow {
  step_index: number;
  tool_id: string;
  args: Record<string, unknown>;
  depends_on: number[];
  status: string;
  result: unknown;
  error: string | null;
}

interface WorkflowRow {
  id: string;
  title: string;
  goal: string;
  status: string;
  current_step: number;
  confirm_id: string | null;
  payload_sha256: string | null;
  expires_at: string | null;
  error: string | null;
  finished_at: string | null;
}

interface FetchOk {
  ok: true;
  workflow: WorkflowRow;
  steps: StepRow[];
}

interface FetchErr {
  ok: false;
  error?: string;
}

function fmtExpiresIn(iso?: string | null): string {
  if (!iso) return "—";
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "expiré";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "<1 min";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return `${h}h${(min % 60).toString().padStart(2, "0")}`;
}

function shortHash(h?: string | null): string {
  return (h ?? "").slice(0, 8);
}

const POLL_INTERVAL_MS = 2_000;

const TERMINAL = new Set(["done", "failed", "cancelled", "expired"]);

/** États d'une étape, dits en français. */
const STEP_STATUS: Record<string, string> = { pending: "en attente", running: "en cours", done: "fait", failed: "échec", skipped: "ignorée" };

export function WorkflowApprovalBanner(props: {
  meta: Record<string, unknown>;
  onUpdated?: () => void | Promise<void>;
}): React.ReactElement | null {
  const { meta, onUpdated } = props;
  const wfMeta = meta as WorkflowMeta;
  const workflowId = typeof wfMeta.workflow_id === "string" ? wfMeta.workflow_id : "";
  const [wf, setWf] = useState<WorkflowRow | null>(null);
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(null);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  // Confirmation signée de l'étape en pause : ses arguments sont ceux de l'accord.
  const [signed, setSigned] = useState<PendingTool | null>(null);

  const fetchWf = useCallback(async () => {
    if (!workflowId) return;
    try {
      const r = await fetch(`/api/workflows/${workflowId}`);
      const j = (await r.json()) as FetchOk | FetchErr;
      if (j.ok) {
        setWf(j.workflow);
        setSteps(j.steps);
        setErrMsg(null);
        if (j.workflow.status === "paused" && j.workflow.confirm_id) {
          const p = await fetch("/api/tools/pending").then((x) => x.json()).catch(() => null);
          setSigned(findPendingTool(p, j.workflow.confirm_id));
        } else setSigned(null);
      } else {
        setSigned(null);
        setErrMsg(j.error ?? "action introuvable");
      }
    } catch (err) {
      setSigned(null);
      setErrMsg(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [workflowId]);

  useEffect(() => {
    fetchWf();
  }, [fetchWf]);

  // Polling pendant statuts non terminaux (running, paused notamment).
  useEffect(() => {
    if (!wf) return;
    if (wf.status === "pending_approval" || TERMINAL.has(wf.status)) return;
    const t = setInterval(fetchWf, POLL_INTERVAL_MS);
    return () => clearInterval(t);
  }, [wf, fetchWf]);

  const decide = useCallback(
    async (decision: "approved" | "denied") => {
      if (!wf || wf.id !== workflowId) return;
      let body: Record<string, unknown> | null;
      if (wf.status === "paused" && wf.confirm_id) {
        const step = steps.find((x) => x.step_index === wf.current_step);
        body = bannerCheckpoint(step?.tool_id ?? "", wf.confirm_id, signed, decision).body;
      } else if (wf.status === "pending_approval" && (wf.payload_sha256 || decision === "denied")) {
        body = { decision, payload_sha256: wf.payload_sha256, confirm_id: "" };
      } else body = null;
      if (!body) return;
      setSubmitting(decision === "approved" ? "approve" : "reject");
      try {
        const r = await fetch(`/api/workflows/${workflowId}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const j = await r.json();
        // Une pause sur une étape à confirmer (needs_human) n'est pas un échec.
        if (!j.ok && !j.needs_human) setErrMsg(j.error ?? "échec de l'approbation");
        await fetchWf();
        await onUpdated?.();
      } catch (err) {
        setErrMsg(errorMessage(err));
      } finally {
        setSubmitting(null);
      }
    },
    [workflowId, wf, steps, signed, fetchWf, onUpdated],
  );

  if (!workflowId) return null;
  if (loading && !wf) {
    return (
      <div className="wf-banner wf-banner--loading">
        <span>chargement…</span>
      </div>
    );
  }
  if (!wf) {
    return (
      <div className="wf-banner wf-banner--error">
        <span>action introuvable{errMsg ? ` (${errMsg})` : ""}</span>
      </div>
    );
  }

  const status = wf.status;
  const hasHighRiskStep = steps.some(
    (s) =>
      (s.args && typeof s.args === "object" && (s.args as { _requires_confirm?: boolean })._requires_confirm) ||
      // Heuristique côté UI seulement, non-autoritative
      /shell\.run|sql\.execute|fs\.write|gh\.push|git\.push/.test(s.tool_id),
  );

  let header = "";
  let tone: "pending" | "running" | "done" | "failed" = "pending";
  const awaitingCheckpoint = status === "paused" && Boolean(wf.confirm_id);
  const awaitingHuman = status === "pending_approval" || awaitingCheckpoint;
  const checkpointStep = awaitingCheckpoint
    ? steps.find((step) => step.step_index === wf.current_step) ?? null
    : null;
  const checkpointReview = checkpointStep && wf.confirm_id
    ? bannerCheckpoint(checkpointStep.tool_id, wf.confirm_id, signed, "approved")
    : null;
  const canApprove = awaitingCheckpoint ? Boolean(checkpointReview?.body) : Boolean(wf.payload_sha256);
  if (status === "pending_approval") {
    header = "Action proposée : votre accord est demandé";
    tone = "pending";
  } else if (awaitingCheckpoint) {
    header = "Validation humaine requise";
    tone = "pending";
  } else if (status === "running" || status === "paused" || status === "planned") {
    header = "Action en cours";
    tone = "running";
  } else if (status === "done") {
    header = "Action exécutée";
    tone = "done";
  } else if (status === "failed") {
    header = "Action échouée";
    tone = "failed";
  } else if (status === "cancelled") {
    header = "Action refusée";
    tone = "failed";
  } else if (status === "expired") {
    header = "Proposition expirée";
    tone = "failed";
  } else {
    header = `Action (${status})`;
  }

  const nSteps = steps.length || wfMeta.workflow_n_steps || 0;
  const doneN = steps.filter((s) => s.status === "done").length;
  const failedN = steps.filter((s) => s.status === "failed").length;

  return (
    <div className={`wf-banner wf-banner--${tone}`}>
      <div className="wf-banner__head">
        <span className="wf-banner__title">{header}</span>
        {hasHighRiskStep && awaitingHuman && (
          <span className="wf-banner__warn">Contient une action sensible</span>
        )}
      </div>
      <div className="wf-banner__meta">
        <span className="wf-banner__summary">{wf.title}</span>
        <span className="wf-banner__stats">
          {nSteps} étape{nSteps > 1 ? "s" : ""}
          {tone === "running" || tone === "done" ? ` · ${doneN}/${nSteps} ok` : ""}
          {failedN > 0 ? ` · ${failedN} échoué${failedN > 1 ? "s" : ""}` : ""}
        </span>
        <span className="wf-banner__hash" title="SHA-256 du payload">
          #{shortHash(wf.payload_sha256)}
        </span>
        {status === "pending_approval" && (
          <span className="wf-banner__ttl">expire dans {fmtExpiresIn(wf.expires_at)}</span>
        )}
      </div>

      {errMsg && <div className="wf-banner__err">{errMsg}</div>}
      {wf.error && tone === "failed" && <div className="wf-banner__err">{wf.error === "rejected by user" ? "Vous avez refusé cette action." : wf.error}</div>}
      {checkpointStep && (
        <div className="wf-banner__checkpoint">
          <strong>Action à juger :</strong>{" "}
          étape {steps.indexOf(checkpointStep) + 1} · <span className="mono">{checkpointStep.tool_id}</span>
        </div>
      )}

      {awaitingCheckpoint && !canApprove && (
        <p role="status">Les détails signés de cette étape sont indisponibles. L’approbation attend leur lecture.</p>
      )}
      <div className="wf-banner__actions">
        {!awaitingHuman && (
          <button
            className="wf-banner__btn-details"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "Masquer détails ▴" : "Détails ▾"}
          </button>
        )}
        {awaitingHuman && (
          <>
            <button
              className="wf-banner__btn-approve"
              disabled={submitting !== null || !canApprove}
              onClick={() => decide("approved")}
            >
              {submitting === "approve" ? "…" : "Approuver"}
            </button>
            <button
              className="wf-banner__btn-reject"
              disabled={submitting !== null}
              onClick={() => decide("denied")}
            >
              {submitting === "reject" ? "…" : "Refuser"}
            </button>
          </>
        )}
      </div>

      {/* L'accord porte sur l'outil et ses arguments : visibles avant le bouton, pas derrière « Détails ». */}
      {(expanded || awaitingHuman) && (
        <div className="wf-banner__details">
          <div className="wf-banner__goal">
            <strong>but :</strong> {wf.goal}
          </div>
          {steps.map((s) => (
            <div key={s.step_index} className={`wf-step wf-step--${s.status}`}>
              <span className="wf-step__idx">{s.step_index}</span>
              <span className="wf-step__tool">{s.tool_id}</span>
              <span className="wf-step__status">{STEP_STATUS[s.status] ?? s.status}</span>
              {s.depends_on.length > 0 && (
                <span className="wf-step__deps">← {s.depends_on.join(",")}</span>
              )}
              <pre className="wf-step__args">{s === checkpointStep ? (checkpointReview?.args ?? "Arguments signés indisponibles") : JSON.stringify(s.args, null, 0)}</pre>
              {s.error && <div className="wf-step__err">{s.error}</div>}
              {s.status === "done" && s.result !== null && s.result !== undefined && (
                <details className="wf-step__result" open>
                  <summary>Résultat brut</summary>
                  <pre className="wf-step__result-body">{JSON.stringify(s.result, null, 2).slice(0, 2000)}</pre>
                </details>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
