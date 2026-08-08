import React, {
  useCallback,
  useEffect,
  useMemo,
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

interface ClassroomRun {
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
  createdAt: string;
  error: string | null;
}

interface ClassroomConnector {
  id: string;
  displayName: string;
  kind: string;
  available: boolean;
  detail?: string;
}

interface ClassroomDetail {
  ok: true;
  run: ClassroomRun;
  counts: Record<string, number>;
  datasets: Array<{ id: string; kind: string; path: string; nRows: number }>;
  adapters: Array<{ id: string; stage: string; status: string; podPath: string }>;
}

interface ClassroomEval {
  id: string;
  setup: string;
  rating: number | null;
  beatsBaseline: boolean | null;
}

interface StreamEvent {
  kind: "status" | "phase.start" | "phase.end" | "log" | "done";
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

const MIN_JUDGES = 2;
const TEST_MAX_CALLS = 30;
const MAX_CALLS = 500;

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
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
    const error = payload && typeof payload === "object" && "error" in payload
      ? String((payload as { error?: unknown }).error ?? `HTTP ${response.status}`)
      : typeof payload === "string" && payload
        ? payload
        : `HTTP ${response.status}`;
    throw new Error(error);
  }
  return payload as T;
}

function Status({ value }: { value: ClassroomRun["status"] }): React.ReactElement {
  const label =
    value === "completed" ? "Terminé" :
    value === "running" ? "En cours" :
    value === "failed" ? "Échec" :
    value === "cancelled" ? "Annulé" : "En attente";
  return <span className={`classroom-status classroom-status--${value}`}>{label}</span>;
}

function Timeline({ phase, status }: { phase: string; status: ClassroomRun["status"] }): React.ReactElement {
  const current = PHASES.indexOf(phase as typeof PHASES[number]);
  return (
    <div className="classroom-timeline" aria-label="Progression">
      {PHASES.map((item, index) => (
        <span
          key={item}
          className={`classroom-phase${index < current || status === "completed" ? " is-done" : ""}${index === current && status === "running" ? " is-active" : ""}`}
        >
          {item}
        </span>
      ))}
    </div>
  );
}

function RunsView({ onNew, onOpen }: { onNew: () => void; onOpen: (id: string) => void }): React.ReactElement {
  const [runs, setRuns] = useState<ClassroomRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback((): void => {
    setLoading(true);
    void request<{ ok: true; runs: ClassroomRun[] }>("GET", "/api/classroom/runs")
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
          <h2>Créer des données avec les abonnements connectés</h2>
          <p>
            Les professeurs répondent, deux juges indépendants classent les réponses
            anonymisées, puis Boby ne conserve que les exemples suffisamment validés.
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

      {error && <div className="classroom-error">{error}</div>}
      {loading && <div className="classroom-loading">Chargement…</div>}
      {!loading && runs.length === 0 && !error && (
        <div className="classroom-empty">
          <GraduationCap size={34} strokeWidth={1.5} />
          <strong>Aucune session</strong>
          <span>Aucune clé API n’est utilisée : seuls les CLI et modèles locaux disponibles sont proposés.</span>
          <button type="button" className="classroom-primary" onClick={onNew}>
            <Plus size={15} /> Créer la première session
          </button>
        </div>
      )}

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
              <Status value={run.status} />
            </div>
            <Timeline phase={run.phase} status={run.status} />
          </button>
        ))}
      </div>
    </section>
  );
}

