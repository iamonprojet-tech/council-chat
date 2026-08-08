import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  GraduationCap,
  Plus,
  RefreshCw,
  Square,
  X,
} from "lucide-react";

interface ClassroomRunRow {
  id: string;
  name: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  phase: string;
  config?: {
    teachers?: string[];
    judges?: string[];
    maxCalls?: number;
    nProblems?: number;
  };
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  error: string | null;
}

interface ConnectorOption {
  id: string;
  displayName: string;
  kind: string;
  streaming: boolean;
  available?: boolean;
  detail?: string;
}

interface DetailPayload {
  ok: true;
  run: ClassroomRunRow;
  counts: Record<"problems" | "responses" | "judgments" | "datasets" | "adapters" | "evals", number>;
  datasets: Array<{ id: string; kind: string; path: string; nRows: number }>;
  adapters: Array<{ id: string; stage: string; status: string; podPath: string }>;
}

interface EvalPayload {
  ok: true;
  runId: string;
  evals: Array<{
    id: string;
    setup: string;
    rating: number | null;
    beatsBaseline: boolean | null;
  }>;
}

interface StreamEvent {
  kind: "status" | "phase.start" | "phase.end" | "log" | "cost" | "done";
  runId: string;
  status?: ClassroomRunRow["status"];
  phase?: string;
  level?: "info" | "warn" | "error";
  message?: string;
  ts?: string;
}

const PHASES = ["extract", "teachers", "judge", "filter", "train_sft", "train_dpo", "eval", "done"] as const;

async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    let message = "";
    try {
      const payload = await response.json() as { error?: string };
      message = payload.error ?? "";
    } catch {
      message = await response.text().catch(() => "");
    }
    throw new Error(message || `HTTP ${response.status}`);
  }
  return await response.json() as T;
}

function StatusBadge({ status }: { status: ClassroomRunRow["status"] }): React.ReactElement {
  const label = status === "completed" ? "Terminé"
    : status === "running" ? "En cours"
    : status === "failed" ? "Échec"
    : status === "cancelled" ? "Annulé"
    : "En attente";
  return <span className={`classroom-status classroom-status--${status}`}>{label}</span>;
}

function PhaseTimeline({ currentPhase, status }: { currentPhase: string; status: string }): React.ReactElement {
  const currentIndex = PHASES.indexOf(currentPhase as typeof PHASES[number]);
  return (
    <div className="classroom-timeline" aria-label="Progression de la session">
      {PHASES.map((phase, index) => {
        const done = index < currentIndex || status === "completed";
        const active = index === currentIndex && status === "running";
        return (
          <span
            key={phase}
            className={`classroom-phase${done ? " is-done" : ""}${active ? " is-active" : ""}`}
            title={phase}
          >
            {phase}
          </span>
        );
      })}
    </div>
  );
}

function EmptyState({ onNew }: { onNew: () => void }): React.ReactElement {
  return (
    <div className="classroom-empty">
      <GraduationCap size={34} strokeWidth={1.5} />
      <strong>Aucune session d’apprentissage</strong>
      <span>
        Boby peut faire travailler les CLI déjà liés à tes abonnements comme professeurs et juges,
        puis fabriquer un dataset candidat sans API facturée au token.
      </span>
      <button type="button" className="classroom-primary" onClick={onNew}>
        <Plus size={15} /> Créer la première session
      </button>
    </div>
  );
}

