import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { api, type Settings } from "./lib/api.ts";
import { resolveCoreCouncilIds } from "./lib/council_preset.ts";
import { totalTokenCount } from "./lib/pricing.ts";
import type {
  ConnectorInfo,
  Conversation,
  Message,
  Mode,
  Project,
  ServerEvent,
} from "./lib/types.ts";
import { visibleWorkspaceConnectors } from "./lib/workspace.ts";
import { connectWs, type WsClient } from "./lib/ws.ts";
import type { ActivityEvent } from "./components/ActivityFeed.tsx";
import { ClaudeShell } from "./components/claude/ClaudeShell.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import type { NavId } from "./components/NavDock.tsx";
import { WorkspacePalette } from "./components/workspace/WorkspacePalette.tsx";
import { playCooldownSound, playErrorSound, playSuccessSound } from "./lib/sounds.ts";

const SettingsPanel = lazy(() =>
  import("./components/SettingsPanel.tsx").then((module) => ({
    default: module.SettingsPanel,
  })),
);
const ClassroomPanel = lazy(() =>
  import("./components/ClassroomPanel.tsx").then((module) => ({
    default: module.ClassroomPanel,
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
const MemoryPage = lazy(() =>
  import("./pages/Memory.tsx").then((module) => ({
    default: module.MemoryPage,
  })),
);
const ProjectDashboard = lazy(() =>
  import("./components/ProjectDashboard.tsx").then((module) => ({
    default: module.ProjectDashboard,
  })),
);

const PanelFallback = (): React.ReactElement => (
  <div style={{ padding: 24, color: "var(--fg-muted)" }}>Chargement…</div>
);

interface AlertItem {
  id: string;
  text: string;
}

function newestConversationForProject(
  conversations: readonly Conversation[],
  projectId: string | null,
): Conversation | null {
  return conversations.find((conversation) => conversation.project_id === projectId) ?? null;
}

function selectableConnectors(connectors: readonly ConnectorInfo[]): ConnectorInfo[] {
  return visibleWorkspaceConnectors(connectors).filter(
    (connector) => connector.health?.ok !== false,
  );
}

export function WorkspaceApp(): React.ReactElement {
  const [authState, setAuthState] = useState<"checking" | "anon" | "authed">("checking");
  const [booting, setBooting] = useState(false);
  const [connected, setConnected] = useState(false);
  const [activeNav, setActiveNav] = useState<NavId>("chats");
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [judgeId, setJudgeId] = useState("");
  const [mode, setMode] = useState<Mode>("direct");
  const [busy, setBusy] = useState(false);
  const [maxRounds, setMaxRounds] = useState(2);

  const [projects, setProjects] = useState<Project[]>([]);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);

  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [engineTick, setEngineTick] = useState(0);

  const wsRef = useRef<WsClient | null>(null);
  const conversationRequestRef = useRef(0);

  const pushAlert = useCallback((text: string): void => {
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    setAlerts((current) => [...current, { id, text }]);
    window.setTimeout(() => {
      setAlerts((current) => current.filter((alert) => alert.id !== id));
    }, 6_000);
  }, []);

  const pushActivity = useCallback(
    (event: Omit<ActivityEvent, "id" | "ts">): void => {
      const entry: ActivityEvent = {
        ...event,
        id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
        ts: Date.now(),
      };
      setActivityEvents((current) => [...current, entry].slice(-200));
    },
    [],
  );

  const reloadConnectors = useCallback(async (): Promise<ConnectorInfo[]> => {
    const response = await api.connectors();
    const next = response.connectors ?? [];
    setConnectors(next);
    return next;
  }, []);

  const reloadProjects = useCallback(async (): Promise<Project[]> => {
    const response = await api.listProjects();
    const next = response.projects ?? [];
    setProjects(next);
    return next;
  }, []);

  const reloadConversations = useCallback(async (): Promise<Conversation[]> => {
    const response = await api.listConversations();
    const next = response.conversations ?? [];
    setConversations(next);
    return next;
  }, []);

  const applyConversationMetadata = useCallback(
    (
      id: string,
      knownConversations: readonly Conversation[],
      knownProjects: readonly Project[],
    ): void => {
      const conversation = knownConversations.find((entry) => entry.id === id);
      if (!conversation) return;
      setMode(conversation.mode);
      const project = conversation.project_id
        ? knownProjects.find((entry) => entry.id === conversation.project_id) ?? null
        : null;
      setCurrentProject(project);
      if (project) {
        localStorage.setItem("boby.currentProjectId", project.id);
      } else {
        localStorage.removeItem("boby.currentProjectId");
      }
    },
    [],
  );

  const openConversation = useCallback(
    async (
      id: string,
      knownConversations: readonly Conversation[] = conversations,
      knownProjects: readonly Project[] = projects,
    ): Promise<void> => {
      const requestId = ++conversationRequestRef.current;
      setBusy(true);
      try {
        const response = await api.conversation(id);
        if (requestId !== conversationRequestRef.current) return;
        setConversationId(id);
        setMessages(response.messages ?? []);
        applyConversationMetadata(id, knownConversations, knownProjects);
      } catch (error) {
        if (requestId !== conversationRequestRef.current) return;
        pushAlert(`Conversation inaccessible : ${String(error)}`);
      } finally {
        if (requestId === conversationRequestRef.current) setBusy(false);
      }
    },
    [applyConversationMetadata, conversations, projects, pushAlert],
  );

  const createConversation = useCallback(async (): Promise<void> => {
    const timestamp = new Date().toLocaleTimeString("fr-FR", {
      hour: "2-digit",
      minute: "2-digit",
    });
    const title = currentProject
      ? `Mission ${timestamp} — ${currentProject.name}`
      : `Mission ${timestamp}`;
    try {
      const created = await api.createConversation(
        title,
        mode,
        currentProject?.id ?? null,
      );
      if (currentProject?.root_path) {
        const context = await api.setContext(created.id, currentProject.root_path);
        if (!context.ok) pushAlert(context.error ?? "Contexte projet refusé.");
      }
      const nextConversations = await reloadConversations();
      await openConversation(created.id, nextConversations, projects);
      setActiveNav("chats");
    } catch (error) {
      pushAlert(`Création de mission impossible : ${String(error)}`);
    }
  }, [currentProject, mode, openConversation, projects, pushAlert, reloadConversations]);

  const switchProject = useCallback(
    async (project: Project): Promise<void> => {
      setCurrentProject(project);
      localStorage.setItem("boby.currentProjectId", project.id);
      const nextConversations = await reloadConversations();
      const existing = newestConversationForProject(nextConversations, project.id);
      if (existing) {
        await openConversation(existing.id, nextConversations, projects);
      } else {
        const created = await api.createConversation(
          `Mission — ${project.name}`,
          mode,
          project.id,
        );
        if (project.root_path) {
          const context = await api.setContext(created.id, project.root_path);
          if (!context.ok) pushAlert(context.error ?? "Contexte projet refusé.");
        }
        const refreshed = await reloadConversations();
        await openConversation(created.id, refreshed, projects);
      }
      setActiveNav("chats");
    },
    [mode, openConversation, projects, pushAlert, reloadConversations],
  );

  const clearProject = useCallback(async (): Promise<void> => {
    setCurrentProject(null);
    localStorage.removeItem("boby.currentProjectId");
    const nextConversations = await reloadConversations();
    const existing = newestConversationForProject(nextConversations, null);
    if (existing) {
      await openConversation(existing.id, nextConversations, projects);
    } else {
      const created = await api.createConversation("Mission", mode, null);
      const refreshed = await reloadConversations();
      await openConversation(created.id, refreshed, projects);
    }
    setActiveNav("chats");
  }, [mode, openConversation, projects, reloadConversations]);

  const handleServerEvent = useCallback(
    (event: ServerEvent): void => {
      if (event.type === "message.created") {
        setMessages((current) => current.some((message) => message.id === event.message.id)
          ? current
          : [...current, event.message]);
        pushActivity({
          kind: "msg",
          actor: event.message.author_name,
          text: event.message.role === "user" ? "mission envoyée" : "réponse démarrée",
        });
      } else if (event.type === "message.chunk" || event.type === "message.chunk.batch") {
        setMessages((current) => current.map((message) => message.id === event.messageId
          ? { ...message, content: message.content + event.delta }
          : message));
      } else if (event.type === "message.thinking") {
        setMessages((current) => current.map((message) => message.id === event.messageId
          ? { ...message, thinking: (message.thinking ?? "") + event.delta }
          : message));
      } else if (event.type === "message.done") {
        setMessages((current) => current.map((message) => message.id === event.messageId
          ? {
              ...message,
              status: event.status,
              thinking: event.thinking !== undefined ? event.thinking : message.thinking,
            }
          : message));
      } else if (event.type === "turn.complete") {
        setBusy(false);
        pushActivity({ kind: "turn", text: "tour terminé" });
      } else if (event.type === "discussion.stopped") {
        setBusy(false);
        pushActivity({ kind: "system", text: "discussion arrêtée" });
      } else if (event.type === "error") {
        setBusy(false);
        pushAlert(event.message);
        pushActivity({ kind: "error", text: event.message });
        playErrorSound();
      } else if (event.type === "cooldown") {
        pushAlert(`${event.connectorName} en pause (${event.reason}).`);
        pushActivity({
          kind: "error",
          actor: event.connectorName,
          text: `pause temporaire (${event.reason})`,
        });
        playCooldownSound();
      } else if (event.type === "executor.log") {
        pushActivity({
          kind: "wo",
          text: `${event.stream} · ${event.line.slice(0, 180)}`,
        });
      } else if (event.type === "executor.status") {
        pushActivity({ kind: "wo", text: `exécution ${event.status}` });
        if (event.status === "done") playSuccessSound();
        if (event.status === "error") playErrorSound();
      } else if (event.type === "engine.phase") {
        setEngineTick((current) => current + 1);
        pushActivity({
          kind: event.status === "error" ? "error" : "wo",
          text: `${event.phase} · ${event.status}${event.detail ? ` — ${event.detail.slice(0, 160)}` : ""}`,
        });
      } else if (event.type === "routing.classified") {
        pushActivity({
          kind: "system",
          text: `routage ${event.kind}/${event.risk} vers ${event.mode}`,
        });
      } else if (event.type === "routing.requires_approval") {
        pushActivity({
          kind: "system",
          text: `approbation requise · ${event.reason.slice(0, 140)}`,
        });
      } else if (event.type === "search.grounding") {
        pushActivity({
          kind: "system",
          text: `${event.sourceCount} source(s) de recherche injectée(s)${event.flagged ? " · contenu signalé" : ""}`,
        });
      }
    },
    [pushActivity, pushAlert],
  );

  useEffect(() => {
    void api.whoami().then((response) => {
      setAuthState(response.authenticated ? "authed" : "anon");
    }).catch(() => setAuthState("anon"));
  }, []);

  useEffect(() => {
    if (authState !== "authed") return;
    const client = connectWs(handleServerEvent, (isConnected) => {
      setConnected(isConnected);
      if (!isConnected) setBusy(false);
    });
    wsRef.current = client;
    return () => {
      client.close();
      if (wsRef.current === client) wsRef.current = null;
    };
  }, [authState, handleServerEvent]);

  useEffect(() => {
    if (authState !== "authed") return;
    let cancelled = false;
    setBooting(true);

    void (async () => {
      try {
        const [nextConnectors, nextSettings, nextProjects, nextConversations] = await Promise.all([
          reloadConnectors(),
          api.settings(),
          reloadProjects(),
          reloadConversations(),
        ]);
        if (cancelled) return;
        setSettings(nextSettings);

        const ready = selectableConnectors(nextConnectors).filter(
          (connector) => connector.health?.ok === true,
        );
        const initialSelection = ready[0] ? [ready[0].id] : [];
        setSelected(initialSelection);
        setJudgeId(initialSelection[0] ?? "");

        const storedProjectId = localStorage.getItem("boby.currentProjectId");
        const initialProject = nextProjects.find((project) => project.id === storedProjectId)
          ?? nextProjects[0]
          ?? null;
        setCurrentProject(initialProject);

        const initialConversation = newestConversationForProject(
          nextConversations,
          initialProject?.id ?? null,
        ) ?? nextConversations[0] ?? null;

        if (initialConversation) {
          const response = await api.conversation(initialConversation.id);
          if (cancelled) return;
          setConversationId(initialConversation.id);
          setMessages(response.messages ?? []);
          applyConversationMetadata(
            initialConversation.id,
            nextConversations,
            nextProjects,
          );
        } else {
          const created = await api.createConversation(
            initialProject ? `Mission — ${initialProject.name}` : "Mission",
            "direct",
            initialProject?.id ?? null,
          );
          if (initialProject?.root_path) {
            await api.setContext(created.id, initialProject.root_path);
          }
          const refreshed = await reloadConversations();
          if (cancelled) return;
          setConversationId(created.id);
          setMessages([]);
          applyConversationMetadata(created.id, refreshed, nextProjects);
        }
      } catch (error) {
        if (!cancelled) pushAlert(`Initialisation incomplète : ${String(error)}`);
      } finally {
        if (!cancelled) setBooting(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    applyConversationMetadata,
    authState,
    pushAlert,
    reloadConnectors,
    reloadConversations,
    reloadProjects,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const send = useCallback((text: string): void => {
    if (!conversationId || !wsRef.current || !connected) {
      pushAlert("Le workspace n’est pas connecté au serveur.");
      return;
    }
    const allowedIds = new Set(selectableConnectors(connectors).map((connector) => connector.id));
    const participants = selected.filter((id) => allowedIds.has(id));
    if (participants.length === 0) {
      pushAlert("Sélectionne au moins une IA disponible.");
      return;
    }
    wsRef.current.send({
      type: "send",
      conversationId,
      mode,
      text,
      participantIds: participants,
      judgeId: participants.includes(judgeId) ? judgeId : participants[0],
      maxRounds: mode === "discussion" ? maxRounds : undefined,
    });
    setBusy(true);
  }, [
    connected,
    connectors,
    conversationId,
    judgeId,
    maxRounds,
    mode,
    pushAlert,
    selected,
  ]);

  const stop = useCallback((): void => {
    if (!conversationId || !wsRef.current) return;
    wsRef.current.send({ type: "stop", conversationId });
  }, [conversationId]);

  const toggleConnector = useCallback((id: string): void => {
    const selectable = selectableConnectors(connectors).some((connector) => connector.id === id);
    if (!selectable) return;
    setSelected((current) => current.includes(id)
      ? current.filter((entry) => entry !== id)
      : [...current, id]);
  }, [connectors]);

  const selectAll = useCallback((): void => {
    const ids = selectableConnectors(connectors).map((connector) => connector.id);
    setSelected((current) => ids.length > 0 && ids.every((id) => current.includes(id)) ? [] : ids);
  }, [connectors]);

  const selectAllStrict = useCallback((): void => {
    setSelected(selectableConnectors(connectors).map((connector) => connector.id));
  }, [connectors]);

  const selectCoreCouncil = useCallback((): void => {
    const ids = resolveCoreCouncilIds(selectableConnectors(connectors));
    setSelected(ids);
    setJudgeId(ids[0] ?? "");
  }, [connectors]);

  const setContext = useCallback(async (path: string): Promise<void> => {
    if (!conversationId) return;
    const response = await api.setContext(conversationId, path);
    if (!response.ok) {
      pushAlert(response.error ?? "Contexte refusé.");
      return;
    }
    pushAlert("Contexte local associé à la mission.");
  }, [conversationId, pushAlert]);

  const killConnector = useCallback(async (id: string, killed: boolean): Promise<void> => {
    await api.killSwitch(id, killed);
    const next = await reloadConnectors();
    const allowed = new Set(selectableConnectors(next).map((connector) => connector.id));
    setSelected((current) => current.filter((entry) => allowed.has(entry)));
  }, [reloadConnectors]);

  const addAllowedRoot = useCallback(async (path: string): Promise<void> => {
    const response = await api.addAllowedRoot(path);
    if (!response.ok) {
      pushAlert("Impossible d’autoriser ce dossier.");
      return;
    }
    setSettings((current) => current
      ? { ...current, allowedRoots: response.allowedRoots }
      : current);
  }, [pushAlert]);

  const toggleAutoVerify = useCallback(async (): Promise<void> => {
    const response = await api.setAutoVerify(!(settings?.autoVerify ?? true));
    if (response.ok) {
      setSettings((current) => current
        ? { ...current, autoVerify: response.autoVerify }
        : current);
    }
  }, [settings?.autoVerify]);

  const logout = useCallback(async (): Promise<void> => {
    await api.logout();
    wsRef.current?.close();
    setAuthState("anon");
    setConnected(false);
    setConversationId(null);
    setMessages([]);
  }, []);

  const handleCommand = useCallback(async (command: string): Promise<void> => {
    if (command === "clear") {
      await createConversation();
    } else if (command === "verify") {
      await toggleAutoVerify();
      pushAlert("Vérification croisée mise à jour.");
    } else if (command === "wo") {
      setActiveNav("engine-runs");
    } else {
      pushAlert(`Commande non disponible dans le workspace : /${command}`);
    }
  }, [createConversation, pushAlert, toggleAutoVerify]);

  const selectNav = useCallback((next: NavId): void => {
    if (activeNav === "projects" && next !== "projects") {
      void reloadProjects();
    }
    setActiveNav(next);
  }, [activeNav, reloadProjects]);

  const tokenCount = useMemo(() => totalTokenCount(messages), [messages]);

  let panel: ReactNode = null;
  if (activeNav === "projects") {
    panel = <Suspense fallback={<PanelFallback />}><ProjectDashboard /></Suspense>;
  } else if (activeNav === "engine-runs") {
    panel = (
      <Suspense fallback={<PanelFallback />}>
        <EngineRunsPanel
          conversationId={conversationId}
          refreshTick={engineTick}
          onClose={() => setActiveNav("chats")}
          onStarted={(id) => void openConversation(id)}
        />
      </Suspense>
    );
  } else if (activeNav === "editor") {
    panel = <Suspense fallback={<PanelFallback />}><EditorPanel /></Suspense>;
  } else if (activeNav === "classroom") {
    panel = <Suspense fallback={<PanelFallback />}><ClassroomPanel /></Suspense>;
  } else if (activeNav === "memory") {
    panel = <Suspense fallback={<PanelFallback />}><MemoryPage /></Suspense>;
  } else if (activeNav === "settings") {
    panel = (
      <Suspense fallback={<PanelFallback />}>
        <SettingsPanel
          connectors={connectors}
          settings={settings}
          onKill={killConnector}
          onRefresh={reloadConnectors}
          onAddRoot={addAllowedRoot}
          onToggleVerify={toggleAutoVerify}
          onLogout={logout}
          onClose={() => setActiveNav("chats")}
        />
      </Suspense>
    );
  }

  if (authState === "checking" || (authState === "authed" && booting)) {
    return <div className="login__busy">Initialisation de Boby Workspace…</div>;
  }

  if (authState === "anon") {
    return (
      <LoginScreen
        onLogin={async (token) => {
          const response = await api.login(token);
          if (response.ok) setAuthState("authed");
          return response;
        }}
      />
    );
  }

  return (
    <ClaudeShell
      activeNav={activeNav}
      onSelectNav={selectNav}
      alertCount={alerts.length}
      conversations={conversations}
      conversationId={conversationId}
      onSelectConversation={(id) => void openConversation(id)}
      onCreateConversation={() => void createConversation()}
      projects={projects}
      currentProject={currentProject}
      onSwitchProject={(project) => void switchProject(project)}
      onClearProject={() => void clearProject()}
      mode={mode}
      onSwitchMode={setMode}
      messages={messages}
      connectors={connectors}
      selected={selected}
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
      onSetContext={setContext}
      onCommand={(command) => void handleCommand(command)}
      tokenCount={tokenCount}
      sessionCost={0}
      wsConnected={connected}
      activityEvents={activityEvents}
      historicalCosts={[]}
      dailyBudget={0}
      onOpenSearch={() => setPaletteOpen(true)}
      legacyPanel={panel}
      overlaySlot={(
        <WorkspacePalette
          open={paletteOpen}
          projects={projects}
          conversations={conversations}
          mode={mode}
          onClose={() => setPaletteOpen(false)}
          onSelectConversation={(id) => openConversation(id)}
          onSwitchProject={(project) => switchProject(project)}
          onSwitchMode={setMode}
          onNewConversation={createConversation}
          onOpenExecutions={() => setActiveNav("engine-runs")}
          onOpenSettings={() => setActiveNav("settings")}
        />
      )}
      alertsSlot={(
        <div className="alerts">
          {alerts.map((alert) => (
            <div className="alert" key={alert.id}>{alert.text}</div>
          ))}
        </div>
      )}
    />
  );
}
