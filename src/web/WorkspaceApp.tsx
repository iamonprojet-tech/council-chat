import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import {
  Activity,
  Brain,
  BriefcaseBusiness,
  ChevronRight,
  FolderKanban,
  GraduationCap,
  Menu,
  MessageSquareText,
  Plus,
  Settings as SettingsIcon,
  X,
  type LucideProps,
} from "lucide-react";

import { api, type Settings } from "./lib/api.ts";
import { connectWs, type WsClient } from "./lib/ws.ts";
import type {
  ConnectorInfo,
  Conversation,
  Message,
  Project,
  ServerEvent,
} from "./lib/types.ts";
import { ChatThread } from "./components/ChatThread.tsx";
import { ContextBar } from "./components/ContextBar.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import {
  WorkspaceComposer,
  type WorkspaceMode,
} from "./components/workspace/WorkspaceComposer.tsx";
import { WorkspaceSettings } from "./components/workspace/WorkspaceSettings.tsx";

const ProjectWorkspace = lazy(() =>
  import("./components/cockpit/ProjectWorkspace.tsx").then((module) => ({
    default: module.ProjectWorkspace,
  })),
);
const EngineRunsPanel = lazy(() =>
  import("./components/EngineRunsPanel.tsx").then((module) => ({
    default: module.EngineRunsPanel,
  })),
);
const ClassroomPanel = lazy(() =>
  import("./components/ClassroomPanel.tsx").then((module) => ({
    default: module.ClassroomPanel,
  })),
);
const MemoryPage = lazy(() =>
  import("./pages/Memory.tsx").then((module) => ({
    default: module.MemoryPage,
  })),
);

type Icon = ComponentType<LucideProps>;
type WorkspaceView = "council" | "workspace" | "missions" | "classroom" | "memory" | "settings";
type AuthState = "checking" | "anon" | "authed";

const NAV: Array<{ id: WorkspaceView; label: string; icon: Icon; description: string }> = [
  { id: "council", label: "Conseil IA", icon: MessageSquareText, description: "Travailler avec les agents" },
  { id: "workspace", label: "Espace de travail", icon: FolderKanban, description: "Code, diff, patches et commandes" },
  { id: "missions", label: "Missions", icon: BriefcaseBusiness, description: "Runs du moteur avec approbation" },
  { id: "classroom", label: "Salle de classe", icon: GraduationCap, description: "Cours, datasets et évaluations" },
  { id: "memory", label: "Mémoire", icon: Brain, description: "Contexte durable et sources" },
  { id: "settings", label: "Réglages", icon: SettingsIcon, description: "Agents, sécurité et dossiers" },
];

const PREFERRED_AGENTS = ["claude", "codex", "kimi", "gemini", "boby-local", "ollama"];

interface AlertItem {
  id: number;
  text: string;
  tone: "info" | "error";
}

function LoadingPanel(): React.ReactElement {
  return <div className="ws-loading">Chargement de l'espace…</div>;
}

function orderedAgentIds(connectors: readonly ConnectorInfo[]): string[] {
  const usable = connectors.filter(
    (connector) => connector.enabled && connector.health?.ok !== false && connector.id !== "mock",
  );
  return [...usable]
    .sort((a, b) => {
      const ai = PREFERRED_AGENTS.indexOf(a.id);
      const bi = PREFERRED_AGENTS.indexOf(b.id);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    })
    .map((connector) => connector.id);
}

