import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Brain,
  Code2,
  FolderKanban,
  GraduationCap,
  Menu,
  MessageSquare,
  PlayCircle,
  Plus,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";

import { api } from "./lib/api.ts";
import { connectWs, type WsClient } from "./lib/ws.ts";
import type {
  ConnectorInfo,
  Conversation,
  Message,
  Mode,
  Project,
  ServerEvent,
} from "./lib/types.ts";
import { MODE_LABEL } from "./lib/modes.ts";
import { ChatThread } from "./components/ChatThread.tsx";
import { Composer } from "./components/Composer.tsx";
import { ContextBar } from "./components/ContextBar.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import "./styles/workspace.css";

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
const EditorPanel = lazy(() =>
  import("./components/EditorPanel.tsx").then((module) => ({
    default: module.EditorPanel,
  })),
);
const ClassroomPanel = lazy(() =>
  import("./components/ClassroomPanel.tsx").then((module) => ({
    default: module.ClassroomPanel,
  })),
);
const MemoryPage = lazy(() =>
  import("./pages/Memory.tsx").then((module) => ({ default: module.MemoryPage })),
);

type WorkspaceView =
  | "workspace"
  | "projects"
  | "missions"
  | "code"
  | "classroom"
  | "memory"
  | "settings";

type AuthState = "checking" | "anon" | "authed";

interface AlertItem {
  id: string;
  text: string;
}

const WORKSPACE_MODES: Mode[] = [
  "boby",
  "direct",
  "discussion",
  "debate",
  "projet",
];

const NAV_ITEMS: ReadonlyArray<{
  id: WorkspaceView;
  label: string;
  icon: typeof MessageSquare;
}> = [
  { id: "workspace", label: "Espace de travail", icon: MessageSquare },
  { id: "projects", label: "Projets", icon: FolderKanban },
  { id: "missions", label: "Missions", icon: PlayCircle },
  { id: "code", label: "Code", icon: Code2 },
  { id: "classroom", label: "Classe", icon: GraduationCap },
  { id: "memory", label: "Mémoire", icon: Brain },
  { id: "settings", label: "Réglages", icon: Settings },
];

function isVisibleConnector(connector: ConnectorInfo): boolean {
  const hidden = (connector as ConnectorInfo & { hideFromCouncil?: boolean })
    .hideFromCouncil;
  return connector.id !== "mock" && hidden !== true;
}

function newestConversation(
  conversations: readonly Conversation[],
  projectId: string | null,
): Conversation | null {
  return (
    conversations
      .filter((conversation) => conversation.project_id === projectId)
      .sort(
        (left, right) =>
          Date.parse(right.updated_at || right.created_at) -
          Date.parse(left.updated_at || left.created_at),
      )[0] ?? null
  );
}

function LoadingPanel(): React.ReactElement {
  return <div className="ws-loading">Chargement du module…</div>;
}

