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
  ShieldAlert,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import { displayMissionIdentityBadge } from "../lib/mission_identity_badge.ts";
import {
  canRetryPaidWorkspacePlan,
  findDirtyWorkspaceRun,
  planReadyText,
} from "../lib/engine_workspace_state.ts";
import { SkeletonList } from "./Skeleton.tsx";
import { StopRunButton } from "./StopRunButton.tsx";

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
  access_mode: "READ_ONLY" | "WRITE";
  test_mode: boolean;
  /** SELF_EVOLUTION_INTAKE_V1 — 'audit' | 'evolution' pour boby-self, sinon 'engine'. */
  mode?: "engine" | "audit" | "evolution";
  error: string | null;
  /** Spec 007 — palier du garde-fou de mission et son motif (statique). */
  guard_level?: string | null;
  guard_reason?: string | null;
  error_code?: string | null;
  workspace_retry_available?: boolean;
  legacy_plan_upgrade_available?: boolean;
  project_name?: string | null;
  project_slug?: string | null;
  created_at: string;
  finished_at: string | null;
  identity_badge?: string;
  plan_preview?: string | null;
  planned_by_council?: boolean | null;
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

/** Missions que l'on peut encore arrêter (les autres statuts sont terminaux). */
const ACTIVE_STATUSES = new Set(["created", "planning", "awaiting_plan_approval", "executing", "reviewing", "delivering"]);

function statusOf(s: string): { Icon: IconComponent; label: string; color: string } {
  return STATUS_LABEL[s] ?? { Icon: Circle, label: s, color: "var(--fg-muted)" };
}

/** Spec 007 — badge palier + motif du garde-fou de mission ; rien tant que `healthy`. */
function GuardBadge({ level, reason }: { level?: string | null; reason?: string | null }): React.ReactElement | null {
  if (!level || level === "healthy") return null;
  return (
    <div className={`guard-badge guard-badge--${level}`} title="Garde-fou gradué des runs autonomes">
      <ShieldAlert size={12} aria-hidden="true" />
      <span>garde-fou · {level}{reason ? ` — ${reason}` : ""}</span>
    </div>
  );
}

// SELF_EVOLUTION_INTAKE_V1 — mêmes bornes que POST /api/engine/evolve-self, qui
// reste seul juge : ici on évite seulement un aller-retour inutile.
const EVOLUTION_GOAL_MIN = 20;
const EVOLUTION_GOAL_MAX = 4000;

const MODE_LABEL: Record<string, string> = {
  audit: "auto-audit de boby",
  evolution: "Évolution de boby",
};

