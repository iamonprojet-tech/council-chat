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
import { connectWs, type WsClient } from "./lib/ws.ts";
import type { ActivityEvent } from "./components/ActivityFeed.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import type { NavId } from "./components/NavDock.tsx";
import { ClaudeShell } from "./components/claude/ClaudeShell.tsx";

const ClassroomPanel = lazy(() =>
  import("./components/ClassroomPanel.tsx").then((module) => ({
    default: module.ClassroomPanel,
  })),
);
const EditorPanel = lazy(() =>
  import("./components/EditorPanel.tsx").then((module) => ({
    default: module.EditorPanel,
  })),
);
const EngineRunsPanel = lazy(() =>
  import("./components/EngineRunsPanel.tsx").then((module) => ({
    default: module.EngineRunsPanel,
  })),
);
const ProjectDashboard = lazy(() =>
  import("./components/ProjectDashboard.tsx").then((module) => ({
    default: module.ProjectDashboard,
  })),
);
const SettingsPanel = lazy(() =>
  import("./components/SettingsPanel.tsx").then((module) => ({
    default: module.SettingsPanel,
  })),
);
const MemoryPage = lazy(() =>
  import("./pages/Memory.tsx").then((module) => ({
    default: module.MemoryPage,
  })),
);

const LazyFallback = (): React.ReactElement => (
  <div style={{ padding: 24, color: "var(--muted, #888)", fontSize: 13 }}>
    Chargement de l’espace…
  </div>
);

function visibleEnabled(connectors: readonly ConnectorInfo[]): ConnectorInfo[] {
  return connectors.filter(
    (connector) => connector.enabled && connector.id !== "mock",
  );
}

function initialSelection(connectors: readonly ConnectorInfo[]): string[] {
  const visible = visibleEnabled(connectors);
  const healthy = visible.find((connector) => connector.health?.ok === true);
  return healthy ? [healthy.id] : visible[0] ? [visible[0].id] : [];
}

function createEvent(
  kind: ActivityEvent["kind"],
  text: string,
  actor?: string,
): ActivityEvent {
  return {
    id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
    ts: Date.now(),
    kind,
    actor,
    text,
  };
}

