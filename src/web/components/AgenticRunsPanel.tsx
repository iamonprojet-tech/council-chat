// L1.3 (frontier P1.x) — Panneau "Agentic Runs" : trace live des runs de la
// boucle agentique (objectif → appels d'outils observés → résultat) avec, pour
// les runs en pause `needs_confirm`, les boutons Approuver / Refuser qui
// REPRENNENT la boucle (POST /api/agentic/runs/:id/approve).
//
// Même pattern que AutonomyProposalsPanel (#87) : polling REST (pas de couplage
// à l'union WebSocket). Détail d'un run chargé à la demande.

import React, { useCallback, useEffect, useState } from "react";
import {
  Bot,
  CheckCircle2,
  PauseCircle,
  XCircle,
  Clock,
  AlertTriangle,
  StopCircle,
  Shield,
  ShieldAlert,
  Wrench,
  RefreshCw,
  X,
  Inbox,
  Circle,
  type LucideIcon,
} from "lucide-react";
import { SkeletonList } from "./Skeleton.tsx";
import { StopRunButton } from "./StopRunButton.tsx";
import { ToolResults } from "./ToolResults.tsx";
import { approvalReceiptFromResponse, mergeApprovalReceipts, type AgenticApprovalReceipt } from "../lib/agentic_approval_receipt.ts";

interface RunSummary {
  id: string;
  conversation_id: string;
  goal: string;
  model: string;
  status: string;
  pending_tool_id: string | null;
  confirm_id: string | null;
  /** Empreinte de l'action en attente ; l'accord la renvoie avec `confirm_id`. */
  action_sha256?: string | null;
  /** Action liée à cette empreinte, affichée avant tout accord. */
  pending_action?: { tool_id: string; args_json: string; server: string | null } | null;
  iterations: number;
  tool_calls: number;
  test_mode: boolean;
  final_text: string | null;
  error: string | null;
  /** Spec 007 — dernier palier du garde-fou gradué et son motif (statique). */
  guard_level?: string | null;
  guard_reason?: string | null;
  created_at: string;
  finished_at: string | null;
  approval_receipt?: AgenticApprovalReceipt | null;
}

interface RunEvent {
  seq: number;
  iteration: number;
  fn_name: string;
  tool_id: string | null;
  ok: boolean;
  blocked_by_safety: boolean;
  error: string | null;
  result_preview: string | null;
}

interface StatusMeta {
  Icon: LucideIcon;
  label: string;
  color: string;
}

const STATUS_LABEL: Record<string, StatusMeta> = {
  running: { Icon: Clock, label: "en cours", color: "var(--fg-muted)" },
  needs_confirm: { Icon: PauseCircle, label: "attente approbation", color: "var(--fg-muted)" },
  done: { Icon: CheckCircle2, label: "terminé", color: "var(--success)" },
  max_iterations: { Icon: AlertTriangle, label: "plafond itérations", color: "var(--fg-muted)" },
  aborted: { Icon: StopCircle, label: "interrompu", color: "var(--fg-muted)" },
  error: { Icon: XCircle, label: "erreur", color: "var(--danger)" },
  guard_stopped: { Icon: ShieldAlert, label: "arrêté par le garde-fou", color: "var(--danger)" },
};

/** Spec 007 — badge palier + motif ; rien tant que le run est `healthy`. */
function GuardBadge({ level, reason }: { level?: string | null; reason?: string | null }): React.ReactElement | null {
  if (!level || level === "healthy") return null;
  return (
    <div className={`guard-badge guard-badge--${level}`} title="Garde-fou gradué des runs autonomes">
      <ShieldAlert size={12} aria-hidden="true" />
      <span>garde-fou · {level}{reason ? ` — ${reason}` : ""}</span>
    </div>
  );
}

function statusOf(s: string): StatusMeta {
  return STATUS_LABEL[s] ?? { Icon: Circle, label: s, color: "var(--fg-muted)" };
}

/** Runs par page (P2 #35). */
const PAGE_SIZE = 20;

function eventVerdict(e: RunEvent): string {
  if (e.blocked_by_safety) return `bloqué (ASI01)`;
  if (e.ok) return (e.result_preview ?? "").trim();
  return (e.error ?? "").trim();
}

