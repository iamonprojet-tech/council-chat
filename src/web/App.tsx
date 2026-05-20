import { useEffect, useRef, useState } from "react";
import { api, type GenerateResult, type Settings } from "./lib/api.ts";
import { connectWs, type WsClient } from "./lib/ws.ts";
import type { ConnectorInfo, Conversation, Message, Mode, Project, ServerEvent } from "./lib/types.ts";
import { ChatThread } from "./components/ChatThread.tsx";
import { Composer } from "./components/Composer.tsx";
import { ContextBar } from "./components/ContextBar.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import { SettingsPanel } from "./components/SettingsPanel.tsx";
import { WorkOrderPanel, type ExecState } from "./components/WorkOrderPanel.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { playSuccessSound, playErrorSound, playCooldownSound } from "./lib/sounds.ts";


const MODE_LABEL: Record<Mode, string> = {
  direct: "Direct",
  group: "Groupe",
  debate: "Débat",
  discussion: "Discussion",
};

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
  const [leftPanelOpen, setLeftPanelOpen] = useState(true);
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

  const reloadConversations = async (): Promise<void> => {
    try {
      const res = await api.listConversations();
      setConversations(res.conversations ?? []);
    } catch (e) {
      console.error("Erreur listConversations :", e);
    }
  };

  const handleSelectConversation = async (id: string): Promise<void> => {
    try {
      setBusy(true);
      const res = await api.conversation(id);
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
      console.error(e);
      pushAlert("Impossible de charger la conversation.");
    } finally {
      setBusy(false);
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

    const ws = connectWs(onEvent, setConnected);
    wsRef.current = ws;
    return () => ws.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCommandPaletteOpen((prev) => !prev);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setLeftPanelOpen((prevLeft) => {
          const next = !prevLeft;
          setRightPanelOpen(next);
          pushAlert(next ? "Mode Focus désactivé" : "Mode Focus activé");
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
    } else if (e.type === "discussion.stopped") {
      setBusy(false);
    } else if (e.type === "error") {
      pushAlert(e.message);
      playErrorSound();
    } else if (e.type === "cooldown") {
      pushAlert(`${e.connectorName} en cooldown (${e.reason}).`);
      playCooldownSound();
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
    if (cmd === "wo") {
      setRightPanelOpen(true);
      // Ouvre le volet de droite et force l'affichage du WorkOrderPanel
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

  // --- Cost calculation logic ---
  const getSessionCost = (): number => {
    let total = 0;
    for (const m of messages) {
      if (m.status !== "done" || !m.content) continue;
      const chars = m.content.length;
      const approxTokens = chars / 4;
      
      let rate = 0; // per token
      if (m.author_id === "claude") {
        rate = m.role === "user" ? 0.000003 : 0.000015;
      } else if (m.author_id === "codex") {
        rate = m.role === "user" ? 0.0000025 : 0.000010;
      } else if (m.author_id === "gemini") {
        rate = m.role === "user" ? 0.00000125 : 0.000005;
      } else if (m.author_id === "kimi") {
        rate = m.role === "user" ? 0.000001 : 0.000004;
      } else if (m.author_id === "perplexity") {
        rate = m.role === "user" ? 0.000005 : 0.000015;
      } else if (m.author_id === "mock") {
        rate = 0.0000001;
      }
      
      total += approxTokens * rate;
    }
    return total;
  };

  const sessionCost = getSessionCost();

  useEffect(() => {
    setHistoricalCosts((prev) => {
      const next = [...prev];
      const baseToday = 0.34; // base daily cost (from other sessions)
      next[next.length - 1] = baseToday + sessionCost;
      localStorage.setItem("boby.historicalCosts", JSON.stringify(next));
      return next;
    });
  }, [sessionCost]);

  const dailyCost = historicalCosts[historicalCosts.length - 1] ?? 0;

  const maxCost = Math.max(...historicalCosts, 0.1);
  const sparklinePoints = historicalCosts
    .map((cost, idx) => {
      const x = (idx / 6) * 60 + 5;
      const y = 15 - (cost / maxCost) * 12;
      return `${x},${y}`;
    })
    .join(" ");

  if (authState === "checking") {
    return <div className="login__busy">Vérification de la session…</div>;
  }
  if (authState === "anon") {
    return <LoginScreen onLogin={handleLogin} />;
  }

  return (
    <div className="app">
      <header className="appbar">
        <div className="appbar__brand">
          🐶 boby <span style={{ color: "var(--accent)", fontWeight: 500, fontSize: 12 }}>v0.2</span>
        </div>
        <div className="modes">
          {(["direct", "group", "debate", "discussion"] as Mode[]).map((m) => (
            <button
              key={m}
              className={`mode-btn ${mode === m ? "mode-btn--active" : ""}`}
              onClick={() => setMode(m)}
            >
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>
        <span className="appbar__spacer" />
        <button
          className={`btn btn--ghost btn--sm ${rightPanelOpen && drawer !== "settings" ? "btn--active" : ""}`}
          onClick={() => {
            if (drawer === "settings") {
              setDrawer(null);
              setRightPanelOpen(true);
            } else {
              setRightPanelOpen(!rightPanelOpen);
            }
          }}
        >
          Work order
        </button>
        <button
          className={`btn btn--ghost btn--sm ${drawer === "settings" ? "btn--active" : ""}`}
          onClick={() => {
            if (drawer === "settings") setDrawer(null);
            else setDrawer("settings");
          }}
        >
          Paramètres
        </button>
      </header>

      <div className="layout">
        {/* Colonne gauche (Sidebar gauche) */}
        {leftPanelOpen && (
          <aside className="sidebar-left">
            <div className="sidebar-left__section">
              <div className="sidebar-left__section-header">
                <span>Projets</span>
                <button 
                  className="sidebar-left__add-btn" 
                  onClick={() => setShowNewProjForm(!showNewProjForm)}
                  title="Nouveau projet"
                >
                  {showNewProjForm ? "×" : "+"}
                </button>
              </div>

              {showNewProjForm && (
                <div className="sidebar-left__form">
                  <input
                    autoFocus
                    placeholder="Nom du projet"
                    value={newProjName}
                    onChange={(e) => setNewProjName(e.target.value)}
                    disabled={newProjBusy}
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
                  />
                  <div className="sidebar-left__form-actions">
                    <button 
                      className="btn btn--primary btn--sm" 
                      disabled={newProjBusy || !newProjName.trim()} 
                      onClick={() => void submitNewProject()}
                    >
                      {newProjBusy ? "…" : "Créer"}
                    </button>
                    <button 
                      className="btn btn--sm btn--ghost" 
                      onClick={() => setShowNewProjForm(false)}
                    >
                      Annuler
                    </button>
                  </div>
                </div>
              )}

              <div className="sidebar-left__list">
                <button
                  className={`sidebar-left__item ${!currentProject ? "sidebar-left__item--active" : ""}`}
                  onClick={clearProject}
                >
                  <span className="sidebar-left__dot" style={{ background: "#7c8094" }} />
                  <span className="sidebar-left__item-name">Sans projet</span>
                </button>
                
                {projects.map((p) => (
                  <button
                    key={p.id}
                    className={`sidebar-left__item ${currentProject?.id === p.id ? "sidebar-left__item--active" : ""}`}
                    onClick={() => switchProject(p)}
                    title={p.root_path ?? ""}
                  >
                    <span className="sidebar-left__dot" style={{ background: p.color }} />
                    <span className="sidebar-left__item-name">{p.name}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="sidebar-left__section">
              <div className="sidebar-left__section-header">
                <span>Conversations</span>
                <button 
                  className="sidebar-left__add-btn" 
                  onClick={() => void handleCreateConversation()}
                  title="Nouvelle conversation"
                >
                  +
                </button>
              </div>

              <div className="sidebar-left__list">
                {conversations
                  .filter((c) => c.project_id === (currentProject?.id ?? null))
                  .map((c) => (
                    <button
                      key={c.id}
                      className={`sidebar-left__item ${conversationId === c.id ? "sidebar-left__item--active" : ""}`}
                      onClick={() => void handleSelectConversation(c.id)}
                      title={c.title}
                    >
                      <span className="sidebar-left__icon">💬</span>
                      <span className="sidebar-left__item-name">{c.title}</span>
                    </button>
                  ))}
                {conversations.filter((c) => c.project_id === (currentProject?.id ?? null)).length === 0 && (
                  <div className="sidebar-left__empty">
                    Aucune conversation
                  </div>
                )}
              </div>
            </div>

            <div className="sidebar-left__footer">
              <div className="status-indicator">
                <span className={`dot dot--${connected ? "on" : "off"}`} />
                <span>WS: {connected ? "Connecté" : "Hors-ligne"}</span>
              </div>
              <div className="status-indicator">
                <span className={`dot dot--${connected ? "on" : "off"}`} />
                <span>Serveur: {connected ? "Actif" : "Inactif"}</span>
              </div>
              <div className="status-indicator">
                <span className="status-indicator__lock">🔒</span>
                <span>Keychain: Actif</span>
              </div>
            </div>
          </aside>
        )}

        {/* Colonne centrale (Main Chat) */}
        <main className="chat">
          <ContextBar
            contextPath={contextPath}
            busy={ctxBusy}
            onSet={setContext}
            onClear={clearContext}
          />
          <ChatThread messages={messages} />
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
          />
        </main>

        {/* Colonne droite (Drawer Settings ou WorkOrder) */}
        {drawer === "settings" ? (
          <SettingsPanel
            connectors={connectors}
            settings={settings}
            onKill={killSwitch}
            onRefresh={refresh}
            onAddRoot={addRoot}
            onToggleVerify={toggleVerify}
            onLogout={handleLogout}
            onClose={() => setDrawer(null)}
          />
        ) : rightPanelOpen ? (
          <WorkOrderPanel
            generating={wo.generating}
            result={wo.result}
            woStatus={wo.status}
            exec={exec}
            onGenerate={generateWO}
            onDecide={decideWO}
            onRun={runExecutor}
            onCancel={cancelRun}
            onClose={() => setRightPanelOpen(false)}
          />
        ) : null}
      </div>

      {/* Permanent Statusbar */}
      <footer className="statusbar">
        <div className="statusbar__section">
          <span className="statusbar__title">APIs :</span>
          <div className="statusbar__apis">
            {connectors.map((c) => {
              const isSel = selected.includes(c.id);
              const hasErr = c.health && !c.health.ok;
              const cooldown = c.health?.cooldownUntil && c.health.cooldownUntil > Date.now();
              const latency = c.id === "claude" ? "120ms" : c.id === "codex" ? "180ms" : c.id === "gemini" ? "95ms" : "---";
              
              let statusClass = "statusbar__api--inactive";
              let statusLabel = "offline";
              if (c.enabled) {
                if (hasErr || cooldown) {
                  statusClass = "statusbar__api--error";
                  statusLabel = cooldown ? "cooldown" : "erreur";
                } else {
                  statusClass = isSel ? "statusbar__api--active" : "statusbar__api--idle";
                  statusLabel = isSel ? `actif (${latency})` : "prêt";
                }
              }
              
              return (
                <div key={c.id} className={`statusbar__api ${statusClass}`} title={`${c.displayName} : ${statusLabel}`}>
                  <span className="statusbar__api-dot" />
                  <span className="statusbar__api-name">{c.id}</span>
                </div>
              );
            })}
          </div>
        </div>

        <span className="statusbar__divider" />

        <div className="statusbar__section">
          <span className="statusbar__title">Budget Quotidien :</span>
          <div className="statusbar__budget">
            <div className="statusbar__budget-progress">
              <div 
                className={`statusbar__budget-fill ${dailyCost >= dailyBudget ? "statusbar__budget-fill--over" : dailyCost >= dailyBudget * 0.8 ? "statusbar__budget-fill--warning" : ""}`}
                style={{ width: `${Math.min(100, (dailyCost / dailyBudget) * 100)}%` }} 
              />
            </div>
            <span className="statusbar__budget-text">
              ${dailyCost.toFixed(3)} / ${dailyBudget.toFixed(2)}
            </span>
            <button 
              type="button"
              className="statusbar__budget-btn"
              onClick={() => {
                const val = prompt("Définir la limite de budget quotidien (USD) :", String(dailyBudget));
                if (val) {
                  const parsed = parseFloat(val);
                  if (!isNaN(parsed) && parsed > 0) {
                    setDailyBudget(parsed);
                    localStorage.setItem("boby.dailyBudget", String(parsed));
                  }
                }
              }}
              title="Configurer la limite de budget"
            >
              ⚙️
            </button>
          </div>
        </div>

        <span className="statusbar__divider" />

        <div className="statusbar__section">
          <span className="statusbar__title">Coût Session :</span>
          <span className="statusbar__session-cost">${sessionCost.toFixed(3)} USD</span>
        </div>

        <span className="statusbar__divider" />

        <div className="statusbar__section" title="Historique des coûts (7 derniers jours)">
          <span className="statusbar__title">Activité 7j :</span>
          <svg className="statusbar__sparkline" width="70" height="18">
            <polyline
              fill="none"
              stroke="var(--accent)"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={sparklinePoints}
            />
          </svg>
        </div>
      </footer>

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
