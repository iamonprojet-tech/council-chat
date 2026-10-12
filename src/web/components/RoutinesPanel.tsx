// Panneau « Routines » (spec 002) — exécutions planifiées livrées sur Telegram
// et push. Liste, création, activation, run immédiat, historique.

import React, { useCallback, useEffect, useState } from "react";
import { Clock, Play, Trash2, RefreshCw, X, Power, History } from "lucide-react";
import { api, type Routine, type RoutineRun, type RoutineAction } from "../lib/api.ts";
import { SkeletonList } from "./Skeleton.tsx";

const CRON_HINT = "minute heure jour mois jour-semaine — ex. « 0 8 * * 1-5 » = 8 h du lundi au vendredi";

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
}

function describeAction(a: RoutineAction): string {
  return a.kind === "notify" ? `Message : ${a.text}` : `Council (${a.agents.join(" + ")}) : ${a.prompt}`;
}

export function RoutinesPanel({ onClose }: { onClose: () => void }): React.ReactElement {
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [runsFor, setRunsFor] = useState<{ id: string; runs: RoutineRun[] } | null>(null);

  // Formulaire de création.
  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 8 * * 1-5");
  const [kind, setKind] = useState<RoutineAction["kind"]>("council_prompt");
  const [text, setText] = useState("");
  const [agents, setAgents] = useState<Array<"claude" | "codex">>(["claude", "codex"]);
  const [deliverTelegram, setDeliverTelegram] = useState(true);
  const [deliverPush, setDeliverPush] = useState(true);
  const [preview, setPreview] = useState<string[] | null>(null);

  const load = useCallback(async (keepErr = false) => {
    const r = await api.routines.list();
    if (!r.ok) {
      setErr(r.error ?? "chargement échoué");
    } else {
      setRoutines(r.routines);
      setEnabled(r.enabled);
      // Finding Codex P2 : un rechargement (après action ou périodique) ne doit
      // pas effacer l'erreur d'une action qui vient d'échouer.
      if (!keepErr) setErr(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load(true);
    const t = setInterval(() => void load(true), 30_000);
    return () => clearInterval(t);
  }, [load]);

  /** Exécute une action puis recharge ; renvoie true si l'API a répondu ok. */
  const act = useCallback(
    async (id: string, fn: () => Promise<{ ok?: boolean; error?: string }>): Promise<boolean> => {
      setBusy(id);
      let ok = false;
      try {
        const r = await fn();
        ok = r.ok === true;
        if (!ok) setErr(r.error ?? "action échouée");
        else setErr(null);
      } finally {
        setBusy(null);
        await load(true);
      }
      return ok;
    },
    [load],
  );

  const previewCron = useCallback(async () => {
    const r = await api.routines.preview(cron);
    if (!r.ok) {
      setPreview(null);
      setErr(r.error ?? "cron invalide");
      return;
    }
    setErr(null);
    setPreview(r.next);
  }, [cron]);

  const create = useCallback(async () => {
    const action: RoutineAction = kind === "notify" ? { kind, text } : { kind, prompt: text, agents };
    const ok = await act("new", () =>
      api.routines.create({ name, cron, action, deliver: { telegram: deliverTelegram, push: deliverPush } }),
    );
    // Finding Codex P2 : sur un 400 (cron invalide…), la saisie reste et l'erreur aussi.
    if (!ok) return;
    setName("");
    setText("");
    setPreview(null);
  }, [act, agents, cron, deliverPush, deliverTelegram, kind, name, text]);

  const showRuns = useCallback(async (id: string) => {
    const r = await api.routines.runs(id);
    if (r.ok) setRunsFor({ id, runs: r.runs });
    else setErr(r.error ?? "historique indisponible");
  }, []);

  const canCreate = name.trim().length > 0 && text.trim().length > 0 && (kind === "notify" || agents.length > 0);

  return (
    <div className="cc-panel" aria-label="Routines planifiées">
      <div
        className="cc-panel__head"
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}
      >
        <h1 className="view-title" style={{ color: "var(--fg)", display: "inline-flex", alignItems: "center", gap: 8 }}>
          <Clock size={16} aria-hidden="true" /> Routines ({routines.length})
        </h1>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <button
            className="ring-primary"
            onClick={() => void act("gate", () => api.routines.setEnabled(!enabled))}
            disabled={busy === "gate"}
            title={enabled ? "Désactiver toutes les routines" : "Activer les routines"}
            aria-pressed={enabled}
            style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
          >
            <Power size={14} aria-hidden="true" /> {enabled ? "Actives" : "Inactives"}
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
      {!enabled && (
        <p style={{ color: "var(--fg-muted)", marginBottom: 12 }}>
          Les routines sont désactivées : rien ne tourne tant que le bouton « Inactives » n'est pas basculé.
        </p>
      )}

      <form
        className="wf-banner"
        style={{ marginBottom: 16, display: "grid", gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <strong>Nouvelle routine</strong>
        <label style={{ display: "grid", gap: 4 }}>
          Nom
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Point du matin" />
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          Planning (cron, heure de Paris)
          <div style={{ display: "flex", gap: 6 }}>
            <input value={cron} onChange={(e) => setCron(e.target.value)} maxLength={64} style={{ flex: 1 }} />
            <button type="button" className="ring-primary" onClick={() => void previewCron()}>
              Aperçu
            </button>
          </div>
          <span style={{ color: "var(--fg-muted)", fontSize: 12 }}>{CRON_HINT}</span>
          {preview && (
            <span style={{ fontSize: 12 }}>Prochains passages : {preview.map((p) => fmtDate(p)).join(" · ")}</span>
          )}
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          Action
          <select value={kind} onChange={(e) => setKind(e.target.value as RoutineAction["kind"])}>
            <option value="council_prompt">Poser une question au council</option>
            <option value="notify">Envoyer un texte fixe</option>
          </select>
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          {kind === "notify" ? "Texte" : "Question"}
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={4000} />
        </label>
        {kind === "council_prompt" && (
          <div style={{ display: "flex", gap: 12 }}>
            {(["claude", "codex"] as const).map((a) => (
              <label key={a} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                <input
                  type="checkbox"
                  checked={agents.includes(a)}
                  onChange={(e) => setAgents(e.target.checked ? [...agents, a] : agents.filter((x) => x !== a))}
                />
                {a}
              </label>
            ))}
          </div>
        )}
        <div style={{ display: "flex", gap: 12 }}>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={deliverTelegram} onChange={(e) => setDeliverTelegram(e.target.checked)} /> Telegram
          </label>
          <label style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <input type="checkbox" checked={deliverPush} onChange={(e) => setDeliverPush(e.target.checked)} /> Push
          </label>
        </div>
        <div>
          <button type="submit" className="wf-banner__btn-approve" disabled={!canCreate || busy === "new"}>
            Créer
          </button>
        </div>
      </form>

      {loading && routines.length === 0 ? (
        <SkeletonList rows={3} />
      ) : routines.length === 0 ? (
        <p style={{ color: "var(--fg-muted)", textAlign: "center", padding: "24px 0" }}>Aucune routine pour l'instant.</p>
      ) : (
        routines.map((r) => (
          <div key={r.id} className="wf-banner" style={{ marginBottom: 12, opacity: r.enabled ? 1 : 0.6 }}>
            <div className="wf-banner__head">
              <span className="wf-banner__title">{r.name}</span>
              <code style={{ fontSize: 12 }}>{r.cron}</code>
            </div>
            <div className="wf-banner__meta">
              <span className="wf-banner__summary">{describeAction(r.action)}</span>
              <span className="wf-banner__stats">
                prochain : {fmtDate(r.nextRunAt)} · dernier : {fmtDate(r.lastRunAt)} ·{" "}
                {[r.deliverTelegram && "Telegram", r.deliverPush && "push"].filter(Boolean).join(" + ") || "sans livraison"}
              </span>
            </div>
            <div className="wf-banner__actions" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                className="ring-primary"
                disabled={busy === r.id}
                onClick={() => void act(r.id, () => api.routines.update(r.id, { enabled: !r.enabled }))}
              >
                {r.enabled ? "Suspendre" : "Reprendre"}
              </button>
              <button
                className="wf-banner__btn-approve"
                disabled={busy === r.id || !enabled}
                title={enabled ? "Exécuter maintenant" : "Active d'abord les routines"}
                onClick={() => void act(r.id, () => api.routines.run(r.id))}
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                <Play size={14} aria-hidden="true" /> Lancer
              </button>
              <button className="ring-primary" onClick={() => void showRuns(r.id)} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <History size={14} aria-hidden="true" /> Historique
              </button>
              <button
                className="wf-banner__btn-reject"
                disabled={busy === r.id}
                onClick={() => void act(r.id, () => api.routines.remove(r.id))}
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                <Trash2 size={14} aria-hidden="true" /> Supprimer
              </button>
            </div>
            {runsFor?.id === r.id && (
              <ul style={{ marginTop: 8, fontSize: 12, display: "grid", gap: 4 }}>
                {runsFor.runs.length === 0 && <li style={{ color: "var(--fg-muted)" }}>Aucun run.</li>}
                {runsFor.runs.map((run) => (
                  <li key={run.id}>
                    <strong>{run.status}</strong> · {fmtDate(run.startedAt)} · {run.trigger}
                    {run.error ? ` · ${run.error}` : ""}
                    {run.output ? <pre style={{ whiteSpace: "pre-wrap", marginTop: 4 }}>{run.output.slice(0, 600)}</pre> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))
      )}
    </div>
  );
}