function RunsList({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: () => void }): React.ReactElement {
  const [runs, setRuns] = useState<ClassroomRunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = (): void => {
    setLoading(true);
    void api<{ ok: boolean; runs: ClassroomRunRow[] }>("GET", "/api/classroom/runs")
      .then((payload) => {
        setRuns(payload.runs);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  };

  useEffect(refresh, []);

  return (
    <section className="classroom-shell">
      <header className="classroom-header">
        <div>
          <p className="classroom-eyebrow">Salle de classe</p>
          <h2>Apprendre avec les abonnements déjà connectés</h2>
          <p>
            Extraction locale, professeurs CLI, deux juges indépendants, filtrage,
            puis jeux SFT et préférence auditable.
          </p>
        </div>
        <div className="classroom-actions">
          <button type="button" onClick={refresh} disabled={loading}>
            <RefreshCw size={15} /> Actualiser
          </button>
          <button type="button" className="classroom-primary" onClick={onNew}>
            <Plus size={15} /> Nouvelle session
          </button>
        </div>
      </header>

      {error && (
        <div className="classroom-error">
          <strong>Salle indisponible.</strong> {error}
          <br />Vérifie que <code>BOBY_CLASSROOM_ENABLED</code> n’est pas positionné à <code>0</code>.
        </div>
      )}
      {loading && <div className="classroom-loading">Chargement des sessions…</div>}
      {!loading && runs.length === 0 && !error && <EmptyState onNew={onNew} />}

      <div className="classroom-run-list">
        {runs.map((run) => (
          <button key={run.id} type="button" className="classroom-run" onClick={() => onOpen(run.id)}>
            <div className="classroom-run-heading">
              <div>
                <strong>{run.name}</strong>
                <span>
                  {run.config?.nProblems ?? "?"} problèmes · plafond {run.config?.maxCalls ?? "?"} appels · {new Date(run.createdAt).toLocaleString("fr-FR")}
                </span>
              </div>
              <StatusBadge status={run.status} />
            </div>
            <PhaseTimeline currentPhase={run.phase} status={run.status} />
          </button>
        ))}
      </div>
    </section>
  );
}

function ConnectorSelector({
  title,
  connectors,
  selected,
  blocked,
  onToggle,
}: {
  title: string;
  connectors: ConnectorOption[];
  selected: Set<string>;
  blocked: Set<string>;
  onToggle: (id: string) => void;
}): React.ReactElement {
  return (
    <fieldset className="classroom-connectors">
      <legend>{title}</legend>
      {connectors.length === 0 ? (
        <p>Aucun CLI d’abonnement détecté.</p>
      ) : connectors.map((connector) => {
        const disabled = connector.available === false || blocked.has(connector.id);
        return (
          <label
            key={connector.id}
            className={`${selected.has(connector.id) ? "is-selected" : ""}${disabled ? " is-disabled" : ""}`}
            title={connector.detail}
          >
            <input
              type="checkbox"
              checked={selected.has(connector.id)}
              disabled={disabled}
              onChange={() => onToggle(connector.id)}
            />
            <span>
              <strong>{connector.displayName}</strong>
              <small>
                {connector.id} · {connector.available === false ? "indisponible" : connector.kind}
              </small>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function toggleSet(current: Set<string>, id: string): Set<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function NewRunWizard({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }): React.ReactElement {
  const [connectors, setConnectors] = useState<ConnectorOption[]>([]);
  const [teachers, setTeachers] = useState<Set<string>>(new Set());
  const [judges, setJudges] = useState<Set<string>>(new Set());
  const [name, setName] = useState(`Session ${new Date().toLocaleDateString("fr-FR")}`);
  const [nProblems, setNProblems] = useState(3);
  const [maxCalls, setMaxCalls] = useState(9);
  const [testMode, setTestMode] = useState(true);
  const [skipTraining, setSkipTraining] = useState(true);
  const [skipEval, setSkipEval] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<{ ok: boolean; connectors: ConnectorOption[] }>("GET", "/api/classroom/connectors")
      .then((payload) => {
        setConnectors(payload.connectors);
        const availableIds = payload.connectors
          .filter((connector) => connector.available !== false)
          .map((connector) => connector.id);
        setTeachers(new Set(availableIds.length >= 3 ? [availableIds[0]!] : availableIds.slice(0, 1)));
        setJudges(new Set(availableIds.length >= 3 ? availableIds.slice(1, 3) : []));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const minimumCalls = useMemo(
    () => nProblems * (teachers.size + judges.size),
    [nProblems, teachers, judges],
  );

  useEffect(() => {
    setMaxCalls((current) => Math.max(current, minimumCalls));
  }, [minimumCalls]);

  const submit = async (): Promise<void> => {
    if (teachers.size === 0 || judges.size < 2) {
      setError("Choisis au moins un professeur et deux juges indépendants.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payload = await api<{ ok: boolean; run: ClassroomRunRow }>("POST", "/api/classroom/runs", {
        name,
        config: {
          teachers: [...teachers],
          judges: [...judges],
          nProblems,
          maxCalls,
          skipTraining,
          skipEval,
          test: testMode,
        },
      });
      onCreated(payload.run.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSubmitting(false);
    }
  };

  const availableCount = connectors.filter((connector) => connector.available !== false).length;

  return (
    <section className="classroom-shell classroom-wizard">
      <button type="button" className="classroom-back" onClick={onCancel}>
        <ArrowLeft size={15} /> Retour
      </button>
      <header className="classroom-header">
        <div>
          <p className="classroom-eyebrow">Nouvelle session</p>
          <h2>Configurer les professeurs et le jury</h2>
          <p>
            Un connecteur ne peut pas enseigner et juger la même session. Deux juges distincts
            sont obligatoires. Le plafond d’appels ne peut jamais être dépassé automatiquement.
          </p>
        </div>
      </header>

      {error && <div className="classroom-error">{error}</div>}
      {availableCount < 3 && (
        <div className="classroom-error">
          Trois CLI opérationnels minimum sont nécessaires : un professeur et deux juges indépendants.
        </div>
      )}

      <label className="classroom-field">
        <span>Nom</span>
        <input value={name} onChange={(event) => setName(event.target.value)} />
      </label>

      <div className="classroom-selector-grid">
        <ConnectorSelector
          title="Professeurs"
          connectors={connectors}
          selected={teachers}
          blocked={judges}
          onToggle={(id) => setTeachers((current) => toggleSet(current, id))}
        />
        <ConnectorSelector
          title="Juges indépendants — minimum 2"
          connectors={connectors}
          selected={judges}
          blocked={teachers}
          onToggle={(id) => setJudges((current) => toggleSet(current, id))}
        />
      </div>

      <div className="classroom-number-grid">
        <label className="classroom-field">
          <span>Problèmes</span>
          <input
            type="number"
            min={3}
            max={100}
            value={nProblems}
            onChange={(event) => setNProblems(Math.max(3, Number.parseInt(event.target.value, 10) || 3))}
          />
        </label>
        <label className="classroom-field">
          <span>Plafond d’appels</span>
          <input
            type="number"
            min={minimumCalls}
            max={500}
            value={maxCalls}
            onChange={(event) => setMaxCalls(Math.max(minimumCalls, Number.parseInt(event.target.value, 10) || minimumCalls))}
          />
          <small>Minimum calculé : {minimumCalls}. Aucun achat ni dépassement automatique.</small>
        </label>
      </div>

      <div className="classroom-options">
        <label>
          <input type="checkbox" checked={testMode} onChange={(event) => setTestMode(event.target.checked)} />
          Mode canari : 3 problèmes maximum, sans entraînement ni évaluation
        </label>
        <label>
          <input
            type="checkbox"
            checked={skipTraining || testMode}
            disabled={testMode}
            onChange={(event) => setSkipTraining(event.target.checked)}
          />
          Produire uniquement les datasets, sans SFT/DPO GPU
        </label>
        <label>
          <input
            type="checkbox"
            checked={skipEval || testMode}
            disabled={testMode}
            onChange={(event) => setSkipEval(event.target.checked)}
          />
          Ne pas lancer l’évaluation locale
        </label>
      </div>

      <div className="classroom-summary">
        <strong>{teachers.size}</strong> professeur(s) · <strong>{judges.size}</strong> juges indépendants · jusqu’à <strong>{maxCalls}</strong> appels
      </div>
      <div className="classroom-actions">
        <button type="button" onClick={onCancel}>Annuler</button>
        <button
          type="button"
          className="classroom-primary"
          disabled={submitting || availableCount < 3 || teachers.size === 0 || judges.size < 2}
          onClick={() => void submit()}
        >
          {submitting ? "Démarrage…" : "Lancer la session"}
        </button>
      </div>
    </section>
  );
}

function RunDetail({ runId, onBack }: { runId: string; onBack: () => void }): React.ReactElement {
  const [detail, setDetail] = useState<DetailPayload | null>(null);
  const [evals, setEvals] = useState<EvalPayload | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const socketRef = useRef<WebSocket | null>(null);

  const refresh = (): void => {
    void api<DetailPayload>("GET", `/api/classroom/runs/${runId}`)
      .then((payload) => {
        setDetail(payload);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    void api<EvalPayload>("GET", `/api/classroom/runs/${runId}/eval`).then(setEvals).catch(() => undefined);
  };

  useEffect(() => {
    refresh();
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}/ws/classroom/${runId}`);
    socketRef.current = socket;
    socket.onmessage = (frame): void => {
      try {
        const event = JSON.parse(String(frame.data)) as StreamEvent;
        if (event.kind === "log" && event.message) {
          setLogs((current) => [...current, `[${event.ts ?? ""}] ${event.message}`].slice(-500));
        } else {
          refresh();
        }
      } catch {
        // Un frame inconnu ne casse pas le suivi.
      }
    };
    return () => {
      try { socket.close(); } catch { /* déjà fermé */ }
    };
  }, [runId]);

  const cancel = async (): Promise<void> => {
    try {
      await api("POST", `/api/classroom/runs/${runId}/cancel`);
      refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <section className="classroom-shell">
      <button type="button" className="classroom-back" onClick={onBack}>
        <ArrowLeft size={15} /> Toutes les sessions
      </button>
      {error && <div className="classroom-error">{error}</div>}
      {!detail ? <div className="classroom-loading">Chargement…</div> : (
        <>
          <header className="classroom-header">
            <div>
              <p className="classroom-eyebrow">Session</p>
              <h2>{detail.run.name}</h2>
              <p>
                Professeurs : {detail.run.config?.teachers?.join(", ") || "inconnus"} · juges : {detail.run.config?.judges?.join(", ") || "inconnus"}
              </p>
            </div>
            <div className="classroom-actions">
              <StatusBadge status={detail.run.status} />
              {(detail.run.status === "running" || detail.run.status === "pending") && (
                <button type="button" onClick={() => void cancel()}><Square size={14} /> Arrêter</button>
              )}
            </div>
          </header>
          <PhaseTimeline currentPhase={detail.run.phase} status={detail.run.status} />

          <div className="classroom-metrics">
            {Object.entries(detail.counts).map(([key, value]) => (
              <div key={key}><strong>{value}</strong><span>{key}</span></div>
            ))}
          </div>

          {detail.run.error && <div className="classroom-error">{detail.run.error}</div>}
          <div className="classroom-detail-grid">
            <article>
              <h3>Journal</h3>
              <pre className="classroom-log">{logs.length ? logs.join("\n") : "En attente d’événements…"}</pre>
            </article>
            <article>
              <h3>Artefacts</h3>
              {detail.datasets.length === 0 ? <p>Aucun dataset enregistré.</p> : (
                <ul className="classroom-artifacts">
                  {detail.datasets.map((dataset) => (
                    <li key={dataset.id}>
                      <strong>{dataset.kind.toUpperCase()}</strong>
                      <span>{dataset.nRows} lignes</span>
                      <code>{dataset.path}</code>
                    </li>
                  ))}
                </ul>
              )}
              {evals && evals.evals.length > 0 && (
                <>
                  <h3>Évaluations</h3>
                  <ul className="classroom-evals">
                    {evals.evals.map((evaluation) => (
                      <li key={evaluation.id}>
                        {evaluation.beatsBaseline ? <Check size={14} /> : <X size={14} />}
                        <span>{evaluation.setup}</span>
                        <strong>{evaluation.rating ?? "—"}</strong>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </article>
          </div>
        </>
      )}
    </section>
  );
}

export function ClassroomPanel(): React.ReactElement {
  const [view, setView] = useState<"list" | "new" | "detail">("list");
  const [runId, setRunId] = useState<string | null>(null);

  if (view === "new") {
    return (
      <NewRunWizard
        onCancel={() => setView("list")}
        onCreated={(id) => {
          setRunId(id);
          setView("detail");
        }}
      />
    );
  }
  if (view === "detail" && runId) {
    return <RunDetail runId={runId} onBack={() => setView("list")} />;
  }
  return (
    <RunsList
      onNew={() => setView("new")}
      onOpen={(id) => {
        setRunId(id);
        setView("detail");
      }}
    />
  );
}

export default ClassroomPanel;
