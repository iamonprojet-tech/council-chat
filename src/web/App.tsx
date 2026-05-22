import { useEffect, useMemo, useRef, useState } from "react";
import { api, type GenerateResult, type Settings } from "./lib/api.ts";
import { connectWs, type WsClient } from "./lib/ws.ts";
import type { ConnectorInfo, Conversation, Message, Mode, Project, ServerEvent } from "./lib/types.ts";
import { MODE_LABEL, MODES } from "./lib/modes.ts";
import { costsByAuthor, totalSessionCost, totalTokenCount } from "./lib/pricing.ts";
import { ChatThread } from "./components/ChatThread.tsx";
import { Composer } from "./components/Composer.tsx";
import { ContextBar } from "./components/ContextBar.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import { SettingsPanel } from "./components/SettingsPanel.tsx";
import { WorkOrderPanel, type ExecState } from "./components/WorkOrderPanel.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { type NavId } from "./components/NavDock.tsx";
import { SystemOverview } from "./components/SystemOverview.tsx";
import { ActivityFeed, type ActivityEvent } from "./components/ActivityFeed.tsx";
import { UsageChart } from "./components/UsageChart.tsx";
import { AgentBar } from "./components/AgentBar.tsx";
import { CommandCenter } from "./components/CommandCenter.tsx";
import { playSuccessSound, playErrorSound, playCooldownSound } from "./lib/sounds.ts";
import {
  Menu, Search, BarChart3, Sun, Moon, Plus, ChevronRight, Folder, X, Inbox, Compass, Activity, Cog, ClipboardList, Users, MessageSquare, Scale, RefreshCcw
} from "lucide-react";


interface WoState {
  generating: boolean;
  result: GenerateResult | null;
  status: string;
}