export function WorkspaceApp(): React.ReactElement {
  const [authState, setAuthState] = useState<AuthState>("checking");
  const [booting, setBooting] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<WorkspaceView>("council");
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<WorkspaceMode>("direct");
  const [judgeId, setJudgeId] = useState("");
  const [maxRounds, setMaxRounds] = useState(3);

  const [projects, setProjects] = useState<Project[]>([]);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [conversationLoading, setConversationLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [contextPath, setContextPath] = useState<string | null>(null);
  const [contextBusy, setContextBusy] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [engineTick, setEngineTick] = useState(0);

  const [showProjectForm, setShowProjectForm] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [projectPath, setProjectPath] = useState("");
  const [projectBusy, setProjectBusy] = useState(false);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);

  const wsRef = useRef<WsClient | null>(null);
  const onEventRef = useRef<(event: ServerEvent) => void>(() => {});
  const selectionSequence = useRef(0);

  const currentConversation = useMemo(
    () => conversations.find((conversation) => conversation.id === conversationId) ?? null,
    [conversations, conversationId],
  );
  const projectConversations = useMemo(
    () => conversations.filter(
      (conversation) => conversation.project_id === (currentProject?.id ?? null),
    ),
    [conversations, currentProject],
  );
  const healthyAgents = useMemo(
    () => connectors.filter((connector) => connector.enabled && connector.health?.ok).length,
    [connectors],
  );

  const alert = (text: string, tone: AlertItem["tone"] = "info"): void => {
    const id = Date.now() + Math.random();
    setAlerts((items) => [...items, { id, text, tone }]);
    window.setTimeout(
      () => setAlerts((items) => items.filter((item) => item.id !== id)),
      6_000,
    );
  };

  useEffect(() => {
    void api.whoami()
      .then((result) => setAuthState(result.authenticated ? "authed" : "anon"))
      .catch(() => setAuthState("anon"));
  }, []);

  const loadConversation = async (
    id: string,
    knownConversations = conversations,
    knownProjects = projects,
  ): Promise<void> => {
    const sequence = ++selectionSequence.current;
    setConversationLoading(true);
    try {
      const result = await api.conversation(id);
      if (sequence !== selectionSequence.current) return;
      setConversationId(id);
      setMessages(result.messages ?? []);

      const conversation = knownConversations.find((item) => item.id === id);
      if (conversation) {
        setContextPath(conversation.context_path);
        const project = conversation.project_id
          ? knownProjects.find((item) => item.id === conversation.project_id) ?? null
          : null;
        setCurrentProject(project);
        if (project) localStorage.setItem("boby.currentProjectId", project.id);
        else localStorage.removeItem("boby.currentProjectId");
      }
    } catch (error) {
      if (sequence === selectionSequence.current) {
        alert(`Conversation impossible à charger : ${String(error)}`, "error");
      }
    } finally {
      if (sequence === selectionSequence.current) setConversationLoading(false);
    }
  };

  const reloadConnectors = async (): Promise<ConnectorInfo[]> => {
    const result = await api.connectors();
    const list = (result.connectors ?? []).filter(
      (connector) => connector.id !== "mock" && connector.enabled,
    );
    setConnectors(list);
    return list;
  };

  const reloadConversations = async (): Promise<Conversation[]> => {
    const result = await api.listConversations();
    const list = result.conversations ?? [];
    setConversations(list);
    return list;
  };

  useEffect(() => {
    if (authState !== "authed") return;
    setBooting(true);
    setBootError(null);

    void (async () => {
      try {
        const [connectorResult, settingsResult, projectResult, conversationResult] = await Promise.all([
          api.connectors(),
          api.settings(),
          api.listProjects(),
          api.listConversations(),
        ]);

        const connectorList = (connectorResult.connectors ?? []).filter(
          (connector) => connector.id !== "mock" && connector.enabled,
        );
        const projectList = (projectResult.projects ?? []) as Project[];
        const conversationList = conversationResult.conversations ?? [];
        setConnectors(connectorList);
        setSettings(settingsResult);
        setProjects(projectList);
        setConversations(conversationList);

        const ordered = orderedAgentIds(connectorList);
        const initialAgents = ordered.slice(0, Math.min(2, ordered.length));
        setSelected(initialAgents);
        setJudgeId(initialAgents[0] ?? "");

        const savedProjectId = localStorage.getItem("boby.currentProjectId");
        const project = projectList.find((item) => item.id === savedProjectId) ?? projectList[0] ?? null;
        setCurrentProject(project);

        const conversation = conversationList.find(
          (item) => item.project_id === (project?.id ?? null),
        );
        if (conversation) {
          await loadConversation(conversation.id, conversationList, projectList);
        } else {
          const created = await api.createConversation(
            project ? `Travail — ${project.name}` : "Travail général",
            "direct",
            project?.id ?? null,
          );
          setConversationId(created.id);
          setMessages([]);
          if (project?.root_path) {
            await api.setContext(created.id, project.root_path);
            setContextPath(project.root_path);
          }
          await reloadConversations();
        }
      } catch (error) {
        setBootError(String(error));
      } finally {
        setBooting(false);
      }
    })();
  // Le bootstrap ne doit tourner qu'après authentification.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  useEffect(() => {
    if (authState !== "authed") return;
    onEventRef.current = onEvent;
    const socket = connectWs((event) => onEventRef.current(event), setConnected);
    wsRef.current = socket;
    return () => socket.close();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  useEffect(() => {
    onEventRef.current = onEvent;
  });

  function onEvent(event: ServerEvent): void {
    if (event.type === "message.created") {
      if (event.message.conversation_id !== conversationId) return;
      setMessages((items) => items.some((item) => item.id === event.message.id)
        ? items
        : [...items, event.message]);
      return;
    }
    if (event.type === "message.chunk" || event.type === "message.chunk.batch") {
      setMessages((items) => items.map((item) => item.id === event.messageId
        ? { ...item, content: item.content + event.delta }
        : item));
      return;
    }
    if (event.type === "message.thinking") {
      setMessages((items) => items.map((item) => item.id === event.messageId
        ? { ...item, thinking: (item.thinking ?? "") + event.delta }
        : item));
      return;
    }
    if (event.type === "message.done") {
      setMessages((items) => items.map((item) => item.id === event.messageId
        ? {
            ...item,
            status: event.status,
            thinking: event.thinking !== undefined ? event.thinking : item.thinking,
          }
        : item));
      return;
    }
    if (event.type === "turn.complete" && event.conversationId === conversationId) {
      setBusy(false);
      void reloadConversations();
      return;
    }
    if (event.type === "discussion.stopped" && event.conversationId === conversationId) {
      setBusy(false);
      return;
    }
    if (event.type === "cooldown") {
      alert(`${event.connectorName} est temporairement indisponible (${event.reason}).`, "error");
      return;
    }
    if (event.type === "error") {
      setBusy(false);
      alert(event.message, "error");
      return;
    }
    if (event.type === "engine.phase") {
      setEngineTick((tick) => tick + 1);
      if (event.status === "error") {
        alert(`Mission interrompue : ${event.detail ?? event.phase}`, "error");
      }
    }
  }

  const handleLogin = async (token: string): Promise<{ ok: boolean; error?: string }> => {
    const result = await api.login(token);
    if (result.ok) setAuthState("authed");
    return result;
  };

  const handleLogout = async (): Promise<void> => {
    await api.logout();
    wsRef.current?.close();
    setAuthState("anon");
    setMessages([]);
    setConversationId(null);
  };

  const createConversation = async (): Promise<void> => {
    try {
      const now = new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
      const created = await api.createConversation(
        currentProject ? `${now} — ${currentProject.name}` : `${now} — Travail général`,
        mode,
        currentProject?.id ?? null,
      );
      if (currentProject?.root_path) {
        await api.setContext(created.id, currentProject.root_path);
        setContextPath(currentProject.root_path);
      } else {
        setContextPath(null);
      }
      setConversationId(created.id);
      setMessages([]);
      const list = await reloadConversations();
      await loadConversation(created.id, list, projects);
      setActiveView("council");
    } catch (error) {
      alert(`Nouvelle conversation impossible : ${String(error)}`, "error");
    }
  };

  const switchProject = async (project: Project | null): Promise<void> => {
    if (busy) return;
    setCurrentProject(project);
    if (project) localStorage.setItem("boby.currentProjectId", project.id);
    else localStorage.removeItem("boby.currentProjectId");

    try {
      const list = await reloadConversations();
      const conversation = list.find(
        (item) => item.project_id === (project?.id ?? null),
      );
      if (conversation) {
        await loadConversation(conversation.id, list, projects);
      } else {
        const created = await api.createConversation(
          project ? `Travail — ${project.name}` : "Travail général",
          mode,
          project?.id ?? null,
        );
        if (project?.root_path) {
          await api.setContext(created.id, project.root_path);
          setContextPath(project.root_path);
        } else {
          setContextPath(null);
        }
        setConversationId(created.id);
        setMessages([]);
        await reloadConversations();
      }
      setSidebarOpen(false);
    } catch (error) {
      alert(`Projet impossible à ouvrir : ${String(error)}`, "error");
    }
  };

  const createProject = async (): Promise<void> => {
    const name = projectName.trim();
    if (!name || projectBusy) return;
    setProjectBusy(true);
    try {
      const created = await api.createProject(name, projectPath.trim() || null) as Project & { error?: string };
      if (created.error) throw new Error(created.error);
      const nextProjects = [created, ...projects.filter((project) => project.id !== created.id)];
      setProjects(nextProjects);
      setProjectName("");
      setProjectPath("");
      setShowProjectForm(false);
      await switchProject(created);
    } catch (error) {
      alert(`Projet impossible à créer : ${String(error)}`, "error");
    } finally {
      setProjectBusy(false);
    }
  };

  const send = (text: string): void => {
    if (!conversationId || !wsRef.current || selected.length === 0) return;
    wsRef.current.send({
      type: "send",
      conversationId,
      mode,
      text,
      participantIds: selected,
      judgeId: judgeId || selected[0],
      maxRounds: mode === "discussion" ? maxRounds : undefined,
      shareThinking: false,
    });
    setBusy(true);
  };

  const stop = (): void => {
    if (!conversationId || !wsRef.current) return;
    wsRef.current.send({ type: "stop", conversationId });
  };

  const toggleAgent = (id: string): void => {
    setSelected((items) => items.includes(id)
      ? items.filter((item) => item !== id)
      : [...items, id]);
  };

  const selectCoreCouncil = (): void => {
    const ids = orderedAgentIds(connectors).slice(0, 4);
    if (ids.length === 0) {
      alert("Aucun agent opérationnel.", "error");
      return;
    }
    setSelected(ids);
    setJudgeId(ids[0] ?? "");
    setMode("discussion");
  };

  const updateMode = (nextMode: WorkspaceMode): void => {
    setMode(nextMode);
    if (nextMode === "debate" && !judgeId) setJudgeId(selected[0] ?? "");
  };

  const setConversationContext = async (path: string): Promise<void> => {
    if (!conversationId) return;
    setContextBusy(true);
    try {
      const result = await api.setContext(conversationId, path);
      if (!result.ok) throw new Error(result.error ?? "contexte refusé");
      setContextPath(result.contextPath);
      setConversations((items) => items.map((item) => item.id === conversationId
        ? { ...item, context_path: result.contextPath }
        : item));
    } catch (error) {
      alert(`Contexte impossible à définir : ${String(error)}`, "error");
    } finally {
      setContextBusy(false);
    }
  };

  const clearConversationContext = async (): Promise<void> => {
    if (!conversationId) return;
    setContextBusy(true);
    try {
      const result = await api.setContext(conversationId, null);
      if (!result.ok) throw new Error(result.error ?? "contexte refusé");
      setContextPath(null);
      setConversations((items) => items.map((item) => item.id === conversationId
        ? { ...item, context_path: null }
        : item));
    } catch (error) {
      alert(`Contexte impossible à retirer : ${String(error)}`, "error");
    } finally {
      setContextBusy(false);
    }
  };

  const killConnector = async (id: string, killed: boolean): Promise<void> => {
    await api.killSwitch(id, killed);
    const list = await reloadConnectors();
    setSelected((items) => items.filter((item) => list.some((connector) => connector.id === item && connector.enabled)));
  };

  const addAllowedRoot = async (path: string): Promise<void> => {
    const result = await api.addAllowedRoot(path);
    if (!result.ok) throw new Error("Dossier refusé.");
    setSettings((current) => current ? { ...current, allowedRoots: result.allowedRoots } : current);
  };

  const toggleVerify = async (): Promise<void> => {
    const result = await api.setAutoVerify(!(settings?.autoVerify ?? true));
    setSettings((current) => current ? { ...current, autoVerify: result.autoVerify } : current);
  };

  if (authState === "checking") {
    return <LoadingPanel />;
  }
  if (authState === "anon") {
    return <LoginScreen onLogin={handleLogin} />;
  }

  const activeNav = NAV.find((item) => item.id === activeView) ?? NAV[0]!;

  return (
    <div className={`workspace-shell ${sidebarOpen ? "workspace-shell--sidebar-open" : ""}`}>
      <header className="workspace-topbar">
        <button
          type="button"
          className="workspace-icon-button workspace-mobile-menu"
          onClick={() => setSidebarOpen((open) => !open)}
          aria-label="Ouvrir le menu"
        >
          {sidebarOpen ? <X size={19} /> : <Menu size={19} />}
        </button>
        <div className="workspace-brand">
          <span className="workspace-brand__mark">b</span>
          <div>
            <strong>Boby Workspace</strong>
            <span>atelier de création multi-IA</span>
          </div>
        </div>
        <div className="workspace-topbar__project">
          <span>Projet</span>
          <strong>{currentProject?.name ?? "Général"}</strong>
        </div>
        <div className="workspace-topbar__status">
          <span className={`ws-status-dot ${connected ? "ws-status-dot--ok" : "ws-status-dot--down"}`} />
          <span>{connected ? "Connecté" : "Hors ligne"}</span>
          <span className="workspace-topbar__agents">{healthyAgents}/{connectors.length} agents</span>
        </div>
        <button type="button" className="ws-action ws-action--primary" onClick={() => void createConversation()}>
          <Plus size={16} aria-hidden="true" /> Nouvelle session
        </button>
      </header>

      <aside className="workspace-sidebar">
        <nav className="workspace-nav" aria-label="Navigation du workspace">
          {NAV.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`workspace-nav__item ${activeView === item.id ? "workspace-nav__item--active" : ""}`}
                onClick={() => {
                  setActiveView(item.id);
                  setSidebarOpen(false);
                }}
              >
                <Icon size={17} aria-hidden="true" />
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.description}</small>
                </span>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            );
          })}
        </nav>

        <section className="workspace-sidebar__section">
          <div className="workspace-sidebar__heading">
            <span>Projets</span>
            <button type="button" onClick={() => setShowProjectForm((open) => !open)} aria-label="Nouveau projet">
              <Plus size={15} />
            </button>
          </div>
          {showProjectForm && (
            <div className="workspace-project-form">
              <input
                autoFocus
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
                placeholder="Nom du projet"
                disabled={projectBusy}
              />
              <input
                value={projectPath}
                onChange={(event) => setProjectPath(event.target.value)}
                placeholder="Dossier local (optionnel)"
                disabled={projectBusy}
              />
              <div>
                <button type="button" onClick={() => void createProject()} disabled={!projectName.trim() || projectBusy}>Créer</button>
                <button type="button" onClick={() => setShowProjectForm(false)} disabled={projectBusy}>Annuler</button>
              </div>
            </div>
          )}
          <div className="workspace-project-list">
            <button
              type="button"
              className={!currentProject ? "workspace-project--active" : ""}
              onClick={() => void switchProject(null)}
            >
              <span className="workspace-project-dot" /> Général
            </button>
            {projects.map((project) => (
              <button
                key={project.id}
                type="button"
                className={currentProject?.id === project.id ? "workspace-project--active" : ""}
                onClick={() => void switchProject(project)}
                title={project.root_path ?? project.name}
              >
                <span className="workspace-project-dot" style={{ background: project.color }} />
                <span>{project.name}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="workspace-sidebar__section workspace-sidebar__section--sessions">
          <div className="workspace-sidebar__heading">
            <span>Sessions</span>
            <button type="button" onClick={() => void createConversation()} aria-label="Nouvelle session">
              <Plus size={15} />
            </button>
          </div>
          <div className="workspace-conversation-list">
            {projectConversations.map((conversation) => (
              <button
                key={conversation.id}
                type="button"
                className={conversationId === conversation.id ? "workspace-conversation--active" : ""}
                onClick={() => {
                  void loadConversation(conversation.id);
                  setActiveView("council");
                  setSidebarOpen(false);
                }}
              >
                <MessageSquareText size={14} aria-hidden="true" />
                <span>{conversation.title}</span>
              </button>
            ))}
            {projectConversations.length === 0 && <small>Aucune session.</small>}
          </div>
        </section>
      </aside>

      <main className="workspace-main">
        {booting ? (
          <LoadingPanel />
        ) : bootError ? (
          <div className="ws-fatal">
            <h1>Le workspace n'a pas pu démarrer</h1>
            <p>{bootError}</p>
            <button type="button" className="ws-action ws-action--primary" onClick={() => location.reload()}>Réessayer</button>
          </div>
        ) : activeView === "council" ? (
          <div className="workspace-council">
            <header className="workspace-content-header">
              <div>
                <div className="ws-eyebrow">{currentProject?.name ?? "Espace général"}</div>
                <h1>{currentConversation?.title ?? "Conseil IA"}</h1>
              </div>
              <div className="workspace-content-header__badges">
                <span>{mode === "direct" ? "Direct" : mode === "discussion" ? "Équipe" : "Revue"}</span>
                <span>{messages.length} messages</span>
              </div>
            </header>
            <ContextBar
              contextPath={contextPath}
              busy={contextBusy}
              onSet={setConversationContext}
              onClear={clearConversationContext}
            />
            <div className="workspace-thread">
              {conversationLoading ? (
                <LoadingPanel />
              ) : messages.length > 0 ? (
                <ChatThread messages={messages} />
              ) : (
                <div className="workspace-empty-state">
                  <div className="workspace-empty-state__icon"><Activity size={25} /></div>
                  <h2>Un seul espace pour concevoir, construire et apprendre</h2>
                  <p>Choisis un ou deux agents pour commencer. Mobilise tout le conseil uniquement pour les décisions difficiles.</p>
                  <div className="workspace-empty-state__steps">
                    <span>1. Décris un résultat mesurable</span>
                    <span>2. Les agents proposent et se corrigent</span>
                    <span>3. Les tests et ton approbation décident</span>
                  </div>
                </div>
              )}
            </div>
            <WorkspaceComposer
              connectors={connectors}
              selected={selected}
              mode={mode}
              judgeId={judgeId}
              busy={busy}
              maxRounds={maxRounds}
              onToggle={toggleAgent}
              onSelectCore={selectCoreCouncil}
              onMode={updateMode}
              onJudge={setJudgeId}
              onMaxRounds={setMaxRounds}
              onSend={send}
              onStop={stop}
            />
          </div>
        ) : activeView === "workspace" ? (
          <div className="workspace-panel-host workspace-panel-host--wide">
            <Suspense fallback={<LoadingPanel />}><ProjectWorkspace /></Suspense>
          </div>
        ) : activeView === "missions" ? (
          <div className="workspace-panel-host">
            <Suspense fallback={<LoadingPanel />}>
              <EngineRunsPanel
                onClose={() => setActiveView("council")}
                conversationId={conversationId}
                refreshTick={engineTick}
                onStarted={(id) => void loadConversation(id)}
              />
            </Suspense>
          </div>
        ) : activeView === "classroom" ? (
          <div className="workspace-panel-host">
            <Suspense fallback={<LoadingPanel />}><ClassroomPanel /></Suspense>
          </div>
        ) : activeView === "memory" ? (
          <div className="workspace-panel-host workspace-panel-host--wide">
            <Suspense fallback={<LoadingPanel />}><MemoryPage /></Suspense>
          </div>
        ) : (
          <WorkspaceSettings
            connectors={connectors}
            settings={settings}
            onKill={killConnector}
            onRefresh={async () => { await reloadConnectors(); }}
            onAddRoot={addAllowedRoot}
            onToggleVerify={toggleVerify}
            onLogout={handleLogout}
          />
        )}
      </main>

      {sidebarOpen && (
        <button
          type="button"
          className="workspace-sidebar-backdrop"
          onClick={() => setSidebarOpen(false)}
          aria-label="Fermer le menu"
        />
      )}

      <div className="workspace-alerts" aria-live="polite">
        {alerts.map((item) => (
          <div key={item.id} className={`workspace-alert workspace-alert--${item.tone}`}>{item.text}</div>
        ))}
      </div>
    </div>
  );
}
