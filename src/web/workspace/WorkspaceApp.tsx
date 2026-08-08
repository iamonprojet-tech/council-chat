import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  Bot,
  Brain,
  CheckCircle2,
  Code2,
  FolderKanban,
  GraduationCap,
  Hammer,
  MessageSquare,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Square,
  XCircle,
} from "lucide-react";
import { ChatThread } from "../components/ChatThread.tsx";
import { LoginScreen } from "../components/LoginScreen.tsx";
import { api } from "../lib/api.ts";
import { connectWs, type WsClient } from "../lib/ws.ts";
import type {
  ConnectorInfo,
  Conversation,
  Message,
  Mode,
  Project,
  ServerEvent,
} from "../lib/types.ts";

const ProjectWorkspace = lazy(() =>
  import("../components/cockpit/ProjectWorkspace.tsx").then((module) => ({
    default: module.ProjectWorkspace,
  })),
);
const EngineRunsPanel = lazy(() =>
  import("../components/EngineRunsPanel.tsx").then((module) => ({
    default: module.EngineRunsPanel,
  })),
);
const EditorPanel = lazy(() =>
  import("../components/EditorPanel.tsx").then((module) => ({
    default: module.EditorPanel,
  })),
);
const ClassroomPanel = lazy(() =>
  import("../components/ClassroomPanel.tsx").then((module) => ({
    default: module.ClassroomPanel,
  })),
);
const MemoryPage = lazy(() =>
  import("../pages/Memory.tsx").then((module) => ({
    default: module.MemoryPage,
  })),
);

type WorkspaceView =
  | "work"
  | "project"
  | "build"
  | "code"
  | "classroom"
  | "memory"
  | "settings";

const VIEWS: Array<{
  id: WorkspaceView;
  label: string;
  Icon: typeof MessageSquare;
}> = [
  { id: "work", label: "Travail", Icon: MessageSquare },
  { id: "project", label: "Projet", Icon: FolderKanban },
  { id: "build", label: "Construction", Icon: Hammer },
  { id: "code", label: "Code", Icon: Code2 },
  { id: "classroom", label: "Classe", Icon: GraduationCap },
  { id: "memory", label: "Mémoire", Icon: Brain },
  { id: "settings", label: "Réglages", Icon: Settings },
];

const MODES: Array<{ id: Mode; label: string; help: string }> = [
  { id: "direct", label: "Direct", help: "Une ou plusieurs IA répondent sans débat imposé." },
  { id: "discussion", label: "Conseil", help: "Les IA partagent le même fil et se répondent." },
  { id: "debate", label: "Débat", help: "Réponses indépendantes, critique croisée puis synthèse." },
  { id: "projet", label: "Construire", help: "Plan, exécution, tests, revue et livraison d'un projet." },
];

const LazyFallback = (): ReactElement => (
  <div className="workspace-panel-state">Chargement de l’espace…</div>
);

function latestConversation(
  conversations: readonly Conversation[],
  projectId: string | null,
): Conversation | null {
  return conversations.find((conversation) => conversation.project_id === projectId) ?? null;
}

function healthySelection(connectors: readonly ConnectorInfo[]): string[] {
  const healthy = connectors
    .filter((connector) => connector.enabled && connector.health?.ok)
    .map((connector) => connector.id);
  if (healthy.length > 0) return healthy;
  return connectors.filter((connector) => connector.enabled).map((connector) => connector.id);
}

