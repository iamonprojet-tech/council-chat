// Panneau "Propositions" — liste TOUS les workflows pending_approval (proposés
// par le daemon autonomie OU par une IA en chat) avec Approuver / Refuser.
//
// Comble le trou : le WorkflowApprovalBanner ne s'affiche que rattaché à un
// message de chat (meta.workflow_id). Les propositions du daemon autonomie
// (proposal_message_id = null) n'avaient aucune surface UI → invisibles.
// Ici on les rend toutes visibles via GET /api/workflows + /:id/approve.

import React, { useCallback, useEffect, useState } from "react";

interface WfStep {
  tool_id: string;
  requires_confirm?: boolean;
}
interface Wf {
  id: string;
  title: string;
  goal: string;
  status: string;
  dag: WfStep[];
  payload_sha256: string | null;
  created_at: string;
  expires_at: string | null;
  proposal_message_id: string | null;
}

function fmtExpiresIn(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.parse(iso) - Date.now();
  if (Number.isNaN(ms)) return "—";
  if (ms <= 0) return "expiré";
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  return `${Math.round(min / 60)} h`;
}

export function AutonomyProposalsPanel({ onClose }: { onClose: () => void }): React.ReactElement {
  const [wfs, setWfs] = useState<Wf[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/workflows?limit=100");
      const j = (await r.json()) as { ok?: boolean; workflows?: Wf[]; error?: string };
      if (!j.ok) {
        setErr(j.error ?? "chargement échoué");
        return;
      }
      setWfs((j.workflows ?? []).filter((w) => w.status === "pending_approval"));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [load]);

  const decide = useCallback(
    async (w: Wf, decision: "approved" | "denied") => {
      setBusy(w.id);
      try {
        const r = await fetch(`/api/workflows/${w.id}/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision, payload_sha256: w.payload_sha256 ?? undefined }),
        });
        const j = (await r.json()) as { ok?: boolean; error?: string };
        if (!j.ok) setErr(j.error ?? "action échouée");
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
    <div className="cc-panel" aria-label="Propositions en attente">
      <div
        className="cc-panel__head"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        <strong style={{ color: "var(--fg)" }}>🛎️ Propositions ({wfs.length})</strong>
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

      {loading && wfs.length === 0 ? (
        <p style={{ color: "var(--fg-muted)" }}>Chargement…</p>
      ) : wfs.length === 0 ? (
        <p style={{ color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Aucune proposition en attente. Le daemon autonomie en créera quand il détecte
          quelque chose d'actionnable (santé, logs, PRs), et les IA en peuvent proposer en chat.
        </p>
      ) : (
        wfs.map((w) => {
          const n = w.dag?.length ?? 0;
          const source = w.proposal_message_id ? "chat" : "autonomie";
          return (
            <div key={w.id} className="wf-banner wf-banner--pending" style={{ marginBottom: 12 }}>
              <div className="wf-banner__head">
                <span className="wf-banner__title">⚡ {w.title}</span>
              </div>
              <div className="wf-banner__meta">
                <span className="wf-banner__summary">{w.goal}</span>
                <span className="wf-banner__stats">
                  {n} étape{n > 1 ? "s" : ""} · source {source}
                </span>
                <span className="wf-banner__ttl">expire dans {fmtExpiresIn(w.expires_at)}</span>
              </div>
              {n === 0 && (
                <div className="wf-banner__err" style={{ opacity: 0.85 }}>
                  ⚠ proposition sans étape exécutable (no-op)
                </div>
              )}
              <div className="wf-banner__actions">
                <button
                  className="wf-banner__btn-approve"
                  disabled={busy === w.id}
                  onClick={() => void decide(w, "approved")}
                >
                  {busy === w.id ? "…" : "✅ Approuver"}
                </button>
                <button
                  className="wf-banner__btn-reject"
                  disabled={busy === w.id}
                  onClick={() => void decide(w, "denied")}
                >
                  🚫 Refuser
                </button>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
