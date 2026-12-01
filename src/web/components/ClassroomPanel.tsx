// PR-CLASS-INTEGRATION — UI Classroom : liste de runs, wizard nouveau run,
// vue détail avec timeline + eval.
//
// Activation : `?classroom=1` dans l'URL (cf App.tsx). Standalone — pas
// d'intégration dans le cockpit V3 pour ce PR (suivi).
//
// Backend gating : si `BOBY_CLASSROOM_ENABLED=1` est absent côté serveur,
// les fetch retournent 404 → on affiche un message clair.

import React, { useEffect, useRef, useState } from "react";
import { RefreshCw, Plus, GraduationCap, Check, X, Ban } from "lucide-react";
import { SkeletonList } from "./Skeleton.tsx";

interface ClassroomRunRow {
  id: string;
  name: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  phase: string;
  costUsd: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  error: string | null;
}

interface DetailPayload {
  ok: true;
  run: ClassroomRunRow;
  counts: { problems: number; responses: number; judgments: number; datasets: number; adapters: number; evals: number };
  datasets: Array<{ id: string; kind: string; path: string; nRows: number }>;
  adapters: Array<{ id: string; stage: string; status: string; podPath: string }>;
}

interface EvalPayload {
  ok: true;
  runId: string;
  evals: Array<{ id: string; setup: string; rating: number | null; beatsBaseline: boolean | null }>;
}

interface StreamEvent {
  kind: "status" | "phase.start" | "phase.end" | "log" | "cost" | "done";
  runId: string;
  status?: ClassroomRunRow["status"];
  phase?: string;
  level?: "info" | "warn" | "error";
  message?: string;
  ts?: string;
  durationMs?: number;
  costUsd?: number;
}

const PHASES = ["extract", "teachers", "judge", "filter", "train_sft", "train_dpo", "eval", "done"] as const;

async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const error = new Error(res.status === 404
      ? "L'Atelier n'est pas activé sur ce serveur."
      : `L'Atelier est momentanément indisponible (HTTP ${res.status}).`);
    Object.assign(error, { status: res.status });
    throw error;
  }
  return (await res.json()) as T;
}

/** Badge de statut — palette commune `.status-badge` (P3 #45). */
function StatusBadge({ status }: { status: ClassroomRunRow["status"] }): React.ReactElement {
  const variante =
    status === "completed" ? "ok" :
    status === "running" ? "busy" :
    status === "failed" ? "err" : "idle";
  const label =
    status === "completed" ? "Terminé" :
    status === "running" ? "En cours" :
    status === "failed" ? "Échec" :
    status === "cancelled" ? "Annulé" : "En attente";
  return <span className={`status-badge status-badge--${variante}`}>{label}</span>;
}

function PhaseTimeline({ currentPhase, status }: { currentPhase: string; status: string }): React.ReactElement {
  return (
    <div style={{ display: "flex", gap: 4, marginTop: 8 }}>
      {PHASES.map((p) => {
        const idx = PHASES.indexOf(currentPhase as typeof PHASES[number]);
        const myIdx = PHASES.indexOf(p);
        const done = myIdx < idx || status === "completed";
        const active = myIdx === idx && status === "running";
        const bg = done ? "var(--success)" : active ? "var(--primary)" : "var(--surface)";
        const fg = done || active ? "var(--primary-fg, #fff)" : "var(--fg-muted)";
        return (
          <div key={p} style={{
            flex: 1, padding: "4px 6px", backgroundColor: bg, color: fg, fontSize: 10,
            border: done || active ? "none" : "1px solid var(--border)",
            borderRadius: 3, textAlign: "center", fontWeight: active ? 700 : 400,
          }} title={p}>{p}</div>
        );
      })}
    </div>
  );
}