export function WorkspaceApp(): React.ReactElement {
  const [authState, setAuthState] = useState<AuthState>("checking");
  const [activeView, setActiveView] = useState<WorkspaceView>("workspace");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [contextPath, setContextPath] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("boby");
  const [selected, setSelected] = useState<string[]>([]);
  const [judgeId, setJudgeId] = useState("");
  const [maxRounds, setMaxRounds] = useState(3);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [engineTick, setEngineTick] = useState(0);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [newProjectName, setNewProjectName] = useState("");
  const [creatingProject, setCreatingProject] = useState(false);

  const wsRef = useRef<WsClient | null>(null);
  const onEventRef = useRef<(event: ServerEvent) => void>(() => undefined);

  const visibleConnectors = useMemo(
    () => connectors.filter(isVisibleConnector),
    [connectors],
  );
  const onlineConnectors = useMemo(
    () =>
      visibleConnectors.filter(
        (connector) => connector.enabled && connector.health?.ok === true,
      ),
    [visibleConnectors],
  );
  const projectConversations = useMemo(
    () =>
      conversations
        .filter(
          (conversation) =>
            conversation.project_id === (currentProject?.id ?? null),
        )
        .sort(
          (left, right) =>
            Date.parse(right.updated_at || right.created_at) -
            Date.parse(left.updated_at || left.created_at),
        ),
    [conversations, currentProject],
  );

  const pushAlert = useCallback((text: string): void => {
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    setAlerts((current) => [...current, { id, text }]);
    window.setTimeout(() => {
      setAlerts((current) => current.filter((item) => item.id !== id));
    }, 6_000);
  }, []);

  const reloadConnectors = useCallback(async (): Promise<ConnectorInfo[]> => {
    const response = await api.connectors();
    const next = (response.connectors ?? []).filter(isVisibleConnector);
    setConnectors(next);
    setSelected((current) => {
      const valid = current.filter((id) =>
        next.some((connector) => connector.id === id && connector.enabled),
      );
      if (valid.length > 0) return valid;
      const healthy = next
        .filter((connector) => connector.enabled && connector.health?.ok)
        .map((connector) => connector.id);
      return healthy.length > 0
        ? healthy
        : next.filter((connector) => connector.enabled).map((connector) => connector.id);
    });
    setJudgeId((current) => {
      if (next.some((connector) => connector.id === current && connector.enabled)) {
        return current;
      }
      return (
        next.find((connector) => connector.enabled && connector.health?.ok)?.id ??
        next.find((connector) => connector.enabled)?.id ??
        ""
      );
    });
    return next;
  }, []);

  const reloadProjects = useCallback(async (): Promise<Project[]> => {
    const response = await api.listProjects();
    const next = (response.projects ?? []) as Project[];
    setProjects(next);
    return next;
  }, []);

  const reloadConversations = useCallback(async (): Promise<Conversation[]> => {
    const response = await api.listConversations();
    const next = response.conversations ?? [];
    setConversations(next);
    return next;
  }, []);

  const openConversation = useCallback(
    async (
      id: string,
      knownConversations: readonly Conversation[] = conversations,
    ): Promise<void> => {
      const response = await api.conversation(id);
      setConversationId(id);
      setMessages(response.messages ?? []);
      const conversation = knownConversations.find((item) => item.id === id);
      setContextPath(conversation?.context_path ?? null);
      if (conversation?.mode && WORKSPACE_MODES.includes(conversation.mode)) {
        setMode(conversation.mode);
      }
    },
    [conversations],
  );

  const createConversation = useCallback(
    async (project: Project | null = currentProject): Promise<void> => {
      const title = project
        ? `Travail — ${project.name}`
        : `Travail — ${new Date().toLocaleDateString("fr-FR")}`;
      const created = await api.createConversation(title, mode, project?.id ?? null);
      setConversationId(created.id);
      setMessages([]);
      if (project?.root_path) {
        const context = await api.setContext(created.id, project.root_path);
        setContextPath(context.ok ? context.contextPath : null);
      } else {
        setContextPath(null);
      }
      await reloadConversations();
      setActiveView("workspace");
    },
    [currentProject, mode, reloadConversations],
  );

  const activateProject = useCallback(
    async (project: Project | null): Promise<void> => {
      setCurrentProject(project);
      if (project) localStorage.setItem("boby.currentProjectId", project.id);
      else localStorage.removeItem("boby.currentProjectId");

      const latestConversations = await reloadConversations();
      const existing = newestConversation(latestConversations, project?.id ?? null);
      if (existing) await openConversation(existing.id, latestConversations);
      else await createConversation(project);
      setMobileOpen(false);
    },
    [createConversation, openConversation, reloadConversations],
  );

  useEffect(() => {
    void api
      .whoami()
      .then((response) => setAuthState(response.authenticated ? "authed" : "anon"))
      .catch(() => setAuthState("anon"));
  }, []);

  useEffect(() => {
    if (authState !== "authed") return;
    let cancelled = false;

    void (async () => {
      try {
        const [, projectList, conversationList] = await Promise.all([
          reloadConnectors(),
          reloadProjects(),
          reloadConversations(),
        ]);
        if (cancelled) return;

        const savedProjectId = localStorage.getItem("boby.currentProjectId");
        const initialProject =
          projectList.find((project) => project.id === savedProjectId) ??
          projectList[0] ??
          null;
        setCurrentProject(initialProject);

        const existing = newestConversation(
          conversationList,
          initialProject?.id ?? null,
        );
        if (existing) await openConversation(existing.id, conversationList);
        else await createConversation(initialProject);
      } catch (error) {
        if (!cancelled) pushAlert(`Initialisation impossible : ${String(error)}`);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authState, createConversation, openConversation, pushAlert, reloadConnectors, reloadConversations, reloadProjects]);

  useEffect(() => {
    if (authState !== "authed") return;
    onEventRef.current = onEvent;
    const client = connectWs((event) => onEventRef.current(event), setConnected);
    wsRef.current = client;
    return () => {
      client.close();
      wsRef.current = null;
    };
    // La connexion ne doit être recréée que lors d'un changement d'authentification.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  useEffect(() => {
    onEventRef.current = onEvent;
  });

  function onEvent(event: ServerEvent): void {
    if (event.type === "message.created") {
      setMessages((current) =>
        current.some((message) => message.id === event.message.id)
          ? current
          : [...current, event.message],
      );
    } else if (
      event.type === "message.chunk" ||
      event.type === "message.chunk.batch"
    ) {
      setMessages((current) =>
        current.map((message) =>
          message.id === event.messageId
            ? { ...message, content: message.content + event.delta }
            : message,
        ),
      );
    } else if (event.type === "message.thinking") {
      setMessages((current) =>
        current.map((message) =>
          message.id === event.messageId
            ? {
                ...message,
                thinking: `${message.thinking ?? ""}${event.delta}`,
              }
            : message,
        ),
      );
    } else if (event.type === "message.done") {
      setMessages((current) =>
        current.map((message) =>
          message.id === event.messageId
            ? {
                ...message,
                status: event.status,
                thinking:
                  event.thinking !== undefined
                    ? event.thinking
                    : message.thinking,
              }
            : message,
        ),
      );
    } else if (
      event.type === "turn.complete" ||
      event.type === "discussion.stopped"
    ) {
      setBusy(false);
    } else if (event.type === "engine.phase") {
      setEngineTick((current) => current + 1);
      if (event.status === "error") {
        pushAlert(`Mission en erreur (${event.phase}) : ${event.detail ?? ""}`);
      }
    } else if (event.type === "cooldown") {
      pushAlert(`${event.connectorName} temporairement indisponible (${event.reason}).`);
    } else if (event.type === "error") {
      setBusy(false);
      pushAlert(event.message);
    }
  }

  const login = async (token: string): Promise<{ ok: boolean; error?: string }> => {
    const result = await api.login(token);
    if (result.ok) setAuthState("authed");
    return result;
  };

  const logout = async (): Promise<void> => {
    await api.logout();
    wsRef.current?.close();
    setMessages([]);
    setConversationId(null);
    setAuthState("anon");
  };

  const send = (text: string): void => {
    if (!conversationId || !wsRef.current || selected.length === 0) {
      pushAlert("Sélectionne au moins une IA disponible.");
      return;
    }
    wsRef.current.send({
      type: "send",
      conversationId,
      mode,
      text,
      participantIds: selected,
      judgeId: judgeId || selected[0],
      maxRounds: mode === "discussion" ? maxRounds : undefined,
      shareThinking: mode === "discussion" || mode === "debate",
    });
    setBusy(true);
  };

  const stop = (): void => {
    if (!conversationId || !wsRef.current) return;
    wsRef.current.send({ type: "stop", conversationId });
  };

  const toggleConnector = (id: string): void => {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((connectorId) => connectorId !== id)
        : [...current, id],
    );
  };

  const selectAll = (): void => {
    const all = visibleConnectors
      .filter((connector) => connector.enabled && connector.health?.ok)
      .map((connector) => connector.id);
    const alreadyAll = all.length > 0 && all.every((id) => selected.includes(id));
    setSelected(alreadyAll ? [] : all);
  };

  const selectAllStrict = (): void => {
    setSelected(
      visibleConnectors
        .filter((connector) => connector.enabled && connector.health?.ok)
        .map((connector) => connector.id),
    );
  };

  const selectCoreCouncil = (): void => {
    const preferred = ["claude", "codex", "kimi", "gemini"];
    const available = preferred.filter((id) =>
      visibleConnectors.some(
        (connector) =>
          connector.id === id && connector.enabled && connector.health?.ok,
      ),
    );
    if (available.length === 0) {
      pushAlert("Le conseil principal n'est pas disponible.");
      return;
    }
    setSelected(available);
    setJudgeId(available[0] ?? "");
    setMode("discussion");
    setMaxRounds(3);
  };

  const setConversationContext = async (path: string): Promise<void> => {
    if (!conversationId) return;
    const result = await api.setContext(conversationId, path);
    if (result.ok) setContextPath(result.contextPath);
    else pushAlert(result.error ?? "Contexte refusé.");
  };

  const clearConversationContext = async (): Promise<void> => {
    if (!conversationId) return;
    const result = await api.setContext(conversationId, null);
    if (result.ok) setContextPath(null);
    else pushAlert(result.error ?? "Impossible d'effacer le contexte.");
  };

  const createProject = async (): Promise<void> => {
    const name = newProjectName.trim();
    if (!name || creatingProject) return;
    setCreatingProject(true);
    try {
      const project = (await api.createProject(name, null)) as Project & {
        error?: string;
      };
      if (project.error) throw new Error(project.error);
      setNewProjectName("");
      const nextProjects = await reloadProjects();
      const created = nextProjects.find((item) => item.id === project.id) ?? project;
      await activateProject(created);
    } catch (error) {
      pushAlert(`Création du projet impossible : ${String(error)}`);
    } finally {
      setCreatingProject(false);
    }
  };

  if (authState === "checking") {
    return <div className="ws-auth-loading">Vérification de la session…</div>;
  }
  if (authState === "anon") return <LoginScreen onLogin={login} />;

  return (
    <div className={`ws-shell${mobileOpen ? " ws-shell--mobile-open" : ""}`}>
      <button
        className="ws-backdrop"
        aria-label="Fermer le menu"
        onClick={() => setMobileOpen(false)}
      />

      <aside className="ws-sidebar">
        <div className="ws-brand">
          <div className="ws-brand__mark"><Bot size={20} /></div>
          <div>
            <strong>Boby</strong>
            <span>AI Workspace</span>
          </div>
          <button
            className="ws-sidebar__close"
            aria-label="Fermer le menu"
            onClick={() => setMobileOpen(false)}
          >
            <X size={18} />
          </button>
        </div>

        <nav className="ws-nav" aria-label="Navigation principale">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={activeView === item.id ? "is-active" : ""}
                onClick={() => {
                  setActiveView(item.id);
                  setMobileOpen(false);
                }}
              >
                <Icon size={17} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="ws-project-switcher">
          <label htmlFor="ws-project">Projet actif</label>
          <select
            id="ws-project"
            value={currentProject?.id ?? ""}
            onChange={(event) => {
              const project =
                projects.find((item) => item.id === event.target.value) ?? null;
              void activateProject(project);
            }}
          >
            <option value="">Sans projet</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          <div className="ws-project-create">
            <input
              value={newProjectName}
              placeholder="Nouveau projet"
              onChange={(event) => setNewProjectName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void createProject();
              }}
            />
            <button
              title="Créer le projet"
              aria-label="Créer le projet"
              disabled={!newProjectName.trim() || creatingProject}
              onClick={() => void createProject()}
            >
              <Plus size={16} />
            </button>
          </div>
        </div>

        {activeView === "workspace" && (
          <section className="ws-conversations">
            <div className="ws-section-title">
              <span>Conversations</span>
              <button
                aria-label="Nouvelle conversation"
                title="Nouvelle conversation"
                onClick={() => void createConversation()}
              >
                <Plus size={15} />
              </button>
            </div>
            <div className="ws-conversations__list">
              {projectConversations.map((conversation) => (
                <button
                  key={conversation.id}
                  className={conversation.id === conversationId ? "is-active" : ""}
                  title={conversation.title}
                  onClick={() => void openConversation(conversation.id)}
                >
                  <span>{conversation.title}</span>
                  <small>{MODE_LABEL[conversation.mode] ?? conversation.mode}</small>
                </button>
              ))}
              {projectConversations.length === 0 && (
                <p>Aucune conversation pour ce projet.</p>
              )}
            </div>
          </section>
        )}

        <div className="ws-sidebar__footer">
          <span className={connected ? "is-online" : "is-offline"} />
          {onlineConnectors.length}/{visibleConnectors.length} IA disponibles
        </div>
      </aside>

      <main className="ws-main">
        <header className="ws-topbar">
          <button
            className="ws-menu-button"
            aria-label="Ouvrir le menu"
            onClick={() => setMobileOpen(true)}
          >
            <Menu size={20} />
          </button>
          <div className="ws-topbar__title">
            <span>{NAV_ITEMS.find((item) => item.id === activeView)?.label}</span>
            <small>{currentProject?.name ?? "Sans projet"}</small>
          </div>
          <div className="ws-topbar__status">
            <span className={connected ? "is-online" : "is-offline"} />
            {connected ? "temps réel" : "reconnexion"}
          </div>
        </header>

        {activeView === "workspace" ? (
          <div className="ws-chat-layout">
            <div className="ws-chat-toolbar">
              <div className="ws-mode-control">
                <label htmlFor="ws-mode">Mode</label>
                <select
                  id="ws-mode"
                  value={mode}
                  onChange={(event) => setMode(event.target.value as Mode)}
                >
                  {WORKSPACE_MODES.map((item) => (
                    <option key={item} value={item}>
                      {MODE_LABEL[item]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="ws-agent-summary">
                {visibleConnectors.map((connector) => (
                  <button
                    key={connector.id}
                    className={selected.includes(connector.id) ? "is-selected" : ""}
                    disabled={!connector.enabled || connector.health?.ok !== true}
                    title={connector.health?.detail ?? connector.kind}
                    onClick={() => toggleConnector(connector.id)}
                  >
                    <span
                      className={connector.health?.ok ? "is-online" : "is-offline"}
                    />
                    {connector.displayName}
                  </button>
                ))}
              </div>
            </div>

            <ContextBar
              contextPath={contextPath}
              busy={false}
              onSet={setConversationContext}
              onClear={clearConversationContext}
            />

            <div className="ws-chat-scroll">
              {messages.length > 0 ? (
                <ChatThread messages={messages} />
              ) : (
                <div className="ws-empty-state">
                  <Bot size={42} />
                  <h1>Ton espace de travail multi-IA</h1>
                  <p>
                    Donne un objectif. Boby mobilise Claude, Codex, Gemini, Kimi
                    ou ton modèle local selon la mission, tout en conservant le
                    projet et la mémoire utiles.
                  </p>
                  <div className="ws-empty-state__actions">
                    <button onClick={selectCoreCouncil}>Réunir le conseil</button>
                    <button onClick={() => setActiveView("projects")}>
                      Ouvrir le projet
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="ws-composer">
              <Composer
                connectors={visibleConnectors}
                selected={selected}
                mode={mode}
                judgeId={judgeId}
                busy={busy}
                maxRounds={maxRounds}
                onToggle={toggleConnector}
                onSelectAll={selectAll}
                onSelectAllStrict={selectAllStrict}
                onSelectCoreCouncil={selectCoreCouncil}
                onJudge={setJudgeId}
                onSend={send}
                onMaxRounds={setMaxRounds}
                onStop={stop}
                onSetContext={setConversationContext}
                onCommand={(command) => {
                  if (command === "clear") void createConversation();
                  else pushAlert(`Commande /${command} non disponible dans Workspace V1.`);
                }}
              />
            </div>
          </div>
        ) : (
          <section className="ws-panel">
            <Suspense fallback={<LoadingPanel />}>
              {activeView === "projects" ? (
                <ProjectWorkspace />
              ) : activeView === "missions" ? (
                <EngineRunsPanel
                  conversationId={conversationId}
                  refreshTick={engineTick}
                  onStarted={(id) => {
                    setActiveView("workspace");
                    void openConversation(id);
                  }}
                  onClose={() => setActiveView("workspace")}
                />
              ) : activeView === "code" ? (
                <EditorPanel />
              ) : activeView === "classroom" ? (
                <ClassroomPanel />
              ) : activeView === "memory" ? (
                <MemoryPage />
              ) : (
                <WorkspaceSettings
                  connectors={visibleConnectors}
                  onRefresh={() => void reloadConnectors()}
                  onToggle={async (connector) => {
                    await api.killSwitch(connector.id, connector.enabled);
                    await reloadConnectors();
                  }}
                  onLogout={logout}
                />
              )}
            </Suspense>
          </section>
        )}
      </main>

      <div className="ws-alerts" aria-live="polite">
        {alerts.map((alert) => (
          <div key={alert.id}>{alert.text}</div>
        ))}
      </div>
    </div>
  );
}

function WorkspaceSettings(props: {
  connectors: ConnectorInfo[];
  onRefresh: () => void;
  onToggle: (connector: ConnectorInfo) => Promise<void>;
  onLogout: () => Promise<void>;
}): React.ReactElement {
  return (
    <div className="ws-settings">
      <div className="ws-panel-heading">
        <div>
          <h1>Connexions et santé</h1>
          <p>
            Workspace utilise les abonnements CLI/OAuth et Ollama local. Aucun
            connecteur API facturé à l'usage n'est chargé dans le conseil.
          </p>
        </div>
        <button onClick={props.onRefresh}>
          <RefreshCw size={16} /> Actualiser
        </button>
      </div>

      <div className="ws-settings-grid">
        {props.connectors.map((connector) => (
          <article key={connector.id}>
            <div>
              <span className={connector.health?.ok ? "is-online" : "is-offline"} />
              <strong>{connector.displayName}</strong>
            </div>
            <p>{connector.health?.detail ?? "État non vérifié."}</p>
            <footer>
              <code>{connector.kind}</code>
              <button onClick={() => void props.onToggle(connector)}>
                {connector.enabled ? "Désactiver" : "Activer"}
              </button>
            </footer>
          </article>
        ))}
      </div>

      <div className="ws-settings-actions">
        <a href="#legacy">Ouvrir l'ancienne interface</a>
        <button className="is-danger" onClick={() => void props.onLogout()}>
          Se déconnecter
        </button>
      </div>
    </div>
  );
}