function RoleSelector({
  title,
  connectors,
  selected,
  onToggle,
}: {
  title: string;
  connectors: ClassroomConnector[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
}): React.ReactElement {
  return (
    <fieldset className="classroom-connectors">
      <legend>{title}</legend>
      {connectors.map((connector) => (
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
            <small>{connector.available ? `${connector.id} · opérationnel` : connector.detail || "indisponible"}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function defaultRoles(connectors: ClassroomConnector[]): { teachers: Set<string>; judges: Set<string> } {
  const ids = connectors.filter((connector) => connector.available).map((connector) => connector.id);
  if (ids.length >= 4) return { teachers: new Set(ids.slice(0, 2)), judges: new Set(ids.slice(2, 4)) };
  if (ids.length === 3) return { teachers: new Set(ids.slice(0, 1)), judges: new Set(ids.slice(1, 3)) };
  return { teachers: new Set(ids.slice(0, 1)), judges: new Set(ids.slice(1)) };
}

function NewRunView({ onCancel, onCreated }: { onCancel: () => void; onCreated: (id: string) => void }): React.ReactElement {
  const [connectors, setConnectors] = useState<ClassroomConnector[]>([]);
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
    void request<{ ok: true; connectors: ClassroomConnector[] }>("GET", "/api/classroom/connectors")
      .then((payload) => {
        setConnectors(payload.connectors);
        const roles = defaultRoles(payload.connectors);
        setTeachers(roles.teachers);
        setJudges(roles.judges);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const effectiveProblems = testMode ? 3 : nProblems;
  const minimumCalls = effectiveProblems * (teachers.size + judges.size);
  const maximumCalls = testMode ? TEST_MAX_CALLS : MAX_CALLS;
  const availableCount = connectors.filter((connector) => connector.available).length;
  const overlap = [...teachers].some((id) => judges.has(id));

  useEffect(() => {
    setMaxCalls((current) => Math.min(maximumCalls, Math.max(current, minimumCalls)));
  }, [maximumCalls, minimumCalls]);

  const validationError = useMemo(() => {
    if (availableCount < 3) return "Trois CLI opérationnels minimum sont nécessaires : un professeur et deux juges.";
    if (teachers.size === 0) return "Choisis au moins un professeur.";
    if (judges.size < MIN_JUDGES) return `Choisis au moins ${MIN_JUDGES} juges indépendants.`;
    if (overlap) return "Une IA ne peut pas être professeur et juge dans la même session.";
    if (minimumCalls > maximumCalls) return `La configuration demande ${minimumCalls} appels, au-dessus du plafond ${maximumCalls}.`;
    if (maxCalls < minimumCalls || maxCalls > maximumCalls) return `Le plafond doit être compris entre ${minimumCalls} et ${maximumCalls}.`;
    return null;
  }, [availableCount, judges.size, maxCalls, maximumCalls, minimumCalls, overlap, teachers.size]);

  const toggleTeacher = (id: string): void => {
    const next = new Set(teachers);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setTeachers(next);
    if (next.has(id)) {
      const other = new Set(judges);
      other.delete(id);
      setJudges(other);
    }
  };

  const toggleJudge = (id: string): void => {
    const next = new Set(judges);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setJudges(next);
    if (next.has(id)) {
      const other = new Set(teachers);
      other.delete(id);
      setTeachers(other);
    }
  };

  const submit = async (): Promise<void> => {
    if (validationError) {
      setError(validationError);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payload = await request<{ ok: true; run: ClassroomRun }>("POST", "/api/classroom/runs", {
        name,
        config: {
          teachers: [...teachers],
          judges: [...judges],
          nProblems: effectiveProblems,
          maxCalls,
          test: testMode,
          skipTraining,
          skipEval,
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
          <h2>Professeurs, jury et plafond d’appels</h2>
          <p>Les rôles sont exclusifs et aucun dépassement de quota n’est automatique.</p>
        </div>
      </header>

      {error && <div className="classroom-error">{error}</div>}
      {validationError && !error && <div className="classroom-error">{validationError}</div>}

      <label className="classroom-field">
        <span>Nom</span>
        <input value={name} onChange={(event) => setName(event.target.value)} />
      </label>

      <div className="classroom-selector-grid">
        <RoleSelector title="Professeurs" connectors={connectors} selected={teachers} onToggle={toggleTeacher} />
        <RoleSelector title="Juges indépendants" connectors={connectors} selected={judges} onToggle={toggleJudge} />
      </div>

      <div className="classroom-number-grid">
        <label className="classroom-field">
          <span>Problèmes</span>
          <input
            type="number"
            min={3}
            max={testMode ? 3 : 100}
            value={effectiveProblems}
            disabled={testMode}
            onChange={(event) => setNProblems(Math.min(100, Math.max(3, Number.parseInt(event.target.value, 10) || 3)))}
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
          <small>Minimum calculé : {minimumCalls}.</small>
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
          Produire seulement les datasets, sans SFT/DPO GPU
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
        <strong>{teachers.size}</strong> professeur(s) · <strong>{judges.size}</strong> juge(s) · plafond <strong>{maxCalls}</strong> appels
      </div>
      <div className="classroom-actions">
        <button type="button" onClick={onCancel}>Annuler</button>
        <button
          type="button"
          className="classroom-primary"
          disabled={submitting || Boolean(validationError)}
          onClick={() => void submit()}
        >
          {submitting ? "Démarrage…" : "Lancer la session"}
        </button>
      </div>
    </section>
  );
}

function RunDetail({ runId, onBack }: { runId: string; onBack: () => void }): React.ReactElement {
  const [detail, setDetail] = useState<ClassroomDetail | null>(null);
  const [evals, setEvals] = useState<ClassroomEval[]>([]);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback((): void => {
    void request<ClassroomDetail>("GET", `/api/classroom/runs/${runId}`)
      .then((payload) => {
        setDetail(payload);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    void request<{ ok: true; evals: ClassroomEval[] }>("GET", `/api/classroom/runs/${runId}/eval`)
      .then((payload) => setEvals(payload.evals))
      .catch(() => undefined);
  }, [runId]);

  useEffect(() => {
    refresh();
    const poll = window.setInterval(refresh, 12_000);
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}/ws/classroom/${runId}`);
    socket.onmessage = (frame): void => {
      try {
        const event = JSON.parse(String(frame.data)) as StreamEvent;
        if (event.kind === "log" && event.message) {
          setLogs((current) => [...current, `[${event.ts ?? ""}] ${event.message}`].slice(-500));
        } else {
          refresh();
        }
      } catch {
        // Événement inconnu : le polling garde l’écran à jour.
      }
    };
    return () => {
      window.clearInterval(poll);
      try { socket.close(); } catch { /* déjà fermé */ }
    };
  }, [refresh, runId]);

  const cancel = async (): Promise<void> => {
    try {
      await request("POST", `/api/classroom/runs/${runId}/cancel`);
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
                {detail.run.config?.teachers?.join(", ") || "professeur inconnu"} → jury {detail.run.config?.judges?.join(", ") || "inconnu"}
              </p>
            </div>
            <div className="classroom-actions">
              <Status value={detail.run.status} />
              {(detail.run.status === "running" || detail.run.status === "pending") && (
                <button type="button" onClick={() => void cancel()}><Square size={14} /> Arrêter</button>
              )}
            </div>
          </header>

          <Timeline phase={detail.run.phase} status={detail.run.status} />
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
              {evals.length > 0 && (
                <>
                  <h3>Évaluations</h3>
                  <ul className="classroom-evals">
                    {evals.map((evaluation) => (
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
      <NewRunView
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
    <RunsView
      onNew={() => setView("new")}
      onOpen={(id) => {
        setRunId(id);
        setView("detail");
      }}
    />
  );
}

export default WorkspaceClassroom;
