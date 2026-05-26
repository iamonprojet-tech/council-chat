// PR-AGENCY v0.93.0 — Bandeau d'approbation d'un workflow proposé par IA.
//
// Apparaît au-dessus d'un message assistant si message.meta.workflow_id est
// présent. Affiche : résumé, N étapes, hash 8 chars (traçabilité), expiration,
// boutons Approuver/Refuser, détails expandables. Une fois approuvé, poll
// toutes 2 s pour afficher l'avancement step par step, et le résultat final.

import { useCallback, useEffect, useState } from "react";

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
// PR-V101 Bug 2 — polling rapide en pending_approval pendant qq secondes
// pour gérer la race condition entre stream chat (workflow.proposed event)
// et persistance DB du workflow. Sans ça, le 1er fetchWf peut tomber
// avant que le workflow soit en DB → boutons Approuver/Refuser absents
// jusqu'à un refresh manuel.
const INITIAL_PENDING_POLL_INTERVAL_MS = 1_000;
const INITIAL_PENDING_POLL_WINDOW_MS = 15_000;

const TERMINAL = new Set(["done", "failed", "cancelled", "expired"]);

export function WorkflowApprovalBanner({ meta }: { meta: Record<string, unknown> }): React.ReactElement | null {
  const wfMeta = meta as WorkflowMeta;
  const workflowId = typeof wfMeta.workflow_id === "string" ? wfMeta.workflow_id : "";
  const [wf, setWf] = useState<WorkflowRow | null>(null);
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<"approve" | "reject" | null>(null);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const fetchWf = useCallback(async () => {
    if (!workflowId) return;
    try {
      const r = await fetch(`/api/workflows/${workflowId}`);
      const j = (await r.json()) as FetchOk | FetchErr;
      if (j.ok) {
        setWf(j.workflow);
        setSteps(j.steps);
        setErrMsg(null);
      } else {
        setErrMsg(j.error ?? "workflow introuvable");
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [workflowId]);

  // PR-V101.4 — Polling en async loop autonome, plutôt que setInterval
  // dépendant des deps useEffect. La version précédente avait wf en deps
  // → chaque setWf re-trigger l'effect, clearInterval + recreateInterval
  // → fenêtre de race où aucun polling ne tourne le temps que React batch.
  //
  // Ici, une seule fonction tick() async qui s'auto-relance après
  // POLL_INTERVAL_MS, indépendamment du cycle React. Cancel via closure.
  useEffect(() => {
    if (!workflowId) return;
    let cancelled = false;
    let isTerminal = false;
    let tickN = 0;
    const fastPollUntil = Date.now() + INITIAL_PENDING_POLL_WINDOW_MS;
    const id8 = workflowId.slice(0, 8);
    // PR-V101.5 — diagnostics pour debug live chez Bibi (cherche [wf-banner] dans la console)
    console.log(`[wf-banner ${id8}] MOUNT — polling will start`);

    const tick = async () => {
      if (cancelled || isTerminal) return;
      tickN++;
      const tStart = Date.now();
      try {
        const r = await fetch(`/api/workflows/${workflowId}`);
        if (cancelled) return;
        const j = (await r.json()) as FetchOk | FetchErr;
        if (cancelled) return;
        if (j.ok && j.workflow) {
          console.log(
            `[wf-banner ${id8}] tick#${tickN} status=${j.workflow.status} (${Date.now() - tStart}ms)`,
          );
          setWf(j.workflow);
          setSteps(j.steps);
          setErrMsg(null);
          if (TERMINAL.has(j.workflow.status)) {
            isTerminal = true;
            setLoading(false);
            console.log(`[wf-banner ${id8}] STOP — terminal status reached`);
            return;
          }
        } else {
          const err = j.ok === false ? j.error : "no workflow";
          console.warn(`[wf-banner ${id8}] tick#${tickN} fetch fail: ${err}`);
        }
      } catch (err) {
        console.error(`[wf-banner ${id8}] tick#${tickN} network error:`, err);
      } finally {
        setLoading(false);
      }
      if (cancelled || isTerminal) return;
      const nextDelay =
        Date.now() < fastPollUntil
          ? INITIAL_PENDING_POLL_INTERVAL_MS
          : POLL_INTERVAL_MS;
      setTimeout(tick, nextDelay);
    };
    tick();

    return () => {
      cancelled = true;
      console.log(`[wf-banner ${id8}] UNMOUNT after ${tickN} ticks`);
    };
  }, [workflowId]);

  const decide = useCallback(
    async (decision: "approved" | "denied") => {
      if (!workflowId) return;
      setSubmitting(decision === "approved" ? "approve" : "reject");
      try {
        const r = await fetch(`/api/workflows/${workflowId}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            decision,
            payload_sha256: wfMeta.workflow_payload_sha256,
          }),
        });
        const j = await r.json();
        if (!j.ok) setErrMsg(j.error ?? "échec de l'approbation");
        await fetchWf();
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(null);
      }
    },
    [workflowId, wfMeta.workflow_payload_sha256, fetchWf],
  );

  if (!workflowId) return null;
  if (loading && !wf) {
    return (
      <div className="wf-banner wf-banner--loading">
        <span>chargement workflow…</span>
      </div>
    );
  }
  if (!wf) {
    return (
      <div className="wf-banner wf-banner--error">
        <span>workflow introuvable{errMsg ? ` (${errMsg})` : ""}</span>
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
  if (status === "pending_approval") {
    header = "⚡ Workflow proposé — en attente d'approbation";
    tone = "pending";
  } else if (status === "running" || status === "paused" || status === "planned") {
    header = "▶ Workflow en cours";
    tone = "running";
  } else if (status === "done") {
    header = "✅ Workflow exécuté avec succès";
    tone = "done";
  } else if (status === "failed") {
    header = "❌ Workflow échoué";
    tone = "failed";
  } else if (status === "cancelled") {
    header = "🚫 Workflow rejeté";
    tone = "failed";
  } else if (status === "expired") {
    header = "⌛ Workflow expiré (TTL dépassé)";
    tone = "failed";
  } else {
    header = `Workflow (${status})`;
  }

  const nSteps = steps.length || wfMeta.workflow_n_steps || 0;
  const doneN = steps.filter((s) => s.status === "done").length;
  const failedN = steps.filter((s) => s.status === "failed").length;

  return (
    <div className={`wf-banner wf-banner--${tone}`}>
      <div className="wf-banner__head">
        <span className="wf-banner__title">{header}</span>
        {hasHighRiskStep && status === "pending_approval" && (
          <span className="wf-banner__warn">⚠ contient action sensible</span>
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
      {wf.error && tone === "failed" && <div className="wf-banner__err">{wf.error}</div>}

      <div className="wf-banner__actions">
        <button
          className="wf-banner__btn-details"
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? "Masquer détails ▴" : "Détails ▾"}
        </button>
        {status === "pending_approval" && (
          <>
            <button
              className="wf-banner__btn-approve"
              disabled={submitting !== null}
              onClick={() => decide("approved")}
            >
              {submitting === "approve" ? "…" : "✅ Approuver"}
            </button>
            <button
              className="wf-banner__btn-reject"
              disabled={submitting !== null}
              onClick={() => decide("denied")}
            >
              {submitting === "reject" ? "…" : "❌ Refuser"}
            </button>
          </>
        )}
      </div>

      {expanded && (
        <div className="wf-banner__details">
          <div className="wf-banner__goal">
            <strong>but :</strong> {wf.goal}
          </div>
          {steps.map((s) => (
            <div key={s.step_index} className={`wf-step wf-step--${s.status}`}>
              <span className="wf-step__idx">{s.step_index}</span>
              <span className="wf-step__tool">{s.tool_id}</span>
              <span className="wf-step__status">{s.status}</span>
              {s.depends_on.length > 0 && (
                <span className="wf-step__deps">← {s.depends_on.join(",")}</span>
              )}
              <pre className="wf-step__args">{JSON.stringify(s.args, null, 0)}</pre>
              {s.error && <div className="wf-step__err">{s.error}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