export function EngineRunsPanel({
  onClose,
  conversationId,
  refreshTick = 0,
  onStarted,
  embedded = false,
}: {
  onClose: () => void;
  conversationId: string | null;
  /** Bumpé par App.tsx sur chaque event WS `engine.phase` → reload immédiat. */
  refreshTick?: number;
  /** Appelé après lancement d'un self-audit : l'App bascule sur la conversation. */
  onStarted?: (conversationId: string) => void;
  /** Dans le Studio, le titre principal appartient au shell de mission. */
  embedded?: boolean;
}): React.ReactElement {
  const [runs, setRuns] = useState<EngineRun[]>([]);
  /** Missions en cours toutes conversations confondues (P1 #20). */
  const [activeRuns, setActiveRuns] = useState<EngineRun[]>([]);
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
    // P1 #20 — les missions EN COURS sont chargées quelle que soit la
    // conversation affichée. Sans ça, l'auto-audit disparaissait de la liste
    // dès qu'on changeait de conversation, sans qu'on sache s'il tournait
    // toujours. Requête séparée : elle ne dépend pas de conversationId.
    try {
      const ra = await fetch("/api/engine/runs?scope=active&limit=50");
      const ja = (await ra.json()) as { ok?: boolean; runs?: EngineRun[] };
      if (seq === reqSeq.current && ja.ok) setActiveRuns(ja.runs ?? []);
    } catch {
      /* la liste de la conversation reste affichée */
    }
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

  // P0 #7 — détail « repo sale » du projet visé par un run bloqué, plus
  // l'action de déblocage. Sans ça, « repo projet non propre » était un
  // cul-de-sac : aucun moyen de savoir quoi nettoyer depuis l'UI.
  const [dirty, setDirty] = useState<
    {
      runId: string;
      projectId: string;
      entries: string[];
      summary: string;
      runFailed: boolean;
      retryAvailable: boolean;
    } | null
  >(null);
  const [stashing, setStashing] = useState(false);
  const dirtyReqSeq = useRef(0);

  const loadDirtyState = useCallback(async (run: EngineRun) => {
    const seq = ++dirtyReqSeq.current;
    if (!run.project_id) {
      setDirty(null);
      return;
    }
    try {
      const r = await fetch(
        `/api/engine/workspace-status?project_id=${encodeURIComponent(run.project_id)}`,
      );
      const j = (await r.json()) as {
        ok?: boolean; path?: string; entries?: string[]; summary?: string;
      };
      if (seq !== dirtyReqSeq.current) return;
      if (j.ok && j.entries && j.entries.length > 0) {
        setDirty({
          runId: run.id,
          projectId: run.project_id,
          entries: j.entries,
          summary: j.summary ?? "",
          runFailed: run.status === "error",
          retryAvailable: run.workspace_retry_available === true,
        });
      } else if (j.ok) {
        // Le dépôt peut avoir été nettoyé hors de Boby entre deux pollings.
        // Une ancienne fiche dirty ne doit alors plus rester actionnable.
        setDirty(null);
      }
    } catch {
      /* l'erreur principale reste affichée ; ce détail est un bonus */
    }
  }, []);

  // Le resume répond 202 avant la fin du run. L'erreur dirty arrive donc par
  // WebSocket/polling, pas dans la réponse du bouton d'approbation.
  useEffect(() => {
    const blocked = findDirtyWorkspaceRun(runs);
    // Un plan en attente refusé pour dépôt non propre (409) n'est pas en erreur : sa fiche reste jusqu'au remisage.
    if (!blocked && runs.some((r) => r.status === "awaiting_plan_approval")) return;
    if (!blocked) {
      dirtyReqSeq.current += 1;
      setDirty(null);
      return;
    }
    // Deux échecs successifs sur le même projet doivent toujours cibler le run
    // le plus récent ; dédupliquer par projectId conservait parfois l'ancien plan.
    setDirty((current) => current?.runId === blocked.id ? current : null);
    void loadDirtyState(blocked);
  }, [runs, loadDirtyState]);

  const stashDirty = useCallback(async () => {
    if (!dirty || stashing) return;
    setStashing(true);
    try {
      const r = await fetch("/api/engine/workspace-stash", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project_id: dirty.projectId, run_id: dirty.runId }),
      });
      const j = (await r.json()) as { ok?: boolean; message?: string; error?: string };
      if (!j.ok) {
        setErr(j.error ?? "remisage échoué");
        return;
      }
      let message = j.message ?? "Remisage effectué.";
      if (dirty.retryAvailable) {
        const retry = await fetch(`/api/engine/runs/${dirty.runId}/retry-workspace`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ project_id: dirty.projectId }),
        });
        const retryBody = (await retry.json()) as { ok?: boolean; error?: string };
        if (!retryBody.ok) {
          setErr(`${message} Reprise du plan impossible : ${retryBody.error ?? "erreur inconnue"}`);
          setDirty(null);
          return;
        }
        message += " Le plan déjà payé a été conservé : approuve-le pour reprendre.";
      } else if (dirty.runFailed) {
        message += " Le blocage a eu lieu avant le conseil : relance le projet, aucun crédit de plan n'a été consommé.";
      } else {
        message += " Le plan en attente est conservé : tu peux maintenant l'approuver.";
      }
      setErr(message);
      setDirty(null);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setStashing(false);
    }
  }, [dirty, stashing, load]);

  // Un plan historique peut devenir récupérable après que Bibi a nettoyé ou
  // committé lui-même le repo. Cette action reste donc visible même sans panneau
  // « repo sale » ; l'endpoint refait le contrôle de propreté côté serveur.
  const retryPaidPlan = useCallback(async (run: EngineRun) => {
    if (run.conversation_id !== conversationId) {
      setErr("ce run appartient à une autre conversation — rafraîchis.");
      return;
    }
    if (!canRetryPaidWorkspacePlan(run) || inFlight.current.has(run.id)) return;
    inFlight.current.add(run.id);
    setBusy(run.id);
    try {
      const response = await fetch(`/api/engine/runs/${run.id}/retry-workspace`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project_id: run.project_id }),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        code?: string;
        error?: string;
      };
      if (!body.ok) {
        setErr(body.error ?? "reprise du plan impossible");
        if (body.code === "WORKSPACE_DIRTY" || /non propre/i.test(body.error ?? "")) {
          void loadDirtyState(run);
        }
        return;
      }
      setErr("Le plan déjà payé est conservé : vérifie-le puis approuve-le pour reprendre.");
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.current.delete(run.id);
      setBusy(null);
      await load();
    }
  }, [conversationId, load, loadDirtyState]);

  const recoverPaidPlanInNewProject = useCallback(async (run: EngineRun) => {
    if (run.conversation_id !== conversationId) {
      setErr("ce run appartient à une autre conversation — rafraîchis.");
      return;
    }
    if (!canRetryPaidWorkspacePlan(run) || inFlight.current.has(run.id)) return;
    inFlight.current.add(run.id);
    setBusy(run.id);
    try {
      const response = await fetch(`/api/engine/runs/${run.id}/recover-plan-new-project`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = (await response.json()) as {
        ok?: boolean;
        conversation_id?: string;
        error?: string;
      };
      if (!body.ok || !body.conversation_id) {
        setErr(body.error ?? "récupération du plan impossible");
        return;
      }
      setErr("Plan récupéré sans rappeler le council. Vérifie puis approuve la nouvelle cible.");
      onStarted?.(body.conversation_id);
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      inFlight.current.delete(run.id);
      setBusy(null);
      await load();
    }
  }, [conversationId, load, onStarted]);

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
      let refusal: string | null = null;
      try {
        const r = await fetch(`/api/engine/runs/${run.id}/approve-plan`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision, confirm_id: run.confirm_id }),
        });
        const j = (await r.json()) as { ok?: boolean; error?: string };
        if (!j.ok && j.error) {
          refusal = j.error;
          setErr(j.error);
          // Le moteur refuse un repo sale. Plutôt qu'un cul-de-sac, on va
          // chercher QUELS fichiers bloquent et on propose le remisage
          // (audit ticket unique 2026-08-10, P0 #7).
          if (/non propre/i.test(j.error)) void loadDirtyState(run);
        }
      } catch (e) {
        refusal = e instanceof Error ? e.message : String(e);
      } finally {
        inFlight.current.delete(run.id);
        setBusy(null);
        await load(); // load() efface l'erreur affichée : le refus du serveur est reposé après
        if (refusal) setErr(refusal);
      }
    },
    [load, conversationId],
  );

  // Lance un self-audit : boby audite + répare son PROPRE code (clone isolé).
  // Verrou synchrone anti double-clic ; bascule sur la conversation créée.
  const startingRef = useRef(false);
  const startSelfAudit = useCallback(async () => {
    if (startingRef.current) return;
    // Un clic ne lance pas, sans le dire, plusieurs IA sur le code de boby : coût variable, travail long.
    if (!window.confirm("Lancer l'auto-audit de boby ?\n\nPlusieurs IA vont relire le code de boby et proposer des corrections dans une copie isolée. Cela peut durer longtemps et coûter de l'argent.")) return;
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

  // SELF_EVOLUTION_INTAKE_V1 — « Faire évoluer Boby » : objectif saisi par Bibi,
  // envoyé tel quel (le serveur revalide les bornes), même verrou anti double-clic
  // que l'auto-audit, bascule sur la conversation créée.
  const [evolutionGoal, setEvolutionGoal] = useState("");
  const evolutionGoalLength = evolutionGoal.trim().length;
  const evolutionGoalValid =
    evolutionGoalLength >= EVOLUTION_GOAL_MIN && evolutionGoalLength <= EVOLUTION_GOAL_MAX;
  const startEvolution = useCallback(async () => {
    if (startingRef.current || !evolutionGoalValid) return;
    startingRef.current = true;
    setStarting(true);
    setErr(null);
    try {
      const r = await fetch("/api/engine/evolve-self", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ goal: evolutionGoal }),
      });
      const j = (await r.json()) as { ok?: boolean; conversation_id?: string; error?: string };
      if (!j.ok || !j.conversation_id) {
        setErr(j.error ?? "lancement de l'évolution échoué");
        return;
      }
      setEvolutionGoal("");
      onStarted?.(j.conversation_id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [evolutionGoal, evolutionGoalValid, onStarted]);

  return (
    <div className="cc-panel" aria-label="Runs du moteur (Mission)">
      <div
        className="cc-panel__head"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        {embedded ? (
          <h2 className="view-title" style={{ color: "var(--fg)", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Hammer size={16} aria-hidden="true" /> Moteur — Missions ({runs.length})
          </h2>
        ) : (
          <h1 className="view-title" style={{ color: "var(--fg)", display: "inline-flex", alignItems: "center", gap: 6 }}>
            <Hammer size={16} aria-hidden="true" /> Moteur — Missions ({runs.length})
          </h1>
        )}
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

      {/* SELF_EVOLUTION_INTAKE_V1 — intention distincte de l'auto-audit : un
          objectif d'évolution, traité dans le même clone isolé, présenté à
          l'approbation avant toute exécution. */}
      <section className="wf-banner" aria-label="Faire évoluer Boby" style={{ marginBottom: 12 }}>
        <strong>Faire évoluer Boby</strong>
        <p style={{ color: "var(--fg-muted)", lineHeight: 1.5, margin: "4px 0 8px", fontSize: 13 }}>
          L'objectif est traité dans un <strong>clone isolé</strong> du dépôt de boby — jamais
          le code en production. Le moteur planifie, puis attend ton approbation avant d'exécuter.
        </p>
        <textarea
          aria-label="Objectif d'évolution"
          value={evolutionGoal}
          onChange={(e) => setEvolutionGoal(e.target.value)}
          rows={3}
          placeholder="Ex. : ajoute un export CSV des missions du moteur, avec ses tests."
          disabled={starting}
          style={{ width: "100%", boxSizing: "border-box", resize: "vertical" }}
        />
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginTop: 6 }}>
          <span className="mono" style={{ fontSize: 12, color: evolutionGoalValid ? "var(--fg-muted)" : "var(--danger)" }}>
            {evolutionGoalLength} / {EVOLUTION_GOAL_MAX} (min {EVOLUTION_GOAL_MIN})
          </span>
          <button
            className="btn"
            onClick={() => void startEvolution()}
            disabled={starting || !evolutionGoalValid}
            aria-label="Lancer l'évolution"
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <Hammer size={14} aria-hidden="true" />
            {starting ? "Lancement…" : "Lancer l'évolution"}
          </button>
        </div>
      </section>

      {/* P0 #7 — « repo projet non propre » était un cul-de-sac. On nomme les
          fichiers qui bloquent et on propose la seule sortie sûre : le
          remisage, réversible par « git stash pop --index ». Pas de « forcer » : un
          patch du moteur doit rester basé sur un HEAD exact. */}
      {dirty && (
        <div className="wf-banner__err" role="alert" style={{ marginTop: 8 }}>
          <strong>Le repo du projet contient {dirty.entries.length} modification(s) non commitée(s).</strong>
          <pre
            style={{
              margin: "6px 0",
              maxHeight: 160,
              overflow: "auto",
              fontSize: 12,
              whiteSpace: "pre-wrap",
            }}
          >
            {dirty.entries.join("\n")}
          </pre>
          <div className="row-actions">
            <button className="btn btn--xs" disabled={stashing} onClick={() => void stashDirty()}>
              {stashing
                ? "Remisage…"
                : dirty.retryAvailable
                  ? "Remiser et conserver le plan"
                  : dirty.runFailed
                    ? "Remiser puis relancer"
                    : "Remiser (git stash -u)"}
            </button>
            <button className="btn btn--xs" onClick={() => setDirty(null)}>
              Je committe moi-même
            </button>
          </div>
          <div style={{ marginTop: 6, fontSize: 12, opacity: 0.85 }}>
            Le remisage est réversible : <code>git stash pop --index</code> restaure aussi l'état staged.
          </div>
        </div>
      )}

      {/* P1 #20 — missions en cours ailleurs. Une mission longue (auto-audit)
          disparaissait de la liste dès qu'on changeait de conversation, sans
          moyen de savoir si elle tournait encore. */}
      {activeRuns.filter((r) => r.conversation_id !== conversationId).length > 0 && (
        <div className="wf-banner" style={{ marginBottom: 10 }}>
          <strong>Missions en cours dans d'autres conversations</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
            {activeRuns
              .filter((r) => r.conversation_id !== conversationId)
              .map((r) => (
                <li key={r.id} style={{ fontSize: 13 }}>
                  <button
                    className="btn btn--xs"
                    style={{ marginRight: 6 }}
                    onClick={() => onStarted?.(r.conversation_id)}
                  >
                    Ouvrir
                  </button>
                  {r.goal.slice(0, 70)} — <span className="mono">{r.status}</span>
                </li>
              ))}
          </ul>
        </div>
      )}

      {!conversationId ? (
        <p style={{ color: "var(--fg-muted)", lineHeight: 1.5 }}>
          Ouvre une conversation pour voir ses missions du moteur.
        </p>
      ) : loading && runs.length === 0 ? (
        <SkeletonList rows={3} />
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
          const identity = displayMissionIdentityBadge(run.identity_badge);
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
                  {run.mode && MODE_LABEL[run.mode] ? ` · ${MODE_LABEL[run.mode]}` : ""}
                  {run.test_mode ? " · dry-run" : ""}
                  {identity ? ` · ${identity}` : ""}
                </span>
                {run.patch_proposal_id && (
                  <span className="wf-banner__summary" style={{ opacity: 0.7 }}>
                    patch <code>{run.patch_proposal_id.slice(0, 8)}</code>
                  </span>
                )}
              </div>

              <GuardBadge level={run.guard_level} reason={run.guard_reason} />

              {ACTIVE_STATUSES.has(run.status) && <StopRunButton kind="engine" id={run.id} onDone={() => void load()} />}

              {run.error && <div className="wf-banner__err">{run.error}</div>}

              {canRetryPaidWorkspacePlan(run) && (
                <>
                  <div className="wf-banner__summary" style={{ marginTop: 6 }}>
                    Plan payé récupérable — cible : <strong>{run.project_name ?? "Projet"}</strong>
                    {run.project_slug ? <> (<code>{run.project_slug}</code>)</> : null}.
                    Vérifie cette cible avant de reprendre.
                  </div>
                  <div className="wf-banner__actions">
                    <button
                      className="wf-banner__btn-approve"
                      disabled={busy === run.id}
                      onClick={() => void recoverPaidPlanInNewProject(run)}
                    >
                      <Package size={14} aria-hidden="true" />
                      {busy === run.id ? "Récupération…" : "Récupérer dans un nouveau projet"}
                    </button>
                    <button
                      className="btn btn--xs"
                      disabled={busy === run.id}
                      onClick={() => void retryPaidPlan(run)}
                    >
                      <RefreshCw size={14} aria-hidden="true" />
                      {busy === run.id ? "Reprise…" : "Reprendre sur cette cible"}
                    </button>
                  </div>
                </>
              )}

              {isPaused && (
                <>
                  <div className="wf-banner__summary" style={{ marginTop: 6 }}>
                    Cible d'exécution : {run.project_id ? (
                      <><strong>{run.project_name ?? "Projet existant"}</strong>
                        {run.project_slug ? <> (<code>{run.project_slug}</code>)</> : null}</>
                    ) : (
                      <strong>nouveau projet créé automatiquement</strong>
                    )}.
                  </div>
                  <div className="wf-banner__summary" style={{ marginTop: 4 }}>
                    Frontière : {run.access_mode === "READ_ONLY"
                      ? "lecture seule"
                      : "écriture autorisée"}
                  </div>
                  <div
                    className="wf-banner__summary"
                    style={{ marginTop: 4, display: "flex", alignItems: "center", gap: 6 }}
                  >
                    <PauseCircle size={14} aria-hidden="true" style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
                    {run.legacy_plan_upgrade_available
                      ? "Plan historique signé — sécurise d'abord sa cible, sans nouvel appel IA."
                      : planReadyText(run.planned_by_council)}
                  </div>
                  {run.legacy_plan_upgrade_available ? (
                    <div className="wf-banner__summary" style={{ marginTop: 4 }}>
                      Le contenu deviendra visible après re-signature V2. Vérifie-le avant le second clic.
                    </div>
                  ) : run.plan_preview ? (
                    <details open className="engine-plan-preview">
                      <summary>Plan à juger</summary>
                      <pre>{run.plan_preview}</pre>
                    </details>
                  ) : (
                    <div className="wf-banner__err" role="alert">
                      Plan illisible — approbation bloquée. Rafraîchis ou refuse ce run.
                    </div>
                  )}
                  <div className="wf-banner__actions">
                    <button
                      className="wf-banner__btn-approve"
                      disabled={
                        busy === run.id ||
                        (!run.plan_preview && run.legacy_plan_upgrade_available !== true)
                      }
                      onClick={() => void decide(run, "approved")}
                    >
                      {busy === run.id ? (
                        "…"
                      ) : (
                        <>
                          <CheckCircle2 size={14} aria-hidden="true" />
                          {run.legacy_plan_upgrade_available
                            ? "Sécuriser ce plan historique"
                            : "Approuver le plan"}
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
