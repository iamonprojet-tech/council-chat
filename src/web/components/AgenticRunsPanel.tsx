// L1.3 (frontier P1.x) — Panneau "Agentic Runs" : trace live des runs de la
// boucle agentique (objectif → appels d'outils observés → résultat) avec, pour
// les runs en pause `needs_confirm`, les boutons Approuver / Refuser qui
// REPRENNENT la boucle (POST /api/agentic/runs/:id/approve).
//
// Même pattern que AutonomyProposalsPanel (#87) : polling REST (pas de couplage
// à l'union WebSocket). Détail d'un run chargé à la demande.

import React, { useCallback, useEffect, useState } from "react";

interface RunSummary {
  id: string;
  conversation_id: string;
  goal: string;
  model: string;
  status: string;
  pending_tool_id: string | null;
  confirm_id: string | null;
  iterations: number;
  tool_calls: number;
  test_mode: boolean;
  final_text: string | null;
  error: string | null;
  created_at: string;
  finished_at: string | null;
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

const STATUS_LABEL: Record<string, { icon: string; label: string }> = {
  running: { icon: "⏳", label: "en cours" },
  needs_confirm: { icon: "⏸️", label: "attente approbation" },
  done: { icon: "✅", label: "terminé" },
  max_iterations: { icon: "⚠️", label: "plafond itérations" },
  aborted: { icon: "⏹️", label: "interrompu" },
  error: { icon: "❌", label: "erreur" },
};

function statusOf(s: string): { icon: string; label: string } {
  return STATUS_LABEL[s] ?? { icon: "•", label: s };
}

function eventVerdict(e: RunEvent): string {
  if (e.blocked_by_safety) return "🛡️ bloqué (ASI01)";
  if (e.ok) return `✓ ${e.result_preview ?? ""}`.trim();
  return `✗ ${e.error ?? ""}`.trim();
}

export function AgenticRunsPanel({ onClose }: { onClose: () => void }): React.ReactElement {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/agentic/runs?limit=100");
      const j = (await r.json()) as { ok?: boolean; runs?: RunSummary[]; error?: string };
      if (!j.ok) {
        setErr(j.error ?? "chargement échoué");
        return;
      }
      setRuns(j.runs ?? []);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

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
      try {
        const r = await fetch(`/api/agentic/runs/${run.id}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision }),
        });
        const j = (await r.json()) as { ok?: boolean; error?: string };
        if (!j.ok && j.error) setErr(j.error);
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(null);
        await load();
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
        <strong style={{ color: "var(--fg)" }}>🤖 Agentic Runs ({runs.length})</strong>
        <div style={{ display: "flex", gap: 6 }}>
          <button className="ring-primary" onClick={() => void load()} title="Rafraîchir" aria-label="Rafraîchir">
            ↻
          </button>
          <button className="ring-primary" onClick={onClose} title="Fermer" aria-label="Fermer">
            ✕
          </button>
        </div>
      </div>

      {err && <div className="wf-banner__err">{err}</div>}

      {loading && runs.length === 0 ? (
        <p style={{ color: "var(--fg-muted)" }}>Chargement…</p>
      ) : runs.length === 0 ? (
        <p style={{ color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Aucun run agentique. Lance un objectif en mode direct (boucle activée) ou via
          POST /api/agentic/run, et la trace plan→act→observe apparaîtra ici.
        </p>
      ) : (
        runs.map((run) => {
          const st = statusOf(run.status);
          const isOpen = expanded === run.id;
          const isPaused = run.status === "needs_confirm";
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
                <span className="wf-banner__title">
                  {st.icon} {run.goal.slice(0, 80)}
                  {run.goal.length > 80 ? "…" : ""}
                </span>
              </div>
              <div className="wf-banner__meta">
                <span className="wf-banner__stats">
                  {st.label} · {run.iterations} itér · {run.tool_calls} appel{run.tool_calls > 1 ? "s" : ""}
                  {run.test_mode ? " · dry-run" : ""}
                </span>
                <span className="wf-banner__summary" style={{ opacity: 0.7 }}>
                  {run.model}
                </span>
              </div>

              {run.error && <div className="wf-banner__err">{run.error}</div>}
              {run.final_text && !isPaused && (
                <div className="wf-banner__summary" style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>
                  {run.final_text.slice(0, 400)}
                </div>
              )}

              {isPaused && (
                <>
                  <div className="wf-banner__summary" style={{ marginTop: 4 }}>
                    ⏸️ Outil en attente : <code>{run.pending_tool_id}</code>
                  </div>
                  <div className="wf-banner__actions">
                    <button
                      className="wf-banner__btn-approve"
                      disabled={busy === run.id}
                      onClick={() => void decide(run, "approved")}
                    >
                      {busy === run.id ? "…" : "✅ Approuver & reprendre"}
                    </button>
                    <button
                      className="wf-banner__btn-reject"
                      disabled={busy === run.id}
                      onClick={() => void decide(run, "denied")}
                    >
                      🚫 Refuser
                    </button>
                  </div>
                </>
              )}

              {isOpen && (
                <div style={{ marginTop: 8, fontSize: 12, fontFamily: "var(--font-mono, monospace)" }}>
                  {events.length === 0 ? (
                    <span style={{ color: "var(--fg-muted)" }}>Aucun appel d'outil pour l'instant.</span>
                  ) : (
                    events.map((e) => (
                      <div key={e.seq} style={{ padding: "2px 0", borderTop: "1px solid var(--border, #2222)" }}>
                        <span style={{ opacity: 0.6 }}>#{e.iteration}</span>{" "}
                        🔧 {e.tool_id ?? e.fn_name}{" "}
                        <span style={{ opacity: 0.85 }}>{eventVerdict(e).slice(0, 160)}</span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
