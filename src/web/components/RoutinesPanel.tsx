// Panneau « Routines » (spec 002) — exécutions planifiées livrées sur Telegram
// et push. Liste, création, activation, run immédiat, historique.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Clock, Play, Trash2, RefreshCw, X, Power, History, Pencil } from "lucide-react";
import { api, type Routine, type RoutineRun, type RoutineAction } from "../lib/api.ts";
import { SkeletonList } from "./Skeleton.tsx";
import { confirm } from "../lib/confirm.ts";
import { ROUTINE_DAYS, routineCron, routineParts, describeRoutineSchedule, formatRoutineDate as fmtDate } from "../lib/routineSchedule.ts";

const TIME_ZONE = "Europe/Paris";

function describeAction(a: RoutineAction): string {
  if (a.kind === "assistant_prompt") return `Assistant : ${a.prompt}`;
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
  const [day, setDay] = useState("1");
  const [time, setTime] = useState("08:00");
  const cron = routineCron(day, time);
  const [kind, setKind] = useState<"council_prompt" | "notify">("council_prompt");
  const [text, setText] = useState("");
  const [agents, setAgents] = useState<Array<"claude" | "codex">>(["claude", "codex"]);
  const [deliverTelegram, setDeliverTelegram] = useState(true);
  const [deliverPush, setDeliverPush] = useState(true);
  const [preview, setPreview] = useState<{ cron: string; next: string[] } | null>(null);
  const previewRequest = useRef(0);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [resumePreview, setResumePreview] = useState<{ id: string; next: string[] } | null>(null);
  // Routine rouverte dans le formulaire ; son horaire d'origine ne redemande pas d'aperçu.
  const [editing, setEditing] = useState<Routine | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const resetForm = (): void => { setEditing(null); setName(""); setText(""); setPreview(null); };
  const startEdit = (r: Routine): void => {
    const parts = routineParts(r.cron);
    if (r.action.kind === "assistant_prompt" || !parts) { setErr("Cette routine a un réglage particulier : supprimez-la et recréez-la pour la changer."); return; }
    setEditing(r); setName(r.name); setDay(parts.day); setTime(parts.time); setPreview(null);
    setKind(r.action.kind);
    setText(r.action.kind === "notify" ? r.action.text : r.action.prompt);
    if (r.action.kind === "council_prompt") setAgents(r.action.agents.filter((a): a is "claude" | "codex" => a === "claude" || a === "codex"));
    setDeliverTelegram(r.deliverTelegram); setDeliverPush(r.deliverPush);
    formRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  };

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
  // Une routine supprimée ne revient pas : même demande d'accord que pour un assistant.
  const removeRoutine = (r: Routine): Promise<boolean> => confirm({
    title: `Supprimer la routine « ${r.name} » ?`,
    description: "Elle ne se lancera plus. Cette suppression est définitive.",
    confirmLabel: "Supprimer", doneLabel: "Supprimée", destructive: true,
    onConfirm: async () => {
      const result = await api.routines.remove(r.id);
      if (result.ok !== true) throw new Error(result.error ?? "La routine n'a pas été supprimée.");
      await load(true);
    },
  });

  const previewCron = useCallback(async () => {
    if (!cron) return;
    const request = ++previewRequest.current;
    setPreview(null);
    setPreviewBusy(true);
    try {
      const r = await api.routines.preview(cron, TIME_ZONE);
      if (request !== previewRequest.current) return;
      if (!r.ok || r.next.length === 0) {
        setErr(r.ok ? "Aucune date prévue." : r.error ?? "Aperçu indisponible");
        return;
      }
      setErr(null);
      setPreview({ cron, next: r.next });
    } catch {
      if (request === previewRequest.current) setErr("Aperçu indisponible : vérifiez la connexion.");
    } finally { if (request === previewRequest.current) setPreviewBusy(false); }
  }, [cron]);

  const previewResume = async (r: Routine) => {
    setResumePreview(null);
    try {
      const result = await api.routines.preview(r.cron, r.tz);
      if (!result.ok || result.next.length === 0) {
        setErr(result.ok ? "Aucune date prévue." : result.error);
        return;
      }
      setErr(null);
      setResumePreview({ id: r.id, next: result.next });
    } catch {
      setErr("Aperçu indisponible : vérifiez la connexion.");
    }
  };

  const create = useCallback(async () => {
    if (!cron || (preview?.cron !== cron && editing?.cron !== cron) || previewBusy) return;
    const action: RoutineAction = kind === "notify" ? { kind, text } : { kind, prompt: text, agents };
    const body = { name, cron, tz: TIME_ZONE, action, deliver: { telegram: deliverTelegram, push: deliverPush } };
    const ok = await act("new", () => editing ? api.routines.update(editing.id, body) : api.routines.create(body));
    // Finding Codex P2 : sur un 400 (cron invalide…), la saisie reste et l'erreur aussi.
    if (!ok) return;
    resetForm();
  }, [act, agents, cron, deliverPush, deliverTelegram, kind, name, text, preview, previewBusy, editing]);

  const showRuns = useCallback(async (id: string) => {
    const r = await api.routines.runs(id);
    if (r.ok) setRunsFor({ id, runs: r.runs });
    else setErr(r.error ?? "historique indisponible");
  }, []);

  const canCreate = !!cron && (preview?.cron === cron || editing?.cron === cron) && !previewBusy && name.trim().length > 0 && text.trim().length > 0 && (kind === "notify" || agents.length > 0);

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
            className="wf-banner__btn-reject ring-primary"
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
        ref={formRef}
        className="wf-banner"
        style={{ marginBottom: 16, display: "grid", gap: 8 }}
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <strong>{editing ? `Modifier « ${editing.name} »` : "Nouvelle routine"}</strong>
        <label style={{ display: "grid", gap: 4 }}>
          Nom
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Point du matin" />
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          Répétition
          <select value={day} onChange={(e) => { setDay(e.target.value); setPreview(null); previewRequest.current++; setPreviewBusy(false); }}>
            {ROUTINE_DAYS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          Heure
          <input type="time" value={time} onChange={(e) => { setTime(e.target.value); setPreview(null); previewRequest.current++; setPreviewBusy(false); }} required />
        </label>
        {cron && <strong>{describeRoutineSchedule(cron)}</strong>}
        <span style={{ color: "var(--fg-muted)", fontSize: 12 }}>Fuseau : {TIME_ZONE} — l'heure locale est conservée aux changements d'heure.</span>
        <button type="button" className="wf-banner__btn-reject ring-primary" style={{ justifySelf: "start" }} disabled={!cron || previewBusy} onClick={() => void previewCron()}>
          {previewBusy ? "Calcul en cours…" : "Aperçu"}
        </button>
        {preview?.cron === cron && preview && (
          <span style={{ fontSize: 12 }} role="status">Prochains passages — {TIME_ZONE} : {preview.next.map((p) => fmtDate(p, TIME_ZONE)).join(" · ")}</span>
        )}
        {!preview && <span style={{ color: "var(--fg-muted)", fontSize: 12 }}>Vérifiez les trois prochaines dates avant de créer la routine.</span>}
        <label style={{ display: "grid", gap: 4 }}>
          Action
          <select value={kind} onChange={(e) => setKind(e.target.value as "council_prompt" | "notify")}>
            <option value="council_prompt">Poser une question à vos IA</option>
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
                <span style={{ textTransform: "capitalize" }}>{a}</span>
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
        <p style={{ color: "var(--fg-muted)", fontSize: 12, margin: 0 }}>
          Telegram : résultat complet si le bot est configuré. Push : extrait sur les appareils où les notifications sont autorisées.
          Le résultat reste consultable dans Historique, même sans livraison. Une exécution réussie ne garantit pas la réception d'une notification.
        </p>
        <div>
          <button type="submit" className="wf-banner__btn-approve" disabled={!canCreate || busy === "new"}>
            {editing ? "Enregistrer" : "Créer"}
          </button>
          {editing && <button type="button" className="wf-banner__btn-reject ring-primary" style={{ marginLeft: 8 }} onClick={resetForm}>Annuler</button>}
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
              <span style={{ fontSize: 12 }}>{describeRoutineSchedule(r.cron)} · {r.tz}</span>
            </div>
            <div className="wf-banner__meta">
              <span className="wf-banner__summary">{describeAction(r.action)}</span>
              <span className="wf-banner__stats">
                prochain : {fmtDate(r.nextRunAt, r.tz)} · dernier : {fmtDate(r.lastRunAt, r.tz)} ·{" "}
                {[r.deliverTelegram && "Telegram", r.deliverPush && "push"].filter(Boolean).join(" + ") || "sans livraison"}
              </span>
            </div>
            <p style={{ fontSize: 12 }}>{r.enabled ? (enabled ? "Programmée" : "En attente de l’activation générale") : "Arrêtée"}</p>
            <div className="wf-banner__actions" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                className="ring-primary"
                disabled={busy === r.id}
                onClick={() => r.enabled ? void act(r.id, () => api.routines.update(r.id, { enabled: false })) : void previewResume(r)}
              >
                {r.enabled ? "Arrêter cette routine" : "Reprendre"}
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
              <button className="ring-primary" onClick={() => startEdit(r)} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Pencil size={14} aria-hidden="true" /> Modifier
              </button>
              <button className="ring-primary" onClick={() => void showRuns(r.id)} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <History size={14} aria-hidden="true" /> Historique
              </button>
              <button
                className="wf-banner__btn-reject"
                disabled={busy === r.id}
                onClick={() => void removeRoutine(r)}
                style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
              >
                <Trash2 size={14} aria-hidden="true" /> Supprimer
              </button>
            </div>
            {!r.enabled && resumePreview?.id === r.id && (
              <div style={{ fontSize: 12, marginTop: 8 }}>
                <p>Reprise — {r.tz} : {resumePreview.next.map(p => fmtDate(p, r.tz)).join(" · ")}</p>
                <button className="ring-primary" disabled={busy === r.id} onClick={() => void act(r.id, () => api.routines.update(r.id, { enabled: true })).then(ok => { if (ok) setResumePreview(null); })}>Confirmer la reprise</button>
              </div>
            )}
            {runsFor?.id === r.id && (
              <ul style={{ marginTop: 8, fontSize: 12, display: "grid", gap: 4 }}>
                {runsFor.runs.length === 0 && <li style={{ color: "var(--fg-muted)" }}>Aucun passage.</li>}
                {runsFor.runs.map((run) => (
                  <li key={run.id}>
                    <strong>{run.status}</strong> · {fmtDate(run.startedAt, r.tz)} · {run.trigger}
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