export function AgenticRunsPanel({ onClose }: { onClose: () => void }): React.ReactElement {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [approvalReceipts, setApprovalReceipts] = useState<Record<string, AgenticApprovalReceipt>>({});
  // Plafond réellement appliqué côté serveur : les runs mouraient « plafond
  // itérations » sans qu'on sache à combien (audit UI 2026-08-10, P4 #26).
  const [maxIterations, setMaxIterations] = useState<number | null>(null);
  // P2 #35 — le panneau chargeait 100 runs d'un bloc : au-delà, les plus
  // anciens étaient inatteignables, et rien ne permettait d'isoler les runs
  // en échec. Filtre et pagination sont appliqués EN SQL (cf store.listRuns).
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(page * PAGE_SIZE),
      });
      if (status) params.set("status", status);
      const r = await fetch(`/api/agentic/runs?${params}`);
      const j = (await r.json()) as {
        ok?: boolean;
        runs?: RunSummary[];
        total?: number;
        error?: string;
        default_max_iterations?: number;
      };
      if (!j.ok) {
        setErr(j.error ?? "chargement échoué");
        return;
      }
      const loadedRuns = j.runs ?? [];
      setRuns(loadedRuns);
      setApprovalReceipts((current) => mergeApprovalReceipts(current, loadedRuns));
      setTotal(j.total ?? 0);
      if (typeof j.default_max_iterations === "number") setMaxIterations(j.default_max_iterations);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [page, status]);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/agentic/runs/${id}`);
      const j = (await r.json()) as { ok?: boolean; events?: RunEvent[]; error?: string };
      setEvents(j.ok ? j.events ?? [] : []);
    } catch {
      setEvents([]);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 8_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (expanded) void loadDetail(expanded);
  }, [expanded, runs, loadDetail]);

  const decide = useCallback(
    async (run: RunSummary, decision: "approved" | "denied") => {
      setBusy(run.id);
      let receipt: AgenticApprovalReceipt | null = null;
      let decisionError: string | null = null;
      try {
        const r = await fetch(`/api/agentic/runs/${run.id}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          // Accord lié à l'action chargée : le serveur refuse (409) si elle a changé ou expiré.
          body: JSON.stringify({ decision, confirm_id: run.confirm_id, action_sha256: run.action_sha256 }),
        });
        const j = (await r.json()) as {
          ok?: boolean;
          run_id?: string;
          decision?: "approved" | "denied";
          status?: string;
          final_text?: string | null;
          error?: string;
          tool_events?: RunEvent[];
          approval_receipt?: AgenticApprovalReceipt;
        };
        if (!r.ok) {
          decisionError = j.error ?? `Décision refusée (HTTP ${r.status})`;
          return;
        }
        receipt = approvalReceiptFromResponse(j);
        if (!receipt) {
          decisionError = "Réponse d'approbation incomplète : aucun reçu vérifiable.";
          return;
        }
        setApprovalReceipts((current) => ({ ...current, [receipt!.run_id]: receipt! }));
        setExpanded(receipt.run_id);
        decisionError = j.error ?? null;
      } catch (e) {
        decisionError = e instanceof Error ? e.message : String(e);
      } finally {
        setBusy(null);
        await load();
        if (decisionError) setErr(decisionError);
        if (receipt) await loadDetail(receipt.run_id);
      }
    },
    [load, loadDetail],
  );

  // Relance : on repart du MÊME objectif, dans une nouvelle conversation
  // agentique côté serveur. Le run d'origine reste intact pour comparaison.
  const relaunch = useCallback(
    async (run: RunSummary) => {
      setBusy(run.id);
      let relaunchError: string | null = null;
      try {
        const r = await fetch("/api/agentic/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ goal: run.goal, test_mode: run.test_mode }),
        });
        const j = (await r.json()) as { ok?: boolean; error?: string };
        if (j.ok === false) relaunchError = j.error ?? `Relance refusée (HTTP ${r.status})`;
      } catch (e) {
        relaunchError = e instanceof Error ? e.message : String(e);
      } finally {
        setBusy(null);
        await load();
        if (relaunchError) setErr(relaunchError);
      }
    },
    [load],
  );

  return (
    <div className="cc-panel" aria-label="Runs agentiques">
      <div
        className="cc-panel__head"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        <h1 className="view-title" style={{ color: "var(--fg)", display: "inline-flex", alignItems: "center", gap: 8 }}>
          <Bot size={16} aria-hidden="true" /> Runs agentiques ({total})
        </h1>
        <div style={{ display: "flex", gap: 6 }}>
          <button className="ring-primary" onClick={() => void load()} title="Rafraîchir" aria-label="Rafraîchir">
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <button className="ring-primary" onClick={onClose} title="Fermer" aria-label="Fermer">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      {err && <div className="wf-banner__err">{err}</div>}

      <div className="runs-toolbar">
        <label htmlFor="agentic-status">Statut</label>
        <select
          id="agentic-status"
          value={status}
          onChange={(e) => { setStatus(e.target.value); setPage(0); }}
        >
          <option value="">Tous</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => (
            <option key={k} value={k}>{v.label}</option>
          ))}
        </select>
        <span className="runs-toolbar__count mono">
          {total} run{total > 1 ? "s" : ""}
        </span>
      </div>

      {loading && runs.length === 0 ? (
        <SkeletonList rows={4} />
      ) : runs.length === 0 ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            textAlign: "center",
            gap: 8,
            padding: "40px 16px",
            color: "var(--fg-muted)",
          }}
        >
          <Inbox size={28} aria-hidden="true" style={{ opacity: 0.6 }} />
          {/* Un filtre sans résultat n'est PAS une absence de run : dire
              « lance un objectif » serait faux et cacherait le filtre actif. */}
          <strong style={{ color: "var(--fg)", fontWeight: 600 }}>
            {status ? `Aucun run « ${statusOf(status).label} »` : "Aucun run agentique"}
          </strong>
          {status ? (
            <button className="btn btn--xs" onClick={() => { setStatus(""); setPage(0); }}>
              Retirer le filtre
            </button>
          ) : (
            <span style={{ lineHeight: 1.5, maxWidth: 360 }}>
              Lance un objectif en mode direct, boucle activée, et la trace plan → action →
              observation apparaîtra ici.
            </span>
          )}
        </div>
      ) : (
        runs.map((run) => {
          const st = statusOf(run.status);
          const isOpen = expanded === run.id;
          const isPaused = run.status === "needs_confirm";
          const receipt = approvalReceipts[run.id] ?? run.approval_receipt ?? null;
          return (
            <div
              key={run.id}
              className={`wf-banner ${isPaused ? "wf-banner--pending" : ""}`}
              style={{ marginBottom: 12 }}
            >
              <div
                className="wf-banner__head"
                style={{ cursor: "pointer" }}
                onClick={() => setExpanded(isOpen ? null : run.id)}
              >
                <span
                  className="wf-banner__title"
                  style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                >
                  <st.Icon size={14} aria-hidden="true" style={{ color: st.color, flexShrink: 0 }} />
                  <span>
                    {run.goal.slice(0, 80)}
                    {run.goal.length > 80 ? "…" : ""}
                  </span>
                </span>
              </div>
              <div className="wf-banner__meta">
                <span className="wf-banner__stats">
                  {st.label} · {run.iterations}
                  {maxIterations !== null ? ` / ${maxIterations}` : ""} itér ·{" "}
                  {run.tool_calls} appel{run.tool_calls > 1 ? "s" : ""}
                  {run.test_mode ? " · dry-run" : ""}
                </span>
                <span className="wf-banner__summary" style={{ opacity: 0.7 }}>
                  {run.model}
                </span>
              </div>

              <GuardBadge level={run.guard_level} reason={run.guard_reason} />

              {/* Un run qui meurt au plafond n'expliquait rien. */}
              {run.status === "max_iterations" && (
                <div className="wf-banner__summary" style={{ marginTop: 6, opacity: 0.85 }}>
                  Arrêté au plafond de {maxIterations ?? run.iterations} itérations sans avoir
                  conclu. Relance avec un objectif plus étroit, ou vérifie que les outils
                  nécessaires sont bien activés pour la conversation.
                </div>
              )}

              {run.error && <div className="wf-banner__err">{run.error}</div>}
              {run.final_text && !isPaused && (
                <div className="wf-banner__summary" style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>
                  {run.final_text.slice(0, 400)}
                </div>
              )}

              {receipt && (
                <div className="wf-banner__summary" aria-label={`Reçu d'approbation ${receipt.run_id}`}>
                  <strong>Reçu d’approbation</strong>
                  {" · run "}<code>{receipt.run_id}</code>
                  {" · outil "}<code>{receipt.tool_id}</code>
                  {" · décision "}<code>{receipt.decision}</code>
                  {" · statut "}<code>{receipt.status}</code>
                </div>
              )}

              {isPaused && (
                <>
                  <div
                    className="wf-banner__summary"
                    style={{ marginTop: 4, display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <PauseCircle size={14} aria-hidden="true" style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
                    <span>
                      Outil en attente : <code>{run.pending_tool_id}</code>
                    </span>
                  </div>
                  {/* L'accord porte l'empreinte de cette action : elle est montrée avant, sinon pas d'approbation. */}
                  {run.pending_action ? (
                    <pre className="agentic-pending-args" style={{ margin: "4px 0", whiteSpace: "pre-wrap", fontSize: 12 }}>
                      {run.pending_action.server ? `${run.pending_action.server} · ` : ""}{run.pending_action.tool_id}{"\n"}{run.pending_action.args_json}
                    </pre>
                  ) : (
                    <div className="wf-banner__summary">Confirmation expirée ou déjà traitée : approbation impossible.</div>
                  )}
                  <div className="wf-banner__actions">
                    <button
                      className="wf-banner__btn-approve"
                      disabled={busy === run.id || !run.pending_action || !run.action_sha256}
                      onClick={() => void decide(run, "approved")}
                      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    >
                      {busy === run.id ? (
                        "…"
                      ) : (
                        <>
                          <CheckCircle2 size={14} aria-hidden="true" /> Approuver et reprendre
                        </>
                      )}
                    </button>
                    <button
                      className="wf-banner__btn-reject"
                      disabled={busy === run.id}
                      onClick={() => void decide(run, "denied")}
                      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    >
                      <XCircle size={14} aria-hidden="true" /> Refuser
                    </button>
                  </div>
                </>
              )}

              {(run.status === "running" || isPaused) && <StopRunButton kind="agentic" id={run.id} onDone={() => void load()} />}

              {/* Relance : disponible sur tout run terminé, quel qu'en soit
                  le motif d'arrêt (audit UI 2026-08-10, P4 #26). */}
              {["max_iterations", "error", "aborted", "done", "cost_exceeded", "guard_stopped"].includes(run.status) && (
                <div className="wf-banner__actions">
                  <button
                    disabled={busy === run.id}
                    onClick={() => void relaunch(run)}
                    title="Relancer le même objectif dans un nouveau run"
                    style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    {busy === run.id ? "Relance…" : "Relancer"}
                  </button>
                </div>
              )}

              {isOpen && (
                <div style={{ marginTop: 8, fontSize: 12, fontFamily: "var(--font-mono, monospace)" }}>
                  {events.length === 0 ? (
                    <span style={{ color: "var(--fg-muted)" }}>Aucun appel d'outil pour l'instant.</span>
                  ) : (
                    events.map((e) => {
                      const VerdictIcon = e.blocked_by_safety ? Shield : e.ok ? CheckCircle2 : XCircle;
                      const verdictColor = e.blocked_by_safety
                        ? "var(--danger)"
                        : e.ok
                          ? "var(--success)"
                          : "var(--danger)";
                      return (
                        <div
                          key={e.seq}
                          style={{
                            padding: "3px 0",
                            borderTop: "1px solid var(--border)",
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                          }}
                        >
                          <span style={{ opacity: 0.6, flexShrink: 0 }}>#{e.iteration}</span>
                          <Wrench size={14} aria-hidden="true" style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
                          <span style={{ flexShrink: 0 }}>{e.tool_id ?? e.fn_name}</span>
                          <VerdictIcon
                            size={14}
                            aria-hidden="true"
                            style={{ color: verdictColor, flexShrink: 0 }}
                          />
                          <span style={{ opacity: 0.85, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {eventVerdict(e).slice(0, 160)}
                          </span>
                        </div>
                      );
                    })
                  )}
                    <ToolResults key={run.id} runId={run.id} revision={`${run.status}:${run.iterations}:${run.tool_calls}:${events.length}`} />
                </div>
              )}
            </div>
          );
        })
      )}

      {total > PAGE_SIZE && (
        <nav className="runs-pager" aria-label="Pagination des runs">
          <button
            className="btn btn--xs"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            Précédent
          </button>
          <span className="runs-pager__pos">
            page {page + 1} / {Math.max(1, Math.ceil(total / PAGE_SIZE))}
          </span>
          <button
            className="btn btn--xs"
            disabled={(page + 1) * PAGE_SIZE >= total}
            onClick={() => setPage((p) => p + 1)}
          >
            Suivant
          </button>
        </nav>
      )}
    </div>
  );
}
