import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
  available: boolean;
  detail?: string;
}

interface DetailPayload {
  ok: true;
  run: ClassroomRunRow;
  counts: {
    problems: number;
    responses: number;
    judgments: number;
    datasets: number;
    adapters: number;
    evals: number;
  };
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
  kind: "status" | "phase.start" | "phase.end" | "log" | "done";
  runId: string;
  status?: ClassroomRunRow["status"];
  phase?: string;
  level?: "info" | "warn" | "error";
  message?: string;
  ts?: string;
}

const PHASES = [
  "extract",
  "teachers",
  "judge",
  "filter",
  "train_sft",
  "train_dpo",
  "eval",
  "done",
] as const;

const MIN_INDEPENDENT_JUDGES = 2;
const MAX_PROBLEMS = 100;
const MAX_CALLS = 500;
const TEST_MAX_CALLS = 30;

async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  let payload: unknown = {};
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = raw;
    }
  }
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "error" in payload
        ? String((payload as { error?: unknown }).error ?? `HTTP ${response.status}`)
        : typeof payload === "string" && payload
          ? payload
          : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

function StatusBadge({ status }: { status: ClassroomRunRow["status"] }): React.ReactElement {
  const label =
    status === "completed" ? "Terminé" :
    status === "running" ? "En cours" :
    status === "failed" ? "Échec" :
    status === "cancelled" ? "Annulé" : "En attente";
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
        Boby peut faire travailler ses CLI d’abonnement comme professeurs et juges,
        puis fabriquer des jeux SFT et préférence vérifiés sans API facturée au token.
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

  const refresh = useCallback((): void => {
    setLoading(true);
    void api<{ ok: boolean; runs: ClassroomRunRow[] }>("GET", "/api/classroom/runs")
      .then((payload) => {
        setRuns(payload.runs);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(refresh, [refresh]);

  return (
    <section className="classroom-shell">
      <header className="classroom-header">
        <div>
          <p className="classroom-eyebrow">Salle de classe</p>
          <h2>Apprendre à partir des abonnements déjà connectés</h2>
          <p>
            Les professeurs proposent, au moins deux juges indépendants classent les
            réponses anonymisées, puis Boby ne conserve que les exemples suffisamment validés.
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
  onToggle,
}: {
  title: string;
  connectors: ConnectorOption[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
}): React.ReactElement {
  return (
    <fieldset className="classroom-connectors">
      <legend>{title}</legend>
      {connectors.length === 0 ? (
        <p>Aucun connecteur configuré.</p>
      ) : connectors.map((connector) => (
        <label
          key={connector.id}
          className={`${selected.has(connector.id) ? "is-selected" : ""}${connector.available ? "" : " is-unavailable"}`}
          title={connector.detail}
        >
          <input
            type="checkbox"
            checked={selected.has(connector.id)}
            disabled={!connector.available}
            onChange={() => onToggle(connector.id)}
          />
          <span>
            <strong>{connector.displayName}</strong>
            <small>
              {connector.id} · {connector.available ? "opérationnel" : connector.detail || "indisponible"}
            </small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function toggled(current: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(current);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function defaultRoles(connectors: readonly ConnectorOption[]): {
  teachers: Set<string>;
  judges: Set<string>;
} {
  const ids = connectors.filter((connector) => connector.available).map((connector) => connector.id);
  if (ids.length >= 4) {
    return { teachers: new Set(ids.slice(0, 2)), judges: new Set(ids.slice(2, 4)) };
  }
  if (ids.length === 3) {
    return { teachers: new Set(ids.slice(0, 1)), judges: new Set(ids.slice(1, 3)) };
  }
  return { teachers: new Set(ids.slice(0, 1)), judges: new Set(ids.slice(1)) };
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
        const defaults = defaultRoles(payload.connectors);
        setTeachers(defaults.teachers);
        setJudges(defaults.judges);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const effectiveProblems = testMode ? Math.min(nProblems, 3) : nProblems;
  const minimumCalls = useMemo(
    () => effectiveProblems * (teachers.size + judges.size),
    [effectiveProblems, teachers.size, judges.size],
  );
  const maximumCalls = testMode ? TEST_MAX_CALLS : MAX_CALLS;
  const availableCount = connectors.filter((connector) => connector.available).length;
  const overlap = [...teachers].filter((id) => judges.has(id));

  useEffect(() => {
    setMaxCalls((current) => Math.min(maximumCalls, Math.max(current, minimumCalls)));
  }, [maximumCalls, minimumCalls]);

  const configurationError = useMemo(() => {
    if (availableCount < 3) return "Il faut au moins trois CLI opérationnels : un professeur et deux juges indépendants.";
    if (teachers.size === 0) return "Choisis au moins un professeur.";
    if (judges.size < MIN_INDEPENDENT_JUDGES) return `Choisis au moins ${MIN_INDEPENDENT_JUDGES} juges indépendants.`;
    if (overlap.length > 0) return "Une même IA ne peut pas être professeur et juge dans la même session.";
    if (minimumCalls > maximumCalls) return `Ce cursus demande ${minimumCalls} appels, au-dessus du plafond ${maximumCalls}.`;
    if (maxCalls < minimumCalls || maxCalls > maximumCalls) return `Le plafond doit être compris entre ${minimumCalls} et ${maximumCalls}.`;
    return null;
  }, [availableCount, judges.size, maxCalls, maximumCalls, minimumCalls, overlap.length, teachers.size]);

  const toggleTeacher = (id: string): void => {
    const adding = !teachers.has(id);
    setTeachers((current) => toggled(current, id));
    if (adding) setJudges((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };

  const toggleJudge = (id: string): void => {
    const adding = !judges.has(id);
    setJudges((current) => toggled(current, id));
    if (adding) setTeachers((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  };

  const submit = async (): Promise<void> => {
    if (configurationError) {
      setError(configurationError);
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
          nProblems: effectiveProblems,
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
            Les rôles sont exclusifs. Chaque invocation consomme le quota de
            l’abonnement correspondant et le plafond est strict.
          </p>
        </div>
      </header>

      {error && <div className="classroom-error">{error}</div>}
      {configurationError && !error && <div className="classroom-error">{configurationError}</div>}
      <label className="classroom-field">
        <span>Nom</span>
        <input value={name} onChange={(event) => setName(event.target.value)} />
      </label>

      <div className="classroom-selector-grid">
        <ConnectorSelector title="Professeurs" connectors={connectors} selected={teachers} onToggle={toggleTeacher} />
        <ConnectorSelector title="Juges indépendants" connectors={connectors} selected={judges} onToggle={toggleJudge} />
      </div>

      <div className="classroom-number-grid">
        <label className="classroom-field">
          <span>Problèmes</span>
          <input
            type="number"
            min={3}
            max={testMode ? 3 : MAX_PROBLEMS}
            value={effectiveProblems}
            disabled={testMode}
            onChange={(event) => setNProblems(Math.min(MAX_PROBLEMS, Math.max(3, Number.parseInt(event.target.value, 10) || 3)))}
          />
        </label>
        <label className="classroom-field">
          <span>Plafond d’appels</span>
          <input
            type="number"
            min={minimumCalls}
            max={maximumCalls}
            value={maxCalls}
            onChange={(event) => setMaxCalls(Number.parseInt(event.target.value, 10) || minimumCalls)}
          />
          <small>Minimum calculé : {minimumCalls}. Aucun dépassement automatique.</small>
        </label>
      </div>

      <div className="classroom-options">
        <label>
          <input type="checkbox" checked={testMode} onChange={(event) => setTestMode(event.target.checked)} />
          Mode canari : 3 problèmes, 30 appels maximum, sans entraînement ni évaluation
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
        <strong>{teachers.size}</strong> professeur(s) · <strong>{judges.size}</strong> juge(s) · jusqu’à <strong>{maxCalls}</strong> appels
      </div>
      <div className="classroom-actions">
        <button type="button" onClick={onCancel}>Annuler</button>
        <button
          type="button"
          className="classroom-primary"
          disabled={submitting || Boolean(configurationError)}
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

  const refresh = useCallback((): void => {
    void api<DetailPayload>("GET", `/api/classroom/runs/${runId}`)
      .then((payload) => {
        setDetail(payload);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    void api<EvalPayload>("GET", `/api/classroom/runs/${runId}/eval`).then(setEvals).catch(() => undefined);
  }, [runId]);

  useEffect(() => {
    refresh();
    const poll = window.setInterval(refresh, 12_000);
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
        // Frame inconnu : ne casse pas l’écran.
      }
    };
    socket.onerror = (): void => {
      setError((current) => current ?? "Flux temps réel interrompu ; le suivi continue par interrogation périodique.");
    };
    return () => {
      window.clearInterval(poll);
      try { socket.close(); } catch { /* déjà fermé */ }
      socketRef.current = null;
    };
  }, [refresh, runId]);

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
                {detail.run.config?.teachers?.join(", ") || "professeurs inconnus"} → jury {detail.run.config?.judges?.join(", ") || "inconnu"}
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

export function WorkspaceClassroom(): React.ReactElement {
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

export default WorkspaceClassroom;