export function WorkspaceApp(): React.ReactElement {
  const [authState, setAuthState] = useState<"checking" | "anon" | "authed">(
    "checking",
  );
  const [connected, setConnected] = useState(false);
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [mode, setMode] = useState<Mode>("direct");
  const [selected, setSelected] = useState<string[]>([]);
  const [judgeId, setJudgeId] = useState("");
  const [maxRounds, setMaxRounds] = useState(3);
  const [busy, setBusy] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [contextPath, setContextPath] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<NavId>("chats");
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [alerts, setAlerts] = useState<Array<{ id: string; text: string }>>([]);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [engineTick, setEngineTick] = useState(0);

  const wsRef = useRef<WsClient | null>(null);
  const eventRef = useRef<(event: ServerEvent) => void>(() => undefined);
  const conversationIdRef = useRef<string | null>(null);
  conversationIdRef.current = conversationId;

  const pushActivity = useCallback(
    (kind: ActivityEvent["kind"], text: string, actor?: string): void => {
      setActivityEvents((current) => [
        ...current.slice(-99),
        createEvent(kind, text, actor),
      ]);
    },
    [],
  );

  const pushAlert = useCallback((text: string): void => {
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
    setAlerts((current) => [...current.slice(-4), { id, text }]);
    window.setTimeout(() => {
      setAlerts((current) => current.filter((alert) => alert.id !== id));
    }, 6500);
  }, []);

  const reloadConnectors = useCallback(async (): Promise<ConnectorInfo[]> => {
    const result = await api.connectors();
    const next = result.connectors ?? [];
    setConnectors(next);
    return next;
  }, []);

  const reloadAllConnectorHealth = useCallback(async (): Promise<void> => {
    const base = await reloadConnectors();
    const checked = await Promise.all(
      base.map(async (connector) => {
        if (!connector.enabled || connector.id === "mock") return connector;
        try {
          return await api.connectorHealth(connector.id);
        } catch {
          return connector;
        }
      }),
    );
    setConnectors(checked);
    setSelected((current) =>
      current.filter((id) =>
        checked.some((connector) => connector.id === id && connector.enabled),
      ),
    );
  }, [reloadConnectors]);

  const reloadConversations = useCallback(async (): Promise<Conversation[]> => {
    const result = await api.listConversations();
    const next = result.conversations ?? [];
    setConversations(next);
    return next;
  }, []);

  const loadConversation = useCallback(
    async (id: string, knownConversations?: readonly Conversation[]): Promise<void> => {
      setBusy(true);
      try {
        const result = await api.conversation(id);
        setConversationId(id);
        setMessages(result.messages ?? []);
        const known = knownConversations ?? conversations;
        const row = known.find((conversation) => conversation.id === id);
        setContextPath(row?.context_path ?? null);
      } catch (error) {
        pushAlert(`Conversation inaccessible : ${String(error)}`);
      } finally {
        setBusy(false);
      }
    },
    [conversations, pushAlert],
  );

  const createConversation = useCallback(
    async (project = currentProject): Promise<string | null> => {
      try {
        const title = project ? `Mission — ${project.name}` : "Nouvelle mission";
        const created = await api.createConversation(title, mode, project?.id ?? null);
        setConversationId(created.id);
        setMessages([]);
        setContextPath(project?.root_path ?? null);
        if (project?.root_path) {
          await api.setContext(created.id, project.root_path);
        }
        await reloadConversations();
        setActiveNav("chats");
        return created.id;
      } catch (error) {
        pushAlert(`Création impossible : ${String(error)}`);
        return null;
      }
    },
    [currentProject, mode, pushAlert, reloadConversations],
  );

  const switchProject = useCallback(
    async (project: Project): Promise<void> => {
      setCurrentProject(project);
      localStorage.setItem("boby.currentProjectId", project.id);
      const nextConversations = await reloadConversations();
      const projectConversation = nextConversations.find(
        (conversation) => conversation.project_id === project.id,
      );
      if (projectConversation) {
        await loadConversation(projectConversation.id, nextConversations);
      } else {
        await createConversation(project);
      }
      setActiveNav("chats");
    },
    [createConversation, loadConversation, reloadConversations],
  );

  const clearProject = useCallback(async (): Promise<void> => {
    setCurrentProject(null);
    localStorage.removeItem("boby.currentProjectId");
    const nextConversations = await reloadConversations();
    const generalConversation = nextConversations.find(
      (conversation) => conversation.project_id === null,
    );
    if (generalConversation) {
      await loadConversation(generalConversation.id, nextConversations);
    } else {
      await createConversation(null);
    }
    setActiveNav("chats");
  }, [createConversation, loadConversation, reloadConversations]);

  const handleLogin = useCallback(
    async (token: string): Promise<{ ok: boolean; error?: string }> => {
      const result = await api.login(token);
      if (result.ok) setAuthState("authed");
      return result;
    },
    [],
  );

  const handleLogout = useCallback(async (): Promise<void> => {
    await api.logout();
    wsRef.current?.close();
    wsRef.current = null;
    setMessages([]);
    setConversationId(null);
    setAuthState("anon");
  }, []);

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
        const [connectorResult, settingsResult, projectResult, conversationResult] =
          await Promise.all([
            api.connectors(),
            api.settings(),
            api.listProjects(),
            api.listConversations(),
          ]);
        if (cancelled) return;

        const nextConnectors = connectorResult.connectors ?? [];
        const nextProjects = projectResult.projects ?? [];
        const nextConversations = conversationResult.conversations ?? [];
        setConnectors(nextConnectors);
        setSettings(settingsResult);
        setProjects(nextProjects);
        setConversations(nextConversations);

        const firstSelection = initialSelection(nextConnectors);
        setSelected(firstSelection);
        setJudgeId(firstSelection[0] ?? "");

        const storedProjectId = localStorage.getItem("boby.currentProjectId");
        const project =
          nextProjects.find((candidate) => candidate.id === storedProjectId) ??
          nextProjects[0] ??
          null;
        setCurrentProject(project);

        const existing = nextConversations.find(
          (conversation) => conversation.project_id === (project?.id ?? null),
        );
        if (existing) {
          await loadConversation(existing.id, nextConversations);
        } else {
          await createConversation(project);
        }
      } catch (error) {
        if (!cancelled) pushAlert(`Initialisation incomplète : ${String(error)}`);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authState, createConversation, loadConversation, pushAlert]);

  useEffect(() => {
    if (authState !== "authed") return;
    const ws = connectWs(
      (event) => eventRef.current(event),
      setConnected,
    );
    wsRef.current = ws;
    return () => {
      ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [authState]);

  eventRef.current = (event: ServerEvent): void => {
    if (event.type === "message.created") {
      if (event.message.conversation_id !== conversationIdRef.current) return;
      setMessages((current) =>
        current.some((message) => message.id === event.message.id)
          ? current
          : [...current, event.message],
      );
      pushActivity(
        "msg",
        event.message.role === "user" ? "prompt envoyé" : "réponse démarrée",
        event.message.author_name,
      );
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
      pushActivity("turn", "tour terminé");
      return;
    }

    if (event.type === "discussion.stopped") {
      if (event.conversationId === conversationIdRef.current) setBusy(false);
      pushActivity("system", "discussion arrêtée");
      return;
    }

    if (event.type === "cooldown") {
      pushAlert(`${event.connectorName} est temporairement indisponible (${event.reason}).`);
      pushActivity("error", `cooldown : ${event.reason}`, event.connectorName);
      return;
    }

    if (event.type === "error") {
      setBusy(false);
      pushAlert(event.message);
      pushActivity("error", event.message);
      return;
    }

    if (event.type === "engine.phase") {
      setEngineTick((current) => current + 1);
      pushActivity(
        "wo",
        `${event.phase} · ${event.status}${event.detail ? ` — ${event.detail.slice(0, 160)}` : ""}`,
      );
      return;
    }

    if (event.type === "routing.classified") {
      pushActivity("system", `routage ${event.kind}/${event.risk} → ${event.mode}`);
      return;
    }

    if (event.type === "routing.requires_approval") {
      pushActivity("system", `approbation requise : ${event.reason.slice(0, 140)}`);
      return;
    }

    if (event.type === "search.grounding") {
      pushActivity(
        "system",
        `${event.sourceCount} source(s) injectée(s)${event.flagged ? " · contenu signalé" : ""}`,
      );
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandPaletteOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const send = useCallback(
    (text: string): void => {
      if (!conversationId || !wsRef.current || busy) return;
      const participants = selected.filter((id) =>
        connectors.some((connector) => connector.id === id && connector.enabled),
      );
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
        judgeId: judgeId || participants[0],
        maxRounds: mode === "discussion" ? maxRounds : undefined,
        shareThinking: false,
      });
      setBusy(true);
    },
    [busy, connectors, conversationId, judgeId, maxRounds, mode, pushAlert, selected],
  );

  const stopDiscussion = useCallback((): void => {
    if (!conversationId || !wsRef.current) return;
    wsRef.current.send({ type: "stop", conversationId });
  }, [conversationId]);

  const toggleConnector = useCallback((id: string): void => {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((candidate) => candidate !== id)
        : [...current, id],
    );
  }, []);

  const selectAll = useCallback((): void => {
    const ids = visibleEnabled(connectors).map((connector) => connector.id);
    setSelected((current) =>
      ids.length > 0 && ids.every((id) => current.includes(id)) ? [] : ids,
    );
  }, [connectors]);

  const selectAllStrict = useCallback((): void => {
    setSelected(visibleEnabled(connectors).map((connector) => connector.id));
  }, [connectors]);

  const selectCoreCouncil = useCallback((): void => {
    const ids = resolveCoreCouncilIds(connectors);
    if (ids.length === 0) {
      pushAlert("Aucune IA du conseil principal n’est disponible.");
      return;
    }
    setSelected(ids);
    setJudgeId(ids[0] ?? "");
    setMode("discussion");
    setMaxRounds(3);
  }, [connectors, pushAlert]);

  const setConversationContext = useCallback(
    async (path: string): Promise<void> => {
      if (!conversationId) return;
      const result = await api.setContext(conversationId, path);
      if (result.ok) setContextPath(result.contextPath);
      else pushAlert(result.error ?? "Impossible de définir le dossier du projet.");
    },
    [conversationId, pushAlert],
  );

  const killConnector = useCallback(
    async (id: string, killed: boolean): Promise<void> => {
      await api.killSwitch(id, killed);
      const next = await reloadConnectors();
      setSelected((current) =>
        current.filter((selectedId) =>
          next.some((connector) => connector.id === selectedId && connector.enabled),
        ),
      );
    },
    [reloadConnectors],
  );

  const addRoot = useCallback(async (path: string): Promise<void> => {
    const result = await api.addAllowedRoot(path);
    setSettings((current) =>
      current ? { ...current, allowedRoots: result.allowedRoots } : current,
    );
  }, []);

  const toggleVerify = useCallback(async (): Promise<void> => {
    const result = await api.setAutoVerify(!(settings?.autoVerify ?? true));
    setSettings((current) =>
      current ? { ...current, autoVerify: result.autoVerify } : current,
    );
  }, [settings]);

  const handleCommand = useCallback(
    async (command: string): Promise<void> => {
      if (command === "clear") {
        await createConversation();
        return;
      }
      if (command === "verify") {
        await toggleVerify();
        pushAlert("Préférence de vérification mise à jour.");
        return;
      }
      if (command === "wo") {
        setActiveNav("engine-runs");
        return;
      }
      if (command === "settings") {
        setActiveNav("settings");
        return;
      }
      pushAlert(`Commande retirée du workspace : ${command}`);
    },
    [createConversation, pushAlert, toggleVerify],
  );

  const tokenCount = useMemo(() => totalTokenCount(messages), [messages]);

  const panel = useMemo<ReactNode>(() => {
    if (activeNav === "chats") return null;
    if (activeNav === "projects") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <ProjectDashboard />
        </Suspense>
      );
    }
    if (activeNav === "engine-runs") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <EngineRunsPanel
            onClose={() => setActiveNav("chats")}
            conversationId={conversationId}
            refreshTick={engineTick}
            onStarted={(id) => void loadConversation(id)}
          />
        </Suspense>
      );
    }
    if (activeNav === "editor") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <EditorPanel />
        </Suspense>
      );
    }
    if (activeNav === "classroom") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <ClassroomPanel />
        </Suspense>
      );
    }
    if (activeNav === "memory") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <MemoryPage />
        </Suspense>
      );
    }
    if (activeNav === "settings") {
      return (
        <Suspense fallback={<LazyFallback />}>
          <SettingsPanel
            connectors={connectors}
            settings={settings}
            onKill={(id, killed) => void killConnector(id, killed)}
            onRefresh={() => void reloadAllConnectorHealth()}
            onAddRoot={(path) => void addRoot(path)}
            onToggleVerify={() => void toggleVerify()}
            onLogout={() => void handleLogout()}
            onClose={() => setActiveNav("chats")}
          />
        </Suspense>
      );
    }
    return null;
  }, [
    activeNav,
    addRoot,
    connectors,
    conversationId,
    engineTick,
    handleLogout,
    killConnector,
    loadConversation,
    reloadAllConnectorHealth,
    settings,
    toggleVerify,
  ]);

  if (authState === "checking") {
    return <div className="login__busy">Vérification de la session…</div>;
  }

  if (authState === "anon") {
    return <LoginScreen onLogin={handleLogin} />;
  }

  return (
    <ClaudeShell
      activeNav={activeNav}
      onSelectNav={setActiveNav}
      alertCount={alerts.length}
      conversations={conversations}
      conversationId={conversationId}
      onSelectConversation={(id) => void loadConversation(id)}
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
      onStop={stopDiscussion}
      onSetContext={setConversationContext}
      onCommand={(command, args) => void handleCommand(command, args)}
      tokenCount={tokenCount}
      sessionCost={0}
      wsConnected={connected}
      activityEvents={activityEvents}
      historicalCosts={[]}
      dailyBudget={0}
      onOpenSearch={() => setCommandPaletteOpen(true)}
      legacyPanel={panel}
      overlaySlot={
        <CommandPalette
          isOpen={commandPaletteOpen}
          onClose={() => setCommandPaletteOpen(false)}
          projects={projects}
          conversations={conversations}
          currentProject={currentProject}
          mode={mode}
          onSwitchProject={switchProject}
          onSelectConversation={loadConversation}
          onSwitchMode={setMode}
          onExecuteCommand={handleCommand}
          onToggleRightPanel={() => undefined}
          onToggleSettings={() => setActiveNav("settings")}
        />
      }
      alertsSlot={
        <div className="alerts">
          {alerts.map((alert) => (
            <div className="alert" key={alert.id}>{alert.text}</div>
          ))}
        </div>
      }
    />
  );
}