function RunsList({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: () => void }): React.ReactElement {
  const [runs, setRuns] = useState<ClassroomRunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);

  const refresh = (): void => {
    setLoading(true);
    api<{ ok: boolean; runs: ClassroomRunRow[] }>("GET", "/api/classroom/runs")
      .then((j) => { setRuns(j.runs); setErr(null); setAvailable(true); })
      .catch((e: unknown) => {
        const status = typeof e === "object" && e !== null && "status" in e
          ? Number((e as { status?: unknown }).status)
          : 0;
        setAvailable(status === 404 ? false : null);
        setErr(e instanceof Error ? e.message : "L'Atelier est momentanément indisponible.");
      })
      .finally(() => setLoading(false));
  };
  useEffect(refresh, []);

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
        <h1 className="view-title">Atelier</h1>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={refresh} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 12px" }}>
            <RefreshCw size={14} /> Rafraîchir
          </button>
          <button onClick={onNew} disabled={available !== true} aria-describedby={available === false ? "atelier-off" : undefined} title={available === true ? undefined : "Disponible quand l'Atelier est activé"} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 12px", border: "none", borderRadius: 4, ...(available === true ? { background: "var(--primary)", color: "var(--primary-fg, #fff)" } : { background: "var(--surface-2)", color: "var(--fg-muted)", cursor: "not-allowed" }) }}>
            <Plus size={14} /> Nouvelle session
          </button>
        </div>
      </div>
      {err && (
        <div role="status" style={{ padding: 14, background: "var(--surface)", color: "var(--fg)", border: "1px solid var(--border)", borderRadius: 8, marginBottom: 16 }}>
          <strong>{available === false ? "Atelier non activé" : "Atelier indisponible"}</strong><br />
          <span style={{ color: "var(--fg-muted)" }}>{err}</span>
          {available === false && <div id="atelier-off" style={{ marginTop: 6, fontSize: 12 }}>Un administrateur doit activer cette capacité côté serveur avant de créer une session.</div>}
        </div>
      )}
      {loading && <SkeletonList rows={3} />}
      {!loading && runs.length === 0 && !err && (
        <div style={{
          display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center",
          textAlign: "center", gap: 8, padding: "48px 16px", color: "var(--fg-muted)",
          border: "1px dashed var(--border)", borderRadius: 8,
        }}>
          <GraduationCap size={32} strokeWidth={1.5} />
          <div style={{ fontWeight: 600, color: "var(--fg)" }}>Aucune session pour l'instant</div>
          <div style={{ fontSize: 13 }}>Crée une nouvelle session pour lancer l'entraînement et l'évaluation.</div>
        </div>
      )}
      <ul style={{ listStyle: "none", padding: 0 }}>
        {runs.map((r) => (
          <li key={r.id} onClick={() => onOpen(r.id)}
              style={{ padding: 12, border: "1px solid var(--border)", borderRadius: 6, marginBottom: 8, cursor: "pointer" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>{r.name}</strong>
              <StatusBadge status={r.status} />
            </div>
            <div style={{ fontSize: 12, color: "var(--fg-muted)", marginTop: 4 }}>
              phase : <code>{r.phase}</code> · coût : <strong>${r.costUsd.toFixed(4)}</strong> · {new Date(r.createdAt).toLocaleString("fr-FR")}
            </div>
            <PhaseTimeline currentPhase={r.phase} status={r.status} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function NewRunWizard({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }): React.ReactElement {
  const [name, setName] = useState(`Session ${new Date().toISOString().slice(0, 16)}`);
  const [teachers, setTeachers] = useState("claude,codex,gemini");
  const [judges, setJudges] = useState("claude,gemini,kimi");
  const [nProblems, setNProblems] = useState(5);
  const [budgetUsd, setBudgetUsd] = useState(1);
  const [skipTraining, setSkipTraining] = useState(true);
  const [skipEval, setSkipEval] = useState(true);
  const [testMode, setTestMode] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async (): Promise<void> => {
    setErr(null);
    if (nProblems < 3) {
      setErr("Le nombre de problèmes doit être au minimum de 3.");
      return;
    }
    if (budgetUsd < 0.1) {
      setErr("Le budget doit être au minimum de 0,10 $. ");
      return;
    }
    setSubmitting(true);
    try {
      const res = await api<{ ok: boolean; run: ClassroomRunRow }>("POST", "/api/classroom/runs", {
        name,
        config: {
          teachers: teachers.split(",").map((s) => s.trim()).filter(Boolean),
          judges: judges.split(",").map((s) => s.trim()).filter(Boolean),
          nProblems,
          budgetUsd,
          skipTraining,
          skipEval,
          test: testMode,
        },
      });
      onCreated(res.run.id);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div style={{ maxWidth: 600 }}>
      <h1 className="view-title">Nouvelle session Classroom</h1>
      {err && <div style={{ padding: 12, background: "var(--danger)", color: "var(--primary-fg, #fff)", borderRadius: 4, marginBottom: 12 }}>{err}</div>}
      {/* Le formulaire était du HTML brut : <br/> en guise de mise en page et
          champs non stylés au milieu d'une app qui a ses propres classes
          (audit ticket unique 2026-08-10, P2 #33). On réutilise `.field`. */}
      <div className="field">
        <label htmlFor="classroom-name">Nom</label>
        <input id="classroom-name" value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="classroom-teachers">Professeurs (claude, codex, gemini, kimi, deepseek)</label>
        <input id="classroom-teachers" value={teachers} onChange={(e) => setTeachers(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="classroom-judges">Juges (claude, codex, gemini)</label>
        <input id="classroom-judges" value={judges} onChange={(e) => setJudges(e.target.value)} />
      </div>
      <div className="field--row">
        <div className="field">
          <label htmlFor="classroom-nproblems">Nb de problèmes</label>
          <input id="classroom-nproblems" type="number" min={3} value={nProblems}
                 onChange={(e) => setNProblems(parseInt(e.target.value, 10) || 3)} />
        </div>
        <div className="field">
          <label htmlFor="classroom-budget">Budget USD</label>
          <input id="classroom-budget" type="number" step="0.1" min={0.1} value={budgetUsd}
                 onChange={(e) => setBudgetUsd(parseFloat(e.target.value) || 0.1)} />
        </div>
      </div>
      <div style={{ margin: "12px 0" }}>
        <div className="field--check">
          <label>
            <input type="checkbox" checked={testMode} onChange={(e) => setTestMode(e.target.checked)} />
            Mode test (passe l'entraînement + l'évaluation, plafonne nProblems/budget)
          </label>
        </div>
        <div className="field--check">
          <label>
            <input type="checkbox" checked={skipTraining} onChange={(e) => setSkipTraining(e.target.checked)} disabled={testMode} />
            Ignorer l'entraînement (SFT + DPO)
          </label>
        </div>
        <div className="field--check">
          <label>
            <input type="checkbox" checked={skipEval} onChange={(e) => setSkipEval(e.target.checked)} disabled={testMode} />
            Ignorer l'évaluation
          </label>
        </div>
      </div>
      <div className="row-actions">
        <button className="btn btn--primary" onClick={submit} disabled={submitting}>
          {submitting ? "…" : "Lancer"}
        </button>
        <button className="btn" onClick={onCancel}>Annuler</button>
      </div>
    </div>
  );
}

function RunDetail({ runId, onBack }: { runId: string; onBack: () => void }): React.ReactElement {
  const [detail, setDetail] = useState<DetailPayload | null>(null);
  const [evals, setEvals] = useState<EvalPayload | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const refresh = (): void => {
    api<DetailPayload>("GET", `/api/classroom/runs/${runId}`)
      .then(setDetail)
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)));
    api<EvalPayload>("GET", `/api/classroom/runs/${runId}/eval`).then(setEvals).catch(() => { /* */ });
  };

  useEffect(() => {
    refresh();
    // Les logs persistés d'abord : sans ça, une session terminée affichait un
    // panneau vide (le WebSocket ne rejoue pas ce qui a été diffusé avant la
    // connexion), traceback d'échec compris.
    api<{ logs: Array<{ level: string; message: string; createdAt: string }> }>(
      "GET",
      `/api/classroom/runs/${runId}/logs`,
    )
      .then((r) => {
        const passe = (r.logs ?? []).map((l) => `[${l.createdAt}] ${l.message}`);
        // Préfixe, jamais remplace : sur un run actif, des lignes ont pu
        // arriver par le WebSocket avant que cette requête ne réponde.
        setLogs((prev) => [...passe, ...prev]);
      })
      .catch(() => { /* le direct prendra le relais */ });

    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${scheme}://${location.host}/ws/classroom/${runId}`);
    wsRef.current = ws;
    ws.onmessage = (ev): void => {
      try {
        const e = JSON.parse(String(ev.data)) as StreamEvent;
        if (e.kind === "log" && e.message) {
          setLogs((prev) => {
            const next = [...prev, `[${e.ts ?? ""}] ${e.message}`];
            return next.length > 500 ? next.slice(-500) : next;
          });
        } else if (e.kind === "phase.start" || e.kind === "phase.end" || e.kind === "status" || e.kind === "cost" || e.kind === "done") {
          // refresh on state transitions
          refresh();
        }
      } catch { /* ignore frame */ }
    };
    ws.onerror = () => { /* */ };
    return () => { try { ws.close(); } catch { /* */ } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId]);

  const cancel = async (): Promise<void> => {
    try { await api("POST", `/api/classroom/runs/${runId}/cancel`); refresh(); } catch { /* */ }
  };

  if (err) return <div style={{ padding: 16, background: "var(--danger)", color: "var(--primary-fg, #fff)" }}>Erreur : {err}</div>;
  if (!detail) return <div>Chargement…</div>;
  const { run, counts } = detail;
  return (
    <div>
      <button onClick={onBack} style={{ marginBottom: 16 }}>← Retour</button>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 className="view-title">{run.name}</h1>
        <StatusBadge status={run.status} />
      </div>
      <div style={{ marginTop: 8, fontSize: 13, color: "var(--fg-muted)" }}>
        id : <code>{run.id}</code> · coût : <strong>${run.costUsd.toFixed(4)}</strong> · phase : <code>{run.phase}</code>
      </div>
      {run.error && (
        <div style={{ padding: 12, background: "var(--danger)", color: "var(--primary-fg, #fff)", borderRadius: 4, marginTop: 8 }}>
          Erreur : {run.error}
        </div>
      )}
      <PhaseTimeline currentPhase={run.phase} status={run.status} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 8, marginTop: 16 }}>
        {Object.entries(counts).map(([k, v]) => (
          <div key={k} style={{ padding: 8, border: "1px solid var(--border)", borderRadius: 4 }}>
            <div style={{ fontSize: 11, color: "var(--fg-muted)", textTransform: "uppercase" }}>{k}</div>
            <div style={{ fontSize: 18, fontWeight: 600 }}>{v}</div>
          </div>
        ))}
      </div>
      {evals && evals.evals.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <h3>Évaluation comparative</h3>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", padding: 6, borderBottom: "1px solid var(--border)" }}>Configuration</th>
                <th style={{ textAlign: "right", padding: 6, borderBottom: "1px solid var(--border)" }}>Note</th>
                <th style={{ textAlign: "right", padding: 6, borderBottom: "1px solid var(--border)" }}>Bat la baseline</th>
              </tr>
            </thead>
            <tbody>
              {evals.evals.map((e) => (
                <tr key={e.id}>
                  <td style={{ padding: 6 }}><code>{e.setup}</code></td>
                  <td style={{ padding: 6, textAlign: "right" }}>{e.rating?.toFixed(2) ?? "—"}</td>
                  <td style={{ padding: 6, textAlign: "right" }}>{e.beatsBaseline === null ? "—" : e.beatsBaseline ? <Check size={14} style={{ color: "var(--success)", verticalAlign: "middle" }} aria-label="oui" /> : <X size={14} style={{ color: "var(--danger)", verticalAlign: "middle" }} aria-label="non" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ marginTop: 16 }}>
        <h3>Logs en direct</h3>
        <pre style={{
          height: 240, overflow: "auto", padding: 8, background: "var(--surface)", color: "var(--fg-muted)",
          fontSize: 11, fontFamily: "monospace", borderRadius: 4, border: "1px solid var(--border)",
        }}>{logs.join("\n")}</pre>
      </div>
      {/* Interrompt un run en cours : icône + libellé (P3 #47). */}
      {(run.status === "running" || run.status === "pending") && (
        <button onClick={cancel}
                style={{ marginTop: 16, padding: "8px 16px", background: "var(--danger)", color: "#fff", border: "none", borderRadius: 4, display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Ban size={14} aria-hidden="true" /> Annuler la session
        </button>
      )}
    </div>
  );
}

export function ClassroomPanel(): React.ReactElement {
  const [view, setView] = useState<{ kind: "list" } | { kind: "new" } | { kind: "detail"; id: string }>({ kind: "list" });
  return (
    <div style={{
      maxWidth: 980, margin: "0 auto", padding: 20, color: "var(--fg)",
      background: "var(--bg)", minHeight: "100vh",
    }}>
      {view.kind === "list" && (
        <RunsList
          onOpen={(id) => setView({ kind: "detail", id })}
          onNew={() => setView({ kind: "new" })}
        />
      )}
      {view.kind === "new" && (
        <NewRunWizard
          onCreated={(id) => setView({ kind: "detail", id })}
          onCancel={() => setView({ kind: "list" })}
        />
      )}
      {view.kind === "detail" && (
        <RunDetail runId={view.id} onBack={() => setView({ kind: "list" })} />
      )}
    </div>
  );
}