export function WorkspaceApp(): ReactElement {
  const [authState, setAuthState] = useState<"checking" | "anon" | "authed">("checking");
  const [view, setView] = useState<WorkspaceView>("work");
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>("discussion");
  const [maxRounds, setMaxRounds] = useState(3);
  const [busy, setBusy] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectPath, setNewProjectPath] = useState("");
  const [newProjectBusy, setNewProjectBusy] = useState(false);
  const [engineTick, setEngineTick] = useState(0);

  const wsRef = useRef<WsClient | null>(null);
  const conversationIdRef = useRef<string | null>(null);
  const onEventRef = useRef<(event: ServerEvent) => void>(() => undefined);

  conversationIdRef.current = conversationId;

  const currentConversations = useMemo(
    () =>
      conversations.filter(
        (conversation) => conversation.project_id === (currentProject?.id ?? null),
      ),
    [conversations, currentProject],
  );

  const onlineConnectors = useMemo(
    () => connectors.filter((connector) => connector.enabled && connector.health?.ok),
    [connectors],
  );

  const activeMode = MODES.find((candidate) => candidate.id === mode) ?? MODES[0]!;

  const pushNotice = (text: string): void => {
    setNotice(text);
    window.setTimeout(() => {
      setNotice((current) => (current === text ? null : current));
    }, 6000);
  };

  const loadConversation = async (id: string): Promise<void> => {
    setBusy(true);
    try {
      const response = await api.conversation(id);
      setConversationId(id);
      setMessages(response.messages ?? []);
    } catch (error) {
      pushNotice(`Conversation inaccessible : ${String(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const refreshConnectors = async (): Promise<ConnectorInfo[]> => {
    const response = await api.connectors();
    const list = response.connectors ?? [];
    setConnectors(list);
    setSelected((current) => {
      const stillValid = current.filter((id) =>
        list.some((connector) => connector.id === id && connector.enabled),
      );
      return stillValid.length > 0 ? stillValid : healthySelection(list);
    });
    return list;
  };

  const refreshConversations = async (): Promise<Conversation[]> => {
    const response = await api.listConversations();
    const list = response.conversations ?? [];
    setConversations(list);
    return list;
  };

  const createConversation = async (project = currentProject): Promise<string | null> => {
    const title = project
      ? `Mission — ${project.name}`
      : `Mission ${new Date().toLocaleString("fr-FR", {
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })}`;
    try {
      const conversation = await api.createConversation(title, mode, project?.id ?? null);
      if (project?.root_path) {
        await api.setContext(conversation.id, project.root_path);
      }
      setConversationId(conversation.id);
      setMessages([]);
      await refreshConversations();
      return conversation.id;
    } catch (error) {
      pushNotice(`Création impossible : ${String(error)}`);
      return null;
    }
  };

  const selectProject = async (project: Project | null): Promise<void> => {
    setCurrentProject(project);
    if (project) localStorage.setItem("boby.workspace.project", project.id);
    else localStorage.removeItem("boby.workspace.project");

    const list = await refreshConversations();
    const existing = latestConversation(list, project?.id ?? null);
    if (existing) await loadConversation(existing.id);
    else await createConversation(project);
    setView("work");
  };

  const createProject = async (): Promise<void> => {
    const name = newProjectName.trim();
    if (!name || newProjectBusy) return;
    setNewProjectBusy(true);
    try {
      const project = await api.createProject(name, newProjectPath.trim() || null);
      const next = [project, ...projects.filter((candidate) => candidate.id !== project.id)];
      setProjects(next);
      setNewProjectName("");
      setNewProjectPath("");
      setNewProjectOpen(false);
      await selectProject(project);
    } catch (error) {
      pushNotice(`Projet non créé : ${String(error)}`);
    } finally {
      setNewProjectBusy(false);
    }
  };

  const toggleConnector = (id: string): void => {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((candidate) => candidate !== id)
        : [...current, id],
    );
  };

  const send = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    if (!conversationId || !wsRef.current) {
      pushNotice("Aucune conversation active.");
      return;
    }
    if (selected.length === 0) {
      pushNotice("Sélectionne au moins une IA disponible.");
      return;
    }

    wsRef.current.send({
      type: "send",
      conversationId,
      mode,
      text: trimmed,
      participantIds: selected,
      judgeId: selected[0],
      maxRounds: mode === "discussion" ? maxRounds : undefined,
      shareThinking: false,
    });
    setBusy(true);
  };

  const stop = (): void => {
    if (!conversationId || !wsRef.current) return;
    wsRef.current.send({ type: "stop", conversationId });
  };

  const handleLogin = async (token: string): Promise<{ ok: boolean; error?: string }> => {
    const result = await api.login(token);
    if (result.ok) setAuthState("authed");
    return result;
  };

  const logout = async (): Promise<void> => {
    await api.logout();
    wsRef.current?.close();
    setAuthState("anon");
  };

  useEffect(() => {
    void api.whoami().then((result) => {
      setAuthState(result.authenticated ? "authed" : "anon");
    });
  }, []);

  useEffect(() => {
    if (authState !== "authed") return;
    let cancelled = false;
    void (async () => {
      try {
        const [connectorResponse, projectResponse, conversationResponse] = await Promise.all([
          api.connectors(),
          api.listProjects(),
          api.listConversations(),
        ]);
        if (cancelled) return;

        const connectorList = connectorResponse.connectors ?? [];
        const projectList = projectResponse.projects ?? [];
        const conversationList = conversationResponse.conversations ?? [];
        setConnectors(connectorList);
        setSelected(healthySelection(connectorList));
        setProjects(projectList);
        setConversations(conversationList);

        const savedProjectId = localStorage.getItem("boby.workspace.project");
        const project =
          projectList.find((candidate) => candidate.id === savedProjectId) ??
          projectList[0] ??
          null;
        setCurrentProject(project);

        const existing = latestConversation(conversationList, project?.id ?? null);
        if (existing) await loadConversation(existing.id);
        else await createConversation(project);
      } catch (error) {
        if (!cancelled) pushNotice(`Initialisation incomplète : ${String(error)}`);
      }
    })();
    return () => {
      cancelled = true;
    };
    // L'initialisation doit se produire une seule fois après authentification.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  onEventRef.current = (event: ServerEvent): void => {
    if (event.type === "message.created") {
      if (event.message.conversation_id !== conversationIdRef.current) return;
      setMessages((current) => {
        if (current.some((message) => message.id === event.message.id)) return current;
        return [...current, event.message];
      });
      return;
    }
    if (event.type === "message.chunk" || event.type === "message.chunk.batch") {
      setMessages((current) =>
        current.map((message) =>
          message.id === event.messageId
            ? { ...message, content: message.content + event.delta }
            : message,
        ),
      );
      return;
    }
    if (event.type === "message.thinking") {
      setMessages((current) =>
        current.map((message) =>
          message.id === event.messageId
            ? { ...message, thinking: `${message.thinking ?? ""}${event.delta}` }
            : message,
        ),
      );
      return;
    }
    if (event.type === "message.done") {
      setMessages((current) =>
        current.map((message) =>
          message.id === event.messageId
            ? {
                ...message,
                status: event.status,
                thinking: event.thinking ?? message.thinking,
              }
            : message,
        ),
      );
      return;
    }
    if (event.type === "turn.complete") {
      if (event.conversationId === conversationIdRef.current) setBusy(false);
      return;
    }
    if (event.type === "discussion.stopped") {
      if (event.conversationId === conversationIdRef.current) setBusy(false);
      return;
    }
    if (event.type === "engine.phase") {
      setEngineTick((current) => current + 1);
      if (event.status === "error") pushNotice(`Construction interrompue : ${event.detail ?? event.phase}`);
      return;
    }
    if (event.type === "cooldown") {
      pushNotice(`${event.connectorName} est temporairement indisponible (${event.reason}).`);
      return;
    }
    if (event.type === "error") {
      setBusy(false);
      pushNotice(event.message);
    }
  };

  useEffect(() => {
    if (authState !== "authed") return;
    const client = connectWs(
      (event) => onEventRef.current(event),
      setWsConnected,
    );
    wsRef.current = client;
    return () => {
      client.close();
      wsRef.current = null;
    };
  }, [authState]);

  if (authState === "checking") {
    return <div className="workspace-boot">Initialisation de Boby Workspace…</div>;
  }
  if (authState === "anon") {
    return <LoginScreen onLogin={handleLogin} />;
  }

  const renderView = (): ReactElement => {
    if (view === "project") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <ProjectWorkspace />
        </Suspense>
      );
    }
    if (view === "build") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <EngineRunsPanel
            onClose={() => setView("work")}
            conversationId={conversationId}
            refreshTick={engineTick}
            onStarted={(id) => {
              void loadConversation(id);
              setView("work");
            }}
          />
        </Suspense>
      );
    }
    if (view === "code") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <EditorPanel />
        </Suspense>
      );
    }
    if (view === "classroom") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <ClassroomPanel />
        </Suspense>
      );
    }
    if (view === "memory") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <MemoryPage />
        </Suspense>
      );
    }
    if (view === "settings") {
      return (
        <SettingsView
          connectors={connectors}
          wsConnected={wsConnected}
          onRefresh={() => void refreshConnectors()}
          onToggleKill={async (connector) => {
            await api.killSwitch(connector.id, connector.enabled);
            await refreshConnectors();
          }}
          onLogout={logout}
        />
      );
    }
    return (
      <WorkView
        project={currentProject}
        conversations={currentConversations}
        conversationId={conversationId}
        messages={messages}
        connectors={connectors}
        selected={selected}
        mode={mode}
        maxRounds={maxRounds}
        busy={busy}
        activeModeHelp={activeMode.help}
        onConversation={(id) => void loadConversation(id)}
        onNewConversation={() => void createConversation()}
        onToggleConnector={toggleConnector}
        onMode={setMode}
        onMaxRounds={setMaxRounds}
        onSend={send}
        onStop={stop}
      />
    );
  };

  return (
    <div className="workspace-shell">
      <aside className="workspace-sidebar">
        <div className="workspace-brand">
          <span className="workspace-brand__mark">b</span>
          <div>
            <strong>Boby</strong>
            <span>workspace IA</span>
          </div>
        </div>

        <button
          className="workspace-primary-action"
          onClick={() => void createConversation()}
        >
          <Plus size={16} /> Nouvelle mission
        </button>

        <nav className="workspace-nav" aria-label="Espace de travail">
          {VIEWS.map(({ id, label, Icon }) => (
            <button
              key={id}
              className={view === id ? "workspace-nav__item is-active" : "workspace-nav__item"}
              onClick={() => setView(id)}
            >
              <Icon size={17} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="workspace-projects">
          <div className="workspace-section-title">
            <span>Projets</span>
            <button
              aria-label="Créer un projet"
              onClick={() => setNewProjectOpen((current) => !current)}
            >
              {newProjectOpen ? "×" : "+"}
            </button>
          </div>

          {newProjectOpen && (
            <div className="workspace-project-form">
              <input
                value={newProjectName}
                onChange={(event) => setNewProjectName(event.target.value)}
                placeholder="Nom du projet"
                autoFocus
              />
              <input
                value={newProjectPath}
                onChange={(event) => setNewProjectPath(event.target.value)}
                placeholder="Dossier local (optionnel)"
              />
              <button
                disabled={!newProjectName.trim() || newProjectBusy}
                onClick={() => void createProject()}
              >
                {newProjectBusy ? "Création…" : "Créer"}
              </button>
            </div>
          )}

          <button
            className={!currentProject ? "workspace-project is-active" : "workspace-project"}
            onClick={() => void selectProject(null)}
          >
            <span className="workspace-project__dot" /> Sans projet
          </button>
          {projects.map((project) => (
            <button
              key={project.id}
              className={currentProject?.id === project.id ? "workspace-project is-active" : "workspace-project"}
              onClick={() => void selectProject(project)}
              title={project.root_path ?? project.name}
            >
              <span
                className="workspace-project__dot"
                style={{ backgroundColor: project.color }}
              />
              <span>{project.name}</span>
            </button>
          ))}
        </div>

        <div className="workspace-sidebar__status">
          <div>
            {wsConnected ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
            <span>{wsConnected ? "Temps réel connecté" : "Temps réel hors ligne"}</span>
          </div>
          <div>
            <Bot size={15} />
            <span>{onlineConnectors.length}/{connectors.length} IA disponibles</span>
          </div>
        </div>
      </aside>

      <main className="workspace-main">
        <header className="workspace-header">
          <div>
            <span className="workspace-header__eyebrow">Espace actif</span>
            <h1>{currentProject?.name ?? "Travail général"}</h1>
          </div>
          <div className="workspace-header__badges">
            <span><ShieldCheck size={15} /> abonnements / OAuth uniquement</span>
            <span><Brain size={15} /> contexte borné + mémoire projet</span>
          </div>
        </header>
        <section className="workspace-content">{renderView()}</section>
      </main>

      {notice && <div className="workspace-notice">{notice}</div>}
    </div>
  );
}

function WorkView({
  project,
  conversations,
  conversationId,
  messages,
  connectors,
  selected,
  mode,
  maxRounds,
  busy,
  activeModeHelp,
  onConversation,
  onNewConversation,
  onToggleConnector,
  onMode,
  onMaxRounds,
  onSend,
  onStop,
}: {
  project: Project | null;
  conversations: Conversation[];
  conversationId: string | null;
  messages: Message[];
  connectors: ConnectorInfo[];
  selected: string[];
  mode: Mode;
  maxRounds: number;
  busy: boolean;
  activeModeHelp: string;
  onConversation: (id: string) => void;
  onNewConversation: () => void;
  onToggleConnector: (id: string) => void;
  onMode: (mode: Mode) => void;
  onMaxRounds: (rounds: number) => void;
  onSend: (text: string) => void;
  onStop: () => void;
}): ReactElement {
  const [draft, setDraft] = useState("");

  const submit = (): void => {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
  };

  return (
    <div className="workspace-work">
      <aside className="workspace-conversations">
        <div className="workspace-pane-title">
          <div>
            <strong>Missions</strong>
            <span>{project?.name ?? "Sans projet"}</span>
          </div>
          <button onClick={onNewConversation}><Plus size={15} /></button>
        </div>
        <div className="workspace-conversations__list">
          {conversations.map((conversation) => (
            <button
              key={conversation.id}
              className={conversation.id === conversationId ? "is-active" : ""}
              onClick={() => onConversation(conversation.id)}
            >
              <MessageSquare size={14} />
              <span>{conversation.title}</span>
            </button>
          ))}
          {conversations.length === 0 && (
            <p>Aucune mission pour ce projet.</p>
          )}
        </div>
      </aside>

      <div className="workspace-chat">
        <div className="workspace-chat__toolbar">
          <div className="workspace-modes">
            {MODES.map((candidate) => (
              <button
                key={candidate.id}
                className={mode === candidate.id ? "is-active" : ""}
                onClick={() => onMode(candidate.id)}
                title={candidate.help}
              >
                {candidate.label}
              </button>
            ))}
          </div>
          <span className="workspace-mode-help">{activeModeHelp}</span>
        </div>

        <div className="workspace-chat__messages">
          {messages.length > 0 ? (
            <ChatThread messages={messages} />
          ) : (
            <div className="workspace-empty-chat">
              <Brain size={34} />
              <h2>Un seul espace pour faire travailler tes IA ensemble.</h2>
              <p>
                Donne une mission. Boby conserve le projet, borne le contexte envoyé,
                puis fait intervenir uniquement les IA sélectionnées.
              </p>
            </div>
          )}
        </div>

        <div className="workspace-composer">
          <div className="workspace-connectors">
            {connectors.map((connector) => {
              const active = selected.includes(connector.id);
              const available = connector.enabled && connector.health?.ok;
              return (
                <button
                  key={connector.id}
                  className={active ? "is-active" : ""}
                  disabled={!connector.enabled}
                  onClick={() => onToggleConnector(connector.id)}
                  title={connector.health?.detail ?? connector.kind}
                >
                  <span className={available ? "workspace-health is-ok" : "workspace-health"} />
                  {connector.displayName}
                </button>
              );
            })}
          </div>

          {mode === "discussion" && (
            <label className="workspace-rounds">
              Tours du conseil
              <select
                value={maxRounds}
                onChange={(event) => onMaxRounds(Number(event.target.value))}
              >
                {[1, 2, 3, 4, 5].map((rounds) => (
                  <option key={rounds} value={rounds}>{rounds}</option>
                ))}
              </select>
            </label>
          )}

          <div className="workspace-composer__row">
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              }}
              placeholder="Décris la mission, le résultat attendu et les contraintes…"
              rows={4}
            />
            {busy ? (
              <button className="workspace-stop" onClick={onStop} title="Arrêter">
                <Square size={17} />
              </button>
            ) : (
              <button
                className="workspace-send"
                onClick={submit}
                disabled={!draft.trim() || selected.length === 0}
              >
                Envoyer
              </button>
            )}
          </div>
          <small>⌘/Ctrl + Entrée pour envoyer. Les actions sensibles restent soumises à validation.</small>
        </div>
      </div>
    </div>
  );
}

function SettingsView({
  connectors,
  wsConnected,
  onRefresh,
  onToggleKill,
  onLogout,
}: {
  connectors: ConnectorInfo[];
  wsConnected: boolean;
  onRefresh: () => void;
  onToggleKill: (connector: ConnectorInfo) => Promise<void>;
  onLogout: () => Promise<void>;
}): ReactElement {
  return (
    <div className="workspace-settings">
      <div className="workspace-settings__header">
        <div>
          <h2>Réglages du workspace</h2>
          <p>Seuls les CLI authentifiés par abonnement ou OAuth participent au conseil.</p>
        </div>
        <button onClick={onRefresh}><RefreshCw size={15} /> Vérifier</button>
      </div>

      <div className="workspace-settings__grid">
        <article>
          <h3>Continuité</h3>
          <dl>
            <div><dt>Temps réel</dt><dd>{wsConnected ? "Connecté" : "Hors ligne"}</dd></div>
            <div><dt>Historique brut</dt><dd>Conservé en base</dd></div>
            <div><dt>Contexte par appel</dt><dd>Borné automatiquement</dd></div>
            <div><dt>Mémoire</dt><dd>Projet + recherche FTS5</dd></div>
          </dl>
        </article>
        <article>
          <h3>Politique de coût</h3>
          <p>
            Aucun connecteur API facturé à l’usage n’est chargé dans le roster principal.
            Quand un abonnement atteint sa limite, Boby signale l’indisponibilité au lieu
            d’acheter des crédits automatiquement.
          </p>
        </article>
      </div>

      <div className="workspace-settings__agents">
        <h3>IA connectées</h3>
        {connectors.map((connector) => (
          <div key={connector.id} className="workspace-settings__agent">
            <span className={connector.health?.ok ? "workspace-health is-ok" : "workspace-health"} />
            <div>
              <strong>{connector.displayName}</strong>
              <small>{connector.health?.detail ?? "État non vérifié"}</small>
            </div>
            <span>{connector.kind === "cli" ? "abonnement / OAuth" : connector.kind}</span>
            <button onClick={() => void onToggleKill(connector)}>
              {connector.enabled ? "Désactiver" : "Activer"}
            </button>
          </div>
        ))}
      </div>

      <button className="workspace-logout" onClick={() => void onLogout()}>
        Se déconnecter
      </button>
    </div>
  );
}