export function App(): React.ReactElement {
  const [authState, setAuthState] = useState<"checking" | "anon" | "authed">("checking");
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [connected, setConnected] = useState(false);
  const [mode, setMode] = useState<Mode>("direct");
  const [selected, setSelected] = useState<string[]>([]);
  const [judgeId, setJudgeId] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  const [maxRounds, setMaxRounds] = useState(2);
  const [drawer, setDrawer] = useState<"settings" | null>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [showNewProjForm, setShowNewProjForm] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjPath, setNewProjPath] = useState("");
  const [newProjBusy, setNewProjBusy] = useState(false);
  const [alerts, setAlerts] = useState<{ id: number; text: string }[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [wo, setWo] = useState<WoState>({ generating: false, result: null, status: "" });
  const [exec, setExec] = useState<ExecState | null>(null);
  const [contextPath, setContextPathState] = useState<string | null>(null);
  const [ctxBusy, setCtxBusy] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);

  // --- Command Center state ---
  const [activeNav, setActiveNav] = useState<NavId>("chats");
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  const [focusMode, setFocusMode] = useState(false);

  // --- Boby Claude Theme V2 States ---
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem("boby.theme");
    return saved ? saved === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  });
  const [mounted, setMounted] = useState(false);
  const [convDrawerOpen, setConvDrawerOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tab, setTab] = useState("cockpit");

  const pushActivity = (ev: Omit<ActivityEvent, "id" | "ts">): void => {
    const full: ActivityEvent = {
      ...ev,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts: Date.now(),
    };
    setActivityEvents((arr) => {
      const next = [...arr, full];
      return next.length > 200 ? next.slice(-200) : next;
    });
  };

  // --- Cost & Budget State ---
  const [dailyBudget, setDailyBudget] = useState<number>(() => {
    const saved = localStorage.getItem("boby.dailyBudget");
    return saved ? parseFloat(saved) : 5.00;
  });
  const [historicalCosts, setHistoricalCosts] = useState<number[]>(() => {
    const saved = localStorage.getItem("boby.historicalCosts");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length === 7) return parsed;
      } catch {}
    }
    return [0.12, 0.45, 0.88, 0.35, 1.22, 0.64, 0.00];
  });

  const wsRef = useRef<WsClient | null>(null);
  // Ref vers onEvent : permet à connectWs() de toujours appeler la
  // dernière version du handler, sans avoir à reconnecter à chaque
  // render. Évite les closures stales (audit A #9).
  const onEventRef = useRef<(e: ServerEvent) => void>(() => {});

  const pushAlert = (text: string): void => {
    const id = Date.now() + Math.random();
    setAlerts((a) => [...a, { id, text }]);
    setTimeout(() => setAlerts((a) => a.filter((x) => x.id !== id)), 6500);
  };

  const reloadConnectors = async (): Promise<ConnectorInfo[]> => {
    const r = await api.connectors();
    setConnectors(r.connectors);
    return r.connectors;
  };

  // --- Vérification d'auth au montage ---
  useEffect(() => {
    void (async () => {
      const me = await api.whoami();
      setAuthState(me.authenticated ? "authed" : "anon");
    })();
  }, []);

  // --- Boby Claude Theme V2 - Fonts & Mount Trigger ---
  useEffect(() => {
    const id = "boby-fonts-v2";
    if (!document.getElementById(id)) {
      const link = document.createElement("link");
      link.id = id;
      link.rel = "stylesheet";
      link.href = "https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;0,6..72,700;1,6..72,400;1,6..72,500&family=Geist:wght@300;400;500;600;700&family=Geist+Mono:wght@400;500&display=swap";
      document.head.appendChild(link);
    }
    requestAnimationFrame(() => setMounted(true));
  }, []);

  // --- Boby Claude Theme V2 - Persist Theme & Apply Class ---
  useEffect(() => {
    localStorage.setItem("boby.theme", dark ? "dark" : "light");
    if (dark) {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  }, [dark]);

  const reloadConversations = async (): Promise<void> => {
    try {
      const res = await api.listConversations();
      setConversations(res.conversations ?? []);
    } catch (e) {
      console.error("Erreur listConversations :", e);
    }
  };

  // Seq token : clic rapide conv A puis B charge en parallèle. Sans ce
  // garde, la réponse de A peut arriver APRÈS celle de B et écraser
  // les messages affichés (audit A #16). On ne valide que le résultat
  // du dernier appel émis.
  const convSelectSeqRef = useRef(0);
  const handleSelectConversation = async (id: string): Promise<void> => {
    const seq = ++convSelectSeqRef.current;
    try {
      setBusy(true);
      const res = await api.conversation(id);
      if (seq !== convSelectSeqRef.current) return; // stale
      setConversationId(id);
      setMessages(res.messages ?? []);
      const matchingConv = conversations.find((c) => c.id === id);
      if (matchingConv) {
        setContextPathState(matchingConv.context_path);
        if (matchingConv.project_id) {
          const p = projects.find((x) => x.id === matchingConv.project_id);
          if (p) {
            setCurrentProject(p);
            localStorage.setItem("boby.currentProjectId", p.id);
          }
        } else {
          setCurrentProject(null);
          localStorage.removeItem("boby.currentProjectId");
        }
      }
    } catch (e) {
      if (seq !== convSelectSeqRef.current) return; // stale
      console.error(e);
      pushAlert("Impossible de charger la conversation.");
    } finally {
      if (seq === convSelectSeqRef.current) setBusy(false);
    }
  };

  const handleCreateConversation = async (): Promise<void> => {
    const title = currentProject
      ? `Conseil — ${currentProject.name} (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
      : `Conseil (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
    try {
      const conv = await api.createConversation(title, mode, currentProject?.id ?? null);
      setConversationId(conv.id);
      setMessages([]);
      if (currentProject?.root_path) {
        await api.setContext(conv.id, currentProject.root_path);
        setContextPathState(currentProject.root_path);
      } else {
        setContextPathState(null);
      }
      await reloadConversations();
    } catch (e) {
      console.error(e);
      pushAlert("Impossible de créer une nouvelle conversation.");
    }
  };

  // --- Montage applicatif : connecteurs, settings, conversation, WebSocket ---
  // Ne se déclenche QUE quand l'utilisateur est authentifié.
  useEffect(() => {
    if (authState !== "authed") return;
    void (async () => {
      const list = await reloadConnectors();
      const ok = list.filter((c) => c.health?.ok).map((c) => c.id);
      const sel = ok.length > 0 ? ok : ["mock"];
      setSelected(sel);
      setJudgeId(sel[0] ?? "");
      setSettings(await api.settings());
      
      // Charger les projets
      const projRes = await api.listProjects();
      const projList = projRes.projects ?? [];
      setProjects(projList);
      
      // Charger les conversations existantes
      let convList: Conversation[] = [];
      try {
        const convsRes = await api.listConversations();
        convList = convsRes.conversations ?? [];
        setConversations(convList);
      } catch (err) {
        console.error("Erreur chargement convs :", err);
      }

      const lastId =
        localStorage.getItem("boby.currentProjectId") ??
        localStorage.getItem("hermes.currentProjectId");
      const initial = projList.find((p) => p.id === lastId) ?? projList[0] ?? null;
      setCurrentProject(initial);

      // Si une conversation existe déjà pour ce projet, on charge la plus récente
      const projectConvs = convList.filter((c) => c.project_id === (initial?.id ?? null));
      let convIdToLoad = projectConvs[0]?.id ?? null;

      if (!convIdToLoad && convList.length > 0 && !initial) {
        // Fallback si pas de projet : charger la toute dernière conversation
        convIdToLoad = convList[0].id;
      }

      if (convIdToLoad) {
        setConversationId(convIdToLoad);
        const res = await api.conversation(convIdToLoad);
        setMessages(res.messages ?? []);
        // update context path
        const matchingConv = convList.find((c) => c.id === convIdToLoad);
        if (matchingConv) {
          setContextPathState(matchingConv.context_path);
        }
      } else {
        // Nouvelle conversation liée au projet (ou sans projet si aucun).
        const conv = await api.createConversation(
          initial ? `Conseil — ${initial.name}` : "Conseil",
          "direct",
          initial?.id ?? null,
        );
        setConversationId(conv.id);
        // Pré-remplit le contexte avec le root du projet si défini.
        if (initial?.root_path) {
          await api.setContext(conv.id, initial.root_path);
          setContextPathState(initial.root_path);
        }
        await reloadConversations();
      }
    })();

    // Assign le ref AVANT connectWs : sinon il y aurait une fenêtre
    // entre l'ouverture du WS et le useEffect post-render qui laisserait
    // onEventRef.current à sa valeur d'init no-op (audit final).
    onEventRef.current = onEvent;
    const ws = connectWs((e) => onEventRef.current(e), setConnected);
    wsRef.current = ws;
    return () => ws.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  // Met à jour le ref à chaque render — connectWs continue d'appeler
  // la dernière version du handler.
  useEffect(() => {
    onEventRef.current = onEvent;
  });

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFocusMode((prev) => {
          const next = !prev;
          pushAlert(next ? "Mode Focus activé (⌘F)" : "Mode Focus désactivé");
          return next;
        });
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, []);

  const handleLogin = async (
    token: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const r = await api.login(token);
    if (r.ok) setAuthState("authed");
    return r;
  };
  const handleLogout = async (): Promise<void> => {
    await api.logout();
    wsRef.current?.close();
    setAuthState("anon");
    setMessages([]);
    setConversationId(null);
    setDrawer(null);
  };

  // --- Événements temps réel ---
  function onEvent(e: ServerEvent): void {
    if (e.type === "message.created") {
      setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
      pushActivity({
        kind: "msg",
        actor: e.message.author_name,
        text: e.message.role === "user" ? "prompt envoyé" : "réponse démarrée",
      });
    } else if (e.type === "message.chunk") {
      setMessages((m) =>
        m.map((x) => (x.id === e.messageId ? { ...x, content: x.content + e.delta } : x)),
      );
    } else if (e.type === "message.done") {
      setMessages((m) =>
        m.map((x) => (x.id === e.messageId ? { ...x, status: e.status } : x)),
      );
    } else if (e.type === "turn.complete") {
      setBusy(false);
      pushActivity({ kind: "turn", text: "tour terminé" });
    } else if (e.type === "discussion.stopped") {
      setBusy(false);
      pushActivity({ kind: "system", text: "discussion stoppée" });
    } else if (e.type === "error") {
      pushAlert(e.message);
      playErrorSound();
      pushActivity({ kind: "error", text: e.message });
    } else if (e.type === "cooldown") {
      pushAlert(`${e.connectorName} en cooldown (${e.reason}).`);
      playCooldownSound();
      pushActivity({
        kind: "error",
        actor: e.connectorName,
        text: `cooldown (${e.reason})`,
      });
    } else if (e.type === "executor.log") {
      setExec((x) =>
        x
          ? { ...x, logs: [...x.logs, { stream: e.stream, line: e.line }] }
          : { runId: e.runId, status: "running", logs: [{ stream: e.stream, line: e.line }] },
      );
    } else if (e.type === "executor.status") {
      setExec((x) =>
        x
          ? { ...x, status: e.status }
          : { runId: e.runId, status: e.status, logs: [] },
      );
      if (e.status === "done") {
        playSuccessSound();
      } else if (e.status === "error") {
        playErrorSound();
      }
    }
  }

  // --- Actions ---
  const send = (text: string): void => {
    if (!conversationId || !wsRef.current) return;
    const payload: Record<string, unknown> = {
      type: "send",
      conversationId,
      mode,
      text,
      participantIds: selected,
      judgeId: judgeId || selected[0],
    };
    if (mode === "discussion") {
      payload.maxRounds = maxRounds;
    }
    wsRef.current.send(payload);
    setBusy(true);
  };

  const stopDiscussion = (): void => {
    if (!conversationId || !wsRef.current) return;
    wsRef.current.send({ type: "stop", conversationId });
  };

  const toggle = (id: string): void => {
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };
  const selectAll = (): void => {
    // Ne sélectionne que les connecteurs réellement activés (audit Codex).
    const all = connectors.filter((c) => c.enabled).map((c) => c.id);
    const allSelected = all.length > 0 && all.every((id) => selected.includes(id));
    setSelected(allSelected ? [] : all);
  };

  const killSwitch = async (id: string, killed: boolean): Promise<void> => {
    await api.killSwitch(id, killed);
    await reloadConnectors();
  };
  const refresh = async (): Promise<void> => {
    await reloadConnectors();
  };
  const addRoot = async (path: string): Promise<void> => {
    const r = await api.addAllowedRoot(path);
    setSettings((s) => (s ? { ...s, allowedRoots: r.allowedRoots } : s));
  };
  const toggleVerify = async (): Promise<void> => {
    const r = await api.setAutoVerify(!(settings?.autoVerify ?? true));
    setSettings((s) => (s ? { ...s, autoVerify: r.autoVerify } : s));
  };

  const generateWO = async (projectPath: string, executor: string): Promise<void> => {
    if (!conversationId) return;
    setWo({ generating: true, result: null, status: "" });
    setExec(null);
    const result = await api.generateWorkOrder({ conversationId, projectPath, executor });
    setWo({ generating: false, result, status: result.ok ? "draft" : "" });
    if (!result.ok) pushAlert("Work order non généré — voir le panneau.");
  };
  const decideWO = async (d: "approved" | "rejected"): Promise<void> => {
    const id = wo.result?.row?.id;
    if (!id) return;
    await api.decideWorkOrder(id, d);
    setWo((w) => ({ ...w, status: d }));
    if (d === "approved") {
      playSuccessSound();
    } else {
      playCooldownSound();
    }
  };
  const runExecutor = async (): Promise<void> => {
    const id = wo.result?.row?.id;
    if (!id) return;
    setExec({ runId: "", status: "queued", logs: [] });
    const r = await api.runExecutor(id);
    if (!r.ok) {
      pushAlert(r.error ?? "Échec du lancement de l'executor.");
      setExec(null);
    } else if (r.run) {
      const runId = r.run.id;
      setExec((x) => (x ? { ...x, runId } : { runId, status: "queued", logs: [] }));
    }
  };
  const switchProject = async (p: Project): Promise<void> => {
    setCurrentProject(p);
    localStorage.setItem("boby.currentProjectId", p.id);
    
    // Charger et actualiser la liste des conversations
    let updatedConvs: Conversation[] = [];
    try {
      const res = await api.listConversations();
      updatedConvs = res.conversations ?? [];
      setConversations(updatedConvs);
    } catch (e) {
      console.error(e);
    }

    const projectConvs = updatedConvs.filter((c) => c.project_id === p.id);
    if (projectConvs.length > 0) {
      const latestConv = projectConvs[0];
      setConversationId(latestConv.id);
      try {
        setBusy(true);
        const res = await api.conversation(latestConv.id);
        setMessages(res.messages ?? []);
        setContextPathState(latestConv.context_path);
      } catch (err) {
        console.error(err);
      } finally {
        setBusy(false);
      }
    } else {
      // Nouvelle conversation liée au projet si aucune n'existe
      const conv = await api.createConversation(`Conseil — ${p.name}`, "direct", p.id);
      setConversationId(conv.id);
      setMessages([]);
      if (p.root_path) {
        await api.setContext(conv.id, p.root_path);
        setContextPathState(p.root_path);
      } else {
        setContextPathState(null);
      }
      await reloadConversations();
    }
  };

  const clearProject = async (): Promise<void> => {
    setCurrentProject(null);
    localStorage.removeItem("boby.currentProjectId");
    
    let updatedConvs: Conversation[] = [];
    try {
      const res = await api.listConversations();
      updatedConvs = res.conversations ?? [];
      setConversations(updatedConvs);
    } catch (e) {
      console.error(e);
    }

    const nonProjectConvs = updatedConvs.filter((c) => c.project_id === null);
    if (nonProjectConvs.length > 0) {
      const latestConv = nonProjectConvs[0];
      setConversationId(latestConv.id);
      try {
        setBusy(true);
        const res = await api.conversation(latestConv.id);
        setMessages(res.messages ?? []);
        setContextPathState(latestConv.context_path);
      } catch (err) {
        console.error(err);
      } finally {
        setBusy(false);
      }
    } else {
      const conv = await api.createConversation("Conseil", "direct", null);
      setConversationId(conv.id);
      setMessages([]);
      setContextPathState(null);
      await reloadConversations();
    }
  };

  const createProjectAndSwitch = async (name: string, rootPath: string): Promise<void> => {
    const p = (await api.createProject(name, rootPath || null)) as unknown as Project & {
      error?: string;
    };
    if (p.error) {
      pushAlert(`Création projet impossible : ${p.error}`);
      return;
    }
    setProjects((arr) => [p, ...arr]);
    await switchProject(p);
  };

  const setContext = async (path: string): Promise<void> => {
    if (!conversationId) return;
    setCtxBusy(true);
    const r = await api.setContext(conversationId, path);
    setCtxBusy(false);
    if (r.ok) setContextPathState(r.contextPath);
    else pushAlert(r.error ?? "Impossible de définir le contexte.");
  };
  const clearContext = async (): Promise<void> => {
    if (!conversationId) return;
    setCtxBusy(true);
    const r = await api.setContext(conversationId, null);
    setCtxBusy(false);
    if (r.ok) setContextPathState(null);
    else pushAlert(r.error ?? "Impossible d'effacer le contexte.");
  };

  const handleCommand = async (cmd: string, args?: string): Promise<void> => {
    if (cmd === "search") {
      const rawQuery = (args ?? "").trim();
      if (!rawQuery) {
        pushAlert("Usage : /search <requête> — ex: /search prix Bitcoin");
        return;
      }
      // Perplexity refuse > 2000 chars côté serveur (cf. mcp/perplexity.ts).
      // On tronque ici pour éviter un blocage policy + alerte cohérente.
      const query = rawQuery.length > 2000 ? rawQuery.slice(0, 2000) : rawQuery;
      pushActivity({ kind: "system", text: `recherche web : ${query.slice(0, 80)}` });
      pushAlert(`🔍 Perplexity : « ${query.slice(0, 60)} »…`);
      try {
        const r = await api.mcpCall(
          "perplexity",
          "ask",
          { query, maxTokens: 600 },
          0.005,
        );
        if (!r.ok) {
          const isPolicyBlock =
            typeof r.error === "string" &&
            /policy|refus|budget|cooldown|bloqu|injection|trop longue/i.test(r.error);
          const label = isPolicyBlock ? "bloquée par la policy" : "erreur";
          pushAlert(`Recherche ${label} : ${r.error ?? "raison inconnue"}`);
          pushActivity({
            kind: "error",
            text: `search ${label}: ${r.error ?? "raison inconnue"}`,
          });
          return;
        }
        // Le serveur renvoie content: unknown (Perplexity = string ou
        // { answer, citations? }). Normaliser en string pour le markdown.
        const content = r.content;
        const text =
          typeof content === "string"
            ? content
            : content && typeof content === "object"
              ? ((content as { answer?: string; text?: string; content?: string }).answer
                  ?? (content as { text?: string }).text
                  ?? (content as { content?: string }).content
                  ?? JSON.stringify(content, null, 2))
              : "";
        const safeText = text || "_(réponse vide)_";
        if (!conversationId) {
          pushAlert(safeText.slice(0, 240));
        } else {
          const previewLine = safeText.split("\n")[0]?.slice(0, 80) ?? safeText.slice(0, 80);
          pushActivity({
            kind: "msg",
            actor: "perplexity",
            text: previewLine,
          });
          const newId =
            (globalThis.crypto?.randomUUID?.() ?? `search-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`);
          setMessages((m) => [
            ...m,
            {
              id: newId,
              conversation_id: conversationId,
              role: "assistant",
              author_id: "perplexity",
              author_name: "Perplexity",
              tier: 1,
              round: 0,
              content: `**🔍 Recherche web : « ${query} »**\n\n${safeText}`,
              status: "done",
              meta: {},
              created_at: new Date().toISOString(),
            } as Message,
          ]);
          playSuccessSound();
        }
      } catch (e) {
        pushAlert(`Recherche échouée : ${String(e)}`);
        pushActivity({ kind: "error", text: `search exception: ${String(e)}` });
      }
      return;
    }

    if (cmd === "wo") {
      // Le layout rend WorkOrderPanel selon activeNav. Sans ce setActiveNav,
      // le WO généré reste caché derrière Chats/Projects (audit Codex PR #26 P2).
      setActiveNav("workorders");
      setRightPanelOpen(true);
      setDrawer(null);
      const projectPath = currentProject?.root_path || contextPath || "";
      const executor = args && ["claude-code", "codex", "gemini"].includes(args.trim())
        ? args.trim()
        : "claude-code";
      await generateWO(projectPath, executor);
    } else if (cmd === "clear") {
      await handleCreateConversation();
      pushAlert("Nouvelle conversation démarrée.");
    } else if (cmd === "verify") {
      await toggleVerify();
      pushAlert(`Auto-vérification : ${!(settings?.autoVerify ?? true) ? "Activée" : "Désactivée"}`);
    } else if (cmd === "cost") {
      const count = messages.length;
      const estimated = (count * 0.002).toFixed(3);
      pushAlert(`Coût estimé de la conversation : ~${estimated} USD (${count} messages).`);
    } else if (cmd === "test-push") {
      if ("Notification" in window) {
        if (Notification.permission === "granted") {
          new Notification("🐶 boby", {
            body: "Notification de test Boby Cockpit Pro !",
            icon: "/favicon.ico"
          });
        } else if (Notification.permission !== "denied") {
          const permission = await Notification.requestPermission();
          if (permission === "granted") {
            new Notification("🐶 boby", {
              body: "Notification de test Boby Cockpit Pro !",
              icon: "/favicon.ico"
            });
          }
        } else {
          pushAlert("Permissions de notification refusées dans le navigateur.");
        }
      } else {
        pushAlert("Les notifications ne sont pas supportées par votre navigateur.");
      }
    } else {
      pushAlert(`Commande inconnue : /${cmd}`);
    }
  };

  const cancelRun = async (): Promise<void> => {
    if (exec?.runId) {
      const r = await api.cancelExecutor(exec.runId);
      if (!r.ok) pushAlert(r.error ?? "Annulation impossible.");
    }
  };

  const submitNewProject = async () => {
    const name = newProjName.trim();
    if (!name) return;
    setNewProjBusy(true);
    try {
      await createProjectAndSwitch(name, newProjPath.trim());
      setNewProjName("");
      setNewProjPath("");
      setShowNewProjForm(false);
    } finally {
      setNewProjBusy(false);
    }
  };

  // --- Cost calculation (mémoïsé — sinon re-tourne à chaque chunk WS) ---
  const sessionCost = useMemo(() => totalSessionCost(messages), [messages]);

  // Side-effect localStorage hors setter (anti-pattern à éviter) + throttle
  // simple : on n'écrit que quand sessionCost change vraiment, pas à chaque
  // render. Side-effect dans le setter functional pouvait re-jouer en mode
  // strict.
  useEffect(() => {
    setHistoricalCosts((prev) => {
      const next = [...prev];
      // Jour courant = coût de la session en cours. Pas de baseline
      // hors-session (l'ancien baseToday=0.34 mentait au sparkline).
      next[next.length - 1] = sessionCost;
      return next;
    });
  }, [sessionCost]);

  useEffect(() => {
    try {
      localStorage.setItem("boby.historicalCosts", JSON.stringify(historicalCosts));
    } catch {
      /* quota dépassé : on ignore */
    }
  }, [historicalCosts]);

  const dailyCost = historicalCosts[historicalCosts.length - 1] ?? 0;

  // Tokens & costs par agent — mémoïsés (sinon re-tournent à chaque chunk WS)
  const tokenCount = useMemo(() => totalTokenCount(messages), [messages]);
  const costsByAgent = useMemo(() => costsByAuthor(messages), [messages]);

  const promptBudget = (): void => {
    const val = prompt(
      "Définir la limite de budget quotidien (USD) :",
      String(dailyBudget),
    );
    if (val) {
      const parsed = parseFloat(val);
      if (!isNaN(parsed) && parsed > 0) {
        setDailyBudget(parsed);
        localStorage.setItem("boby.dailyBudget", String(parsed));
      }
    }
  };

  const groupedConversations = useMemo(() => {
    const filtered = conversations.filter(
      (c) => c.project_id === (currentProject?.id ?? null)
    );
    const groups: { group: string; items: Conversation[] }[] = [
      { group: "Aujourd'hui", items: [] },
      { group: "Hier", items: [] },
      { group: "7 derniers jours", items: [] },
      { group: "Plus ancien", items: [] },
    ];

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayStartTime = todayStart.getTime();
    const yesterdayStartTime = todayStartTime - 24 * 3600 * 1000;
    const sevenDaysStartTime = todayStartTime - 7 * 24 * 3600 * 1000;

    for (const c of filtered) {
      const updatedTime = new Date(c.updated_at || c.created_at).getTime();
      if (updatedTime >= todayStartTime) {
        groups[0].items.push(c);
      } else if (updatedTime >= yesterdayStartTime) {
        groups[1].items.push(c);
      } else if (updatedTime >= sevenDaysStartTime) {
        groups[2].items.push(c);
      } else {
        groups[3].items.push(c);
      }
    }

    return groups.filter((g) => g.items.length > 0);
  }, [conversations, currentProject]);

  const formatMeta = (updatedAt: string) => {
    const date = new Date(updatedAt);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffHrs = Math.floor(diffMin / 60);

    if (diffMin < 1) return "à l'instant";
    if (diffMin < 60) return `il y a ${diffMin} min`;
    if (diffHrs < 24) return `il y a ${diffHrs} h`;
    return date.toLocaleDateString([], { day: 'numeric', month: 'short' });
  };

  const getModeIcon = (m: Mode) => {
    switch (m) {
      case "direct": return MessageSquare;
      case "group": return Users;
      case "debate": return Scale;
      case "discussion": return RefreshCcw;
      default: return MessageSquare;
    }
  };

  const renderLeftSidebar = () => {
    return (
      <div className="flex flex-col h-full bg-[var(--bg)] text-[var(--fg)]">
        <div className="flex items-center justify-between px-4 h-12 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
          <span className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-muted)' }}>
            Projets ({projects.length})
          </span>
          <button
            onClick={() => setShowNewProjForm(!showNewProjForm)}
            className="p-1 rounded ring-primary lift"
            style={{ color: 'var(--fg-muted)' }}
            title="Nouveau projet"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        {showNewProjForm && (
          <div className="p-3 border-b shrink-0" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            <input
              autoFocus
              placeholder="Nom du projet"
              value={newProjName}
              onChange={(e) => setNewProjName(e.target.value)}
              disabled={newProjBusy}
              className="w-full bg-transparent border rounded p-1.5 text-xs mb-1.5 outline-none"
              style={{ borderColor: 'var(--border)', color: 'var(--fg)' }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitNewProject();
                else if (e.key === "Escape") setShowNewProjForm(false);
              }}
            />
            <input
              placeholder="Chemin d'accès (optionnel)"
              value={newProjPath}
              onChange={(e) => setNewProjPath(e.target.value)}
              disabled={newProjBusy}
              className="w-full bg-transparent border rounded p-1.5 text-xs mb-2 outline-none"
              style={{ borderColor: 'var(--border)', color: 'var(--fg)' }}
            />
            <div className="flex items-center gap-1.5">
              <button
                className="px-3 h-7 rounded text-[11px] font-medium ring-primary bg-[var(--primary)] text-[var(--primary-fg)] lift"
                disabled={newProjBusy || !newProjName.trim()}
                onClick={() => void submitNewProject()}
              >
                {newProjBusy ? "..." : "Créer"}
              </button>
              <button
                className="px-3 h-7 rounded text-[11px] font-medium border lift"
                style={{ borderColor: 'var(--border)', color: 'var(--fg-muted)' }}
                onClick={() => setShowNewProjForm(false)}
              >
                Annuler
              </button>
            </div>
          </div>
        )}

        <div className="px-3 py-2 flex gap-1.5 overflow-x-auto scrollbar-thin border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
          <button
            className={`shrink-0 px-2.5 py-1 rounded text-xs ring-primary lift ${!currentProject ? 'font-medium' : ''}`}
            style={{
              background: !currentProject ? 'var(--surface-2)' : 'transparent',
              color: !currentProject ? 'var(--fg)' : 'var(--fg-muted)',
              border: '1px solid',
              borderColor: !currentProject ? 'var(--primary)' : 'var(--border)'
            }}
            onClick={clearProject}
          >
            Sans projet
          </button>
          {projects.map((p) => (
            <button
              key={p.id}
              className={`shrink-0 px-2.5 py-1 rounded text-xs ring-primary lift ${currentProject?.id === p.id ? 'font-medium' : ''}`}
              style={{
                background: currentProject?.id === p.id ? 'var(--surface-2)' : 'transparent',
                color: currentProject?.id === p.id ? 'var(--fg)' : 'var(--fg-muted)',
                border: '1px solid',
                borderColor: currentProject?.id === p.id ? 'var(--primary)' : 'var(--border)'
              }}
              onClick={() => switchProject(p)}
              title={p.root_path ?? ""}
            >
              {p.name}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-3 scrollbar-thin">
          {groupedConversations.length === 0 ? (
            <div className="text-center py-6 text-xs text-[var(--fg-subtle)] italic">
              Aucune conversation
            </div>
          ) : (
            groupedConversations.map((group, gi) => (
              <div key={group.group} className={gi > 0 ? 'mt-5' : ''}>
                <div
                  className="px-2.5 mb-1.5 text-[10px] uppercase tracking-[0.16em] font-medium"
                  style={{ color: 'var(--fg-subtle)' }}
                >
                  {group.group}
                </div>
                {group.items.map(conv => {
                  const active = conversationId === conv.id;
                  return (
                    <button
                      key={conv.id}
                      onClick={() => void handleSelectConversation(conv.id)}
                      className="w-full text-left px-2.5 py-2 rounded-md ring-primary group relative"
                      style={{
                        background: active ? 'var(--surface-2)' : 'transparent',
                        transition: 'background 160ms var(--ease)',
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] truncate" style={{ fontWeight: active ? 500 : 400 }}>
                          {conv.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mt-0.5 ml-0">
                        <span className="text-[10px] mono uppercase tracking-wider" style={{ color: 'var(--fg-subtle)' }}>{conv.mode}</span>
                        <span style={{ color: 'var(--fg-subtle)' }} className="text-[10px]">·</span>
                        <span className="text-[10px]" style={{ color: 'var(--fg-subtle)' }}>{formatMeta(conv.updated_at || conv.created_at)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="border-t p-2 shrink-0" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between px-2.5 py-1.5">
            <div className="text-[10px] uppercase tracking-[0.16em] font-medium" style={{ color: 'var(--fg-subtle)' }}>Mode</div>
            <button
              onClick={() => void handleCreateConversation()}
              className="text-[11px] font-medium flex items-center gap-1 hover:underline"
              style={{ color: 'var(--primary)' }}
            >
              <Plus className="w-3.5 h-3.5" /> Nouveau Chat
            </button>
          </div>
          {MODES.map(m => {
            const Icon = getModeIcon(m);
            const active = mode === m;
            return (
              <button
                key={m}
                onClick={() => setMode(m)}
                className="w-full flex items-center gap-2 px-2.5 h-9 rounded-md text-[13px] ring-primary"
                style={{
                  background: active ? 'var(--surface-2)' : 'transparent',
                  color: active ? 'var(--fg)' : 'var(--fg-muted)',
                  fontWeight: active ? 500 : 400,
                  transition: 'background 160ms var(--ease)',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="capitalize">{m}</span>
                {active && <ChevronRight className="w-3.5 h-3.5 ml-auto" style={{ color: 'var(--primary)' }} />}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderRightSidebar = () => {
    if (drawer === "settings") {
      return (
        <SettingsPanel
          connectors={connectors}
          settings={settings}
          onKill={killSwitch}
          onRefresh={refresh}
          onAddRoot={addRoot}
          onToggleVerify={toggleVerify}
          onLogout={handleLogout}
          onClose={() => {
            setDrawer(null);
            setActiveNav("chats");
            setDrawerOpen(false);
          }}
        />
      );
    }

    if (activeNav === "workorders") {
      return (
        <WorkOrderPanel
          generating={wo.generating}
          result={wo.result}
          woStatus={wo.status}
          exec={exec}
          onGenerate={generateWO}
          onDecide={decideWO}
          onRun={runExecutor}
          onCancel={cancelRun}
          onClose={() => {
            setActiveNav("chats");
            setDrawerOpen(false);
          }}
        />
      );
    }

    return (
      <div className="flex flex-col h-full bg-[var(--bg)] text-[var(--fg)]">
        <SystemOverview
          connectors={connectors}
          wsConnected={connected}
        />
        <div className="flex-1 overflow-y-auto scrollbar-thin">
          <ActivityFeed events={activityEvents} />
        </div>
        <div className="mt-auto border-t shrink-0" style={{ borderColor: 'var(--border)' }}>
          <UsageChart costs={historicalCosts} budget={dailyBudget} />
        </div>
      </div>
    );
  };

  if (authState === "checking") {
    return (
      <div className={`boby-root flex flex-col h-screen overflow-hidden justify-center items-center ${mounted ? "mounted" : ""} ${dark ? "dark" : ""}`}>
        <div className="login__busy">Vérification de la session…</div>
      </div>
    );
  }
  if (authState === "anon") {
    return (
      <div className={`boby-root flex flex-col h-screen overflow-hidden ${mounted ? "mounted" : ""} ${dark ? "dark" : ""}`}>
        <LoginScreen onLogin={handleLogin} />
      </div>
    );
  }

  return (
    <div className={`boby-root flex flex-col h-screen overflow-hidden ${mounted ? "mounted" : ""} ${dark ? "dark" : ""} ${focusMode ? "cc-shell--focus" : ""}`}>
      <header
        className="sticky top-0 z-30 backdrop-blur-md border-b flex shrink-0"
        style={{ background: 'color-mix(in oklch, var(--bg) 86%, transparent)', borderColor: 'var(--border)', height: '56px' }}
      >
        <div className="flex items-center gap-2 w-full h-14 px-3 md:px-6">
          <button
            onClick={() => setConvDrawerOpen(true)}
            className="lg:hidden p-2 -ml-2 rounded-md ring-primary"
            style={{ color: 'var(--fg-muted)' }}
            aria-label="Conversations"
          >
            <Menu className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-7 h-7 rounded-md grid place-items-center shrink-0"
              style={{ background: 'var(--primary)', color: 'var(--primary-fg)' }}
            >
              <span className="serif text-base font-semibold leading-none">b</span>
            </div>
            <div className="flex items-baseline gap-1.5 min-w-0">
              <span className="serif text-[15px] font-semibold tracking-tight">boby</span>
              <span style={{ color: 'var(--fg-subtle)' }} className="text-xs hidden sm:inline">/</span>
              <span style={{ color: 'var(--fg-muted)' }} className="text-xs truncate hidden sm:inline">
                {currentProject?.name ?? "Sans projet"}
              </span>
              <span style={{ color: 'var(--fg-subtle)' }} className="text-xs hidden sm:inline">/</span>
              <span className="text-[10px] mono font-medium uppercase tracking-[0.14em] hidden sm:inline" style={{ color: 'var(--primary)' }}>
                {mode}
              </span>
            </div>
          </div>

          <div
            className="hidden md:flex items-center gap-2 flex-1 max-w-md mx-auto h-9 px-3 rounded-md border cursor-pointer"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
            onClick={() => setIsCommandPaletteOpen(true)}
          >
            <Search className="w-3.5 h-3.5" style={{ color: 'var(--fg-subtle)' }} />
            <span className="text-[13px] flex-1 text-left truncate" style={{ color: "var(--fg-muted)" }}>
              Rechercher projets, conversations, agents…
            </span>
            <kbd className="text-[10px] mono px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--border)', color: 'var(--fg-subtle)' }}>⌘K</kbd>
          </div>

          <div className="ml-auto flex items-center gap-0.5">
            <button
              onClick={() => setIsCommandPaletteOpen(true)}
              className="md:hidden p-2 rounded-md ring-primary"
              style={{ color: 'var(--fg-muted)' }}
              aria-label="Rechercher"
            >
              <Search className="w-5 h-5" />
            </button>
            <button
              onClick={() => {
                setActiveNav("chats");
                setDrawer(null);
                setDrawerOpen(true);
              }}
              className="md:hidden p-2 rounded-md ring-primary"
              style={{ color: 'var(--fg-muted)' }}
              aria-label="Stats"
            >
              <BarChart3 className="w-5 h-5" />
            </button>
            <button
              onClick={() => {
                setActiveNav(activeNav === "workorders" ? "chats" : "workorders");
                setDrawer(null);
              }}
              className={`p-2 rounded-md ring-primary lift ${activeNav === "workorders" ? "text-[var(--primary)] bg-[var(--surface-2)]" : ""}`}
              style={{ color: activeNav === "workorders" ? "var(--primary)" : "var(--fg-muted)" }}
              title="Work Orders"
            >
              <ClipboardList className="w-4.5 h-4.5" />
            </button>
            <button
              onClick={() => {
                setDrawer((d) => (d === "settings" ? null : "settings"));
                setActiveNav(drawer === "settings" ? "chats" : "settings");
              }}
              className={`p-2 rounded-md ring-primary lift ${drawer === "settings" ? "text-[var(--primary)] bg-[var(--surface-2)]" : ""}`}
              style={{ color: drawer === "settings" ? "var(--primary)" : "var(--fg-muted)" }}
              title="Paramètres"
            >
              <Cog className="w-4.5 h-4.5" />
            </button>
            <button
              onClick={() => setDark((d) => !d)}
              className="p-2 rounded-md ring-primary"
              style={{ color: 'var(--fg-muted)' }}
              aria-label="Thème"
            >
              {dark ? <Sun className="w-4.5 h-4.5" /> : <Moon className="w-4.5 h-4.5" />}
            </button>
            <div className="hidden md:flex items-center gap-4 ml-2 pl-3 border-l" style={{ borderColor: 'var(--border)' }}>
              <div className="text-right">
                <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: 'var(--fg-subtle)' }}>tokens</div>
                <div className="text-[13px] mono leading-tight">
                  {tokenCount >= 1000 ? `${(tokenCount / 1000).toFixed(1)}K` : tokenCount}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[9px] uppercase tracking-[0.14em]" style={{ color: 'var(--fg-subtle)' }}>session</div>
                <div className="text-[13px] mono leading-tight">${sessionCost.toFixed(3)}</div>
              </div>
            </div>
          </div>
        </div>
      </header>

      <div className="flex flex-1 min-h-0 relative">
        {!focusMode && (
          <aside
            className="hidden lg:flex w-[260px] shrink-0 border-r flex-col"
            style={{ borderColor: 'var(--border)', height: 'calc(100vh - 56px)', position: 'sticky', top: 56 }}
          >
            {renderLeftSidebar()}
          </aside>
        )}

        <main className="flex-1 min-w-0 flex flex-col relative h-full min-h-0 overflow-hidden">
          <ContextBar
            contextPath={contextPath}
            busy={ctxBusy}
            onSet={setContext}
            onClear={clearContext}
          />
          <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
            {messages.length === 0 ? (
              <CommandCenter
                connectors={connectors}
                selected={selected}
                mode={mode}
                costsByAgent={costsByAgent}
                onToggle={toggle}
                onSelectAll={selectAll}
                onSwitchMode={setMode}
                onCommand={handleCommand}
              />
            ) : (
              <ChatThread messages={messages} />
            )}
          </div>

          <Composer
            connectors={connectors}
            selected={selected}
            mode={mode}
            judgeId={judgeId}
            busy={busy}
            maxRounds={maxRounds}
            onToggle={toggle}
            onSelectAll={selectAll}
            onJudge={setJudgeId}
            onSend={send}
            onMaxRounds={setMaxRounds}
            onStop={stopDiscussion}
            onSetContext={setContext}
            onCommand={handleCommand}
            dailyCost={dailyCost}
            dailyBudget={dailyBudget}
            onSetBudget={promptBudget}
          />
        </main>

        {!focusMode && (
          <aside
            className="hidden md:flex w-[300px] xl:w-[340px] shrink-0 border-l flex-col"
            style={{ borderColor: 'var(--border)', height: 'calc(100vh - 56px)', position: 'sticky', top: 56 }}
          >
            {renderRightSidebar()}
          </aside>
        )}
      </div>

      <nav
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t flex"
        style={{
          background: 'color-mix(in oklch, var(--bg) 96%, transparent)',
          backdropFilter: 'blur(10px)',
          borderColor: 'var(--border)',
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        {[
          { id: 'conversations', icon: Inbox,    label: 'Conv.' },
          { id: 'cockpit',       icon: Compass,  label: 'Cockpit' },
          { id: 'activity',      icon: Activity, label: 'Activité' },
          { id: 'settings',      icon: Cog,      label: 'Réglages' },
        ].map(t => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => {
                setTab(t.id);
                if (t.id === 'conversations') {
                  setConvDrawerOpen(true);
                } else if (t.id === 'activity') {
                  setDrawerOpen(true);
                  setActiveNav("chats");
                  setDrawer(null);
                } else if (t.id === 'settings') {
                  setDrawerOpen(true);
                  setActiveNav("settings");
                  setDrawer("settings");
                } else if (t.id === 'cockpit') {
                  setConvDrawerOpen(false);
                  setDrawerOpen(false);
                }
              }}
              className={`flex-1 relative flex flex-col items-center justify-center gap-1 h-14 ring-primary ${active ? 'tab-active' : ''}`}
              style={{ color: active ? 'var(--primary)' : 'var(--fg-muted)' }}
            >
              <Icon className="w-5 h-5" strokeWidth={active ? 2.2 : 1.6} />
              <span className="text-[10px] font-medium">{t.label}</span>
            </button>
          );
        })}
      </nav>

      <div className={`lg:hidden fixed inset-0 z-40 ${convDrawerOpen ? '' : 'pointer-events-none'}`}>
        <div className={`absolute inset-0 scrim ${convDrawerOpen ? 'open' : ''}`} onClick={() => setConvDrawerOpen(false)} />
        <aside className={`absolute left-0 top-0 bottom-0 w-[88%] max-w-[330px] drawer-l ${convDrawerOpen ? 'open' : ''} flex flex-col`} style={{ background: 'var(--bg)' }}>
          <div className="flex items-center justify-between px-4 h-14 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
            <span className="serif text-base font-semibold">Conversations</span>
            <button onClick={() => setConvDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">{renderLeftSidebar()}</div>
        </aside>
      </div>

      <div className={`md:hidden fixed inset-0 z-40 ${drawerOpen ? '' : 'pointer-events-none'}`}>
        <div className={`absolute inset-0 scrim ${drawerOpen ? 'open' : ''}`} onClick={() => setDrawerOpen(false)} />
        <aside className={`absolute right-0 top-0 bottom-0 w-[88%] max-w-[340px] drawer-r ${drawerOpen ? 'open' : ''} flex flex-col`} style={{ background: 'var(--bg)' }}>
          <div className="flex items-center justify-between px-4 h-14 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
            <span className="serif text-base font-semibold">System & Controls</span>
            <button onClick={() => setDrawerOpen(false)} className="p-1.5 rounded ring-primary lift"><X className="w-5 h-5" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">{renderRightSidebar()}</div>
        </aside>
      </div>


      <div className="alerts">
        {alerts.map((a) => (
          <div className="alert" key={a.id}>
            {a.text}
          </div>
        ))}
      </div>

      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setIsCommandPaletteOpen(false)}
        projects={projects}
        conversations={conversations}
        currentProject={currentProject}
        mode={mode}
        onSwitchProject={switchProject}
        onSelectConversation={handleSelectConversation}
        onSwitchMode={(m: Mode) => setMode(m)}
        onExecuteCommand={handleCommand}
        onToggleRightPanel={() => setRightPanelOpen(!rightPanelOpen)}
        onToggleSettings={() => setDrawer((d) => (d === "settings" ? null : "settings"))}
      />
    </div>
  );
}
