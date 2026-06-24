// Étape 3 (cerveau) — Panneau "Mission" : trace des runs du MOTEUR (mode 'projet')
// d'une conversation, et — pour un run en pause `awaiting_plan_approval` — les
// boutons Approuver / Refuser le PLAN qui REPRENNENT l'exécution
// (POST /api/engine/runs/:id/approve-plan). Backend câblé : engine/routes.ts.
//
// Rafraîchissement : polling REST 8s (filet) + `refreshTick` bumpé par App.tsx à
// chaque event WS `engine.phase` → le panneau reflète les transitions en LIVE
// (création, plan prêt, exécution post-approve) sans attendre le polling.
// NB : l'approbation N'est PAS bloquante — routes.ts répond 202 et l'exécution
// continue en arrière-plan (events via la WS, état final via le polling).

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Bot,
  Brain,
  CheckCircle2,
  Circle,
  FlaskConical,
  Hammer,
  Package,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";

type IconComponent = typeof Circle;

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

const STATUS_LABEL: Record<string, { Icon: IconComponent; label: string; color: string }> = {
  created: { Icon: Circle, label: "créé", color: "var(--fg-muted)" },
  planning: { Icon: Brain, label: "planification", color: "var(--primary)" },
  awaiting_plan_approval: { Icon: PauseCircle, label: "attente approbation du plan", color: "var(--fg-muted)" },
  executing: { Icon: Bot, label: "exécution", color: "var(--primary)" },
  reviewing: { Icon: FlaskConical, label: "revue", color: "var(--fg-muted)" },
  delivering: { Icon: Package, label: "livraison", color: "var(--fg-muted)" },
  done: { Icon: CheckCircle2, label: "terminé", color: "var(--success)" },
  aborted: { Icon: Ban, label: "interrompu", color: "var(--fg-muted)" },
  error: { Icon: XCircle, label: "erreur", color: "var(--danger)" },
  interrupted: { Icon: AlertTriangle, label: "interrompu (redémarrage)", color: "var(--fg-muted)" },
};

function statusOf(s: string): { Icon: IconComponent; label: string; color: string } {
  return STATUS_LABEL[s] ?? { Icon: Circle, label: s, color: "var(--fg-muted)" };
}

export function EngineRunsPanel({
  onClose,
  conversationId,
  refreshTick = 0,
  onStarted,
}: {
  onClose: () => void;
  conversationId: string | null;
  /** Bumpé par App.tsx sur chaque event WS `engine.phase` → reload immédiat. */
  refreshTick?: number;
  /** Appelé après lancement d'un self-audit : l'App bascule sur la conversation. */
  onStarted?: (conversationId: string) => void;
}): React.ReactElement {
  const [runs, setRuns] = useState<EngineRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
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

  // Live : reload sur chaque event engine.phase reçu par App (WS). On ne réagit
  // QU'À une vraie incrémentation de refreshTick (pas au mount ni au changement
  // de conversationId qui recrée `load`) — sinon double GET redondant avec le
  // polling (finding Codex LOW). La garde anti-stale de load() (reqSeq) reste
  // le filet contre les courses.
  const lastTick = useRef(refreshTick);
  useEffect(() => {
    if (refreshTick !== lastTick.current) {
      lastTick.current = refreshTick;
      void load();
    }
  }, [refreshTick, load]);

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

  // Lance un self-audit : boby audite + répare son PROPRE code (clone isolé).
  // Verrou synchrone anti double-clic ; bascule sur la conversation créée.
  const startingRef = useRef(false);
  const startSelfAudit = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    setErr(null);
    try {
      const r = await fetch("/api/engine/audit-self", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const j = (await r.json()) as { ok?: boolean; conversation_id?: string; error?: string };
      if (!j.ok || !j.conversation_id) {
        setErr(j.error ?? "lancement du self-audit échoué");
        return;
      }
      onStarted?.(j.conversation_id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [onStarted]);

  return (
    <div className="cc-panel" aria-label="Runs du moteur (Mission)">
      <div
        className="cc-panel__head"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        <strong style={{ color: "var(--fg)", display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Hammer size={16} aria-hidden="true" /> Moteur — Missions ({runs.length})
        </strong>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            className="ring-primary"
            onClick={() => void startSelfAudit()}
            disabled={starting}
            title="boby audite et répare son propre code (clone isolé, patch à approuver)"
            aria-label="Auto-audit de boby"
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <ShieldCheck size={16} aria-hidden="true" />
            {starting ? "Lancement…" : "Auto-audit de boby"}
          </button>
          <button className="ring-primary" onClick={() => void load()} title="Rafraîchir" aria-label="Rafraîchir">
            <RefreshCw size={16} aria-hidden="true" />
          </button>
          <button className="ring-primary" onClick={onClose} title="Fermer" aria-label="Fermer">
            <X size={16} aria-hidden="true" />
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
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            minHeight: "40vh",
            gap: 12,
            padding: "0 24px",
          }}
        >
          <Hammer size={32} aria-hidden="true" style={{ color: "var(--fg-subtle)" }} />
          <strong style={{ color: "var(--fg)", fontSize: "1.05rem" }}>Aucune mission</strong>
          <p style={{ color: "var(--fg-muted)", lineHeight: 1.5, margin: 0, maxWidth: 340 }}>
            Lance un objectif en mode <strong>Projet</strong> (moteur activé), et le déroulé
            plan → exécution → revue → livraison apparaîtra ici.
          </p>
        </div>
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
                <span className="wf-banner__title" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <st.Icon size={14} aria-hidden="true" style={{ color: st.color, flexShrink: 0 }} />
                  {run.goal.slice(0, 80)}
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
                  <div
                    className="wf-banner__summary"
                    style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 6 }}
                  >
                    <PauseCircle size={14} aria-hidden="true" style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
                    Plan du conseil prêt — approuve pour lancer l'exécution.
                  </div>
                  <div className="wf-banner__actions">
                    <button
                      className="wf-banner__btn-approve"
                      disabled={busy === run.id}
                      onClick={() => void decide(run, "approved")}
                    >
                      {busy === run.id ? (
                        "…"
                      ) : (
                        <>
                          <CheckCircle2 size={14} aria-hidden="true" /> Approuver le plan
                        </>
                      )}
                    </button>
                    <button
                      className="wf-banner__btn-reject"
                      disabled={busy === run.id}
                      onClick={() => void decide(run, "denied")}
                    >
                      <Ban size={14} aria-hidden="true" /> Refuser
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
