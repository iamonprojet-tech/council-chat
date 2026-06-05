// Étape 3 (cerveau) — Panneau "Mission" : trace des runs du MOTEUR (mode 'projet')
// d'une conversation, et — pour un run en pause `awaiting_plan_approval` — les
// boutons Approuver / Refuser le PLAN qui REPRENNENT l'exécution
// (POST /api/engine/runs/:id/approve-plan). Backend câblé : engine/routes.ts.
//
// Même pattern que AgenticRunsPanel : polling REST (pas de couplage à l'union
// WebSocket ; la progression engine.phase passe aussi par la bulle de chat live).
// NB : l'approbation est bloquante côté REST (le moteur exécute avant de répondre)
// — le bouton reste en "…" jusqu'à la fin de l'exécution ; le polling reflète
// aussi l'état si on navigue ailleurs.

import React, { useCallback, useEffect, useRef, useState } from "react";

interface EngineRun {
  id: string;
  conversation_id: string;
  project_id: string | null;
  goal: string;
  status: string;
  phase: string | null;
  patch_proposal_id: string | null;
  confirm_id: string | null;
  test_mode: boolean;
  error: string | null;
  created_at: string;
  finished_at: string | null;
}

const STATUS_LABEL: Record<string, { icon: string; label: string }> = {
  created: { icon: "•", label: "créé" },
  planning: { icon: "🧠", label: "planification" },
  awaiting_plan_approval: { icon: "⏸️", label: "attente approbation du plan" },
  executing: { icon: "🤖", label: "exécution" },
  reviewing: { icon: "🔬", label: "revue" },
  delivering: { icon: "📦", label: "livraison" },
  done: { icon: "✅", label: "terminé" },
  aborted: { icon: "⏹️", label: "interrompu" },
  error: { icon: "❌", label: "erreur" },
  interrupted: { icon: "⚠️", label: "interrompu (redémarrage)" },
};

function statusOf(s: string): { icon: string; label: string } {
  return STATUS_LABEL[s] ?? { icon: "•", label: s };
}

export function EngineRunsPanel({
  onClose,
  conversationId,
}: {
  onClose: () => void;
  conversationId: string | null;
}): React.ReactElement {
  const [runs, setRuns] = useState<EngineRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Garde anti-réponse-stale (revue Codex HIGH) : si conversationId change pendant
  // un GET en vol, on ignore la réponse périmée pour ne pas peindre les runs d'une
  // autre conversation. reqSeq monotone partagé entre toutes les invocations.
  const reqSeq = useRef(0);
  // Verrou synchrone d'approbation (revue Codex MEDIUM) : `busy` (state) n'est pas
  // synchrone → un double-clic émettrait des POST concurrents. Le Set ref bloque.
  const inFlight = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    // Bump EN PREMIER (revue Codex re-vérif) : même le chemin "pas de conversation"
    // doit invalider une requête en vol d'une conv précédente, sinon sa réponse
    // tardive repeindrait des runs après le setRuns([]).
    const seq = ++reqSeq.current;
    if (!conversationId) {
      setRuns([]);
      setLoading(false);
      return;
    }
    try {
      const r = await fetch(
        `/api/engine/runs?conversation_id=${encodeURIComponent(conversationId)}&limit=100`,
      );
      const j = (await r.json()) as { ok?: boolean; runs?: EngineRun[]; error?: string };
      if (seq !== reqSeq.current) return; // réponse périmée (conv changée) → ignore
      if (!j.ok) {
        setErr(j.error ?? "chargement échoué");
        return;
      }
      setRuns(j.runs ?? []);
      setErr(null);
    } catch (e) {
      if (seq !== reqSeq.current) return;
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 8_000);
    return () => clearInterval(t);
  }, [load]);

  const decide = useCallback(
    async (run: EngineRun, decision: "approved" | "denied") => {
      // Fail-closed (revue Codex HIGH) : ne JAMAIS décider sur un run qui n'est pas
      // de la conversation actuellement affichée (réponse stale → mauvais run).
      if (run.conversation_id !== conversationId) {
        setErr("ce run appartient à une autre conversation — rafraîchis.");
        return;
      }
      // Verrou synchrone (revue Codex MEDIUM) : un seul POST en vol par run.
      if (inFlight.current.has(run.id)) return;
      inFlight.current.add(run.id);
      setBusy(run.id);
      try {
        const r = await fetch(`/api/engine/runs/${run.id}/approve-plan`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision }),
        });
        const j = (await r.json()) as { ok?: boolean; error?: string };
        if (!j.ok && j.error) setErr(j.error);
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        inFlight.current.delete(run.id);
        setBusy(null);
        await load();
      }
    },
    [load, conversationId],
  );

  return (
    <div className="cc-panel" aria-label="Runs du moteur (Mission)">
      <div
        className="cc-panel__head"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        <strong style={{ color: "var(--fg)" }}>🏗️ Moteur — Missions ({runs.length})</strong>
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

      {!conversationId ? (
        <p style={{ color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Ouvre une conversation pour voir ses missions du moteur.
        </p>
      ) : loading && runs.length === 0 ? (
        <p style={{ color: "var(--fg-muted)" }}>Chargement…</p>
      ) : runs.length === 0 ? (
        <p style={{ color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Aucune mission. Lance un objectif en mode <strong>Projet</strong> (moteur activé), et le
          déroulé plan → exécution → revue → livraison apparaîtra ici.
        </p>
      ) : (
        runs.map((run) => {
          const st = statusOf(run.status);
          const isPaused = run.status === "awaiting_plan_approval";
          return (
            <div
              key={run.id}
              className={`wf-banner ${isPaused ? "wf-banner--pending" : ""}`}
              style={{ marginBottom: 12 }}
            >
              <div className="wf-banner__head">
                <span className="wf-banner__title">
                  {st.icon} {run.goal.slice(0, 80)}
                  {run.goal.length > 80 ? "…" : ""}
                </span>
              </div>
              <div className="wf-banner__meta">
                <span className="wf-banner__stats">
                  {st.label}
                  {run.phase ? ` · phase ${run.phase}` : ""}
                  {run.test_mode ? " · dry-run" : ""}
                </span>
                {run.patch_proposal_id && (
                  <span className="wf-banner__summary" style={{ opacity: 0.7 }}>
                    patch <code>{run.patch_proposal_id.slice(0, 8)}</code>
                  </span>
                )}
              </div>

              {run.error && <div className="wf-banner__err">{run.error}</div>}

              {isPaused && (
                <>
                  <div className="wf-banner__summary" style={{ marginTop: 4 }}>
                    ⏸️ Plan du council prêt — approuve pour lancer l'exécution.
                  </div>
                  <div className="wf-banner__actions">
                    <button
                      className="wf-banner__btn-approve"
                      disabled={busy === run.id}
                      onClick={() => void decide(run, "approved")}
                    >
                      {busy === run.id ? "…" : "✅ Approuver le plan"}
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
            </div>
          );
        })
      )}
    </div>
  );
}
