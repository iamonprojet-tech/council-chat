import { useEffect, useRef, useState } from "react";
import { api, type GenerateResult, type Settings } from "./lib/api.ts";
import { connectWs, type WsClient } from "./lib/ws.ts";
import type { ConnectorInfo, Message, Mode, ServerEvent } from "./lib/types.ts";
import { ChatThread } from "./components/ChatThread.tsx";
import { Composer } from "./components/Composer.tsx";
import { ContextBar } from "./components/ContextBar.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import { ProjectSelector, type Project } from "./components/ProjectSelector.tsx";
import { SettingsPanel } from "./components/SettingsPanel.tsx";
import { WorkOrderPanel, type ExecState } from "./components/WorkOrderPanel.tsx";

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
  const [drawer, setDrawer] = useState<"settings" | "workorder" | null>(null);
  const [alerts, setAlerts] = useState<{ id: number; text: string }[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [wo, setWo] = useState<WoState>({ generating: false, result: null, status: "" });
  const [exec, setExec] = useState<ExecState | null>(null);
  const [contextPath, setContextPathState] = useState<string | null>(null);
  const [ctxBusy, setCtxBusy] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);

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
      // Charger les projets ; sélectionner le dernier utilisé.
      const projRes = await api.listProjects();
      // Défensif : si /api/projects renvoie une erreur (cookie invalide ou
      // backend mort), projRes.projects peut être undefined → fallback.
      const projList = projRes.projects ?? [];
      setProjects(projList);
      const lastId =
        localStorage.getItem("boby.currentProjectId") ??
        localStorage.getItem("hermes.currentProjectId");
      const initial = projList.find((p) => p.id === lastId) ?? projList[0] ?? null;
      setCurrentProject(initial);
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
    })();

    const ws = connectWs(onEvent, setConnected);
    wsRef.current = ws;
    return () => ws.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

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
    } else if (e.type === "cooldown") {
      pushAlert(`${e.connectorName} en cooldown (${e.reason}).`);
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
    // Nouvelle conversation liée au projet (UX simple : un switch = une page blanche).
    const conv = await api.createConversation(`Conseil — ${p.name}`, "direct", p.id);
    setConversationId(conv.id);
    setMessages([]);
    if (p.root_path) {
      await api.setContext(conv.id, p.root_path);
      setContextPathState(p.root_path);
    } else {
      setContextPathState(null);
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

  const cancelRun = async (): Promise<void> => {
    if (exec?.runId) {
      const r = await api.cancelExecutor(exec.runId);
      if (!r.ok) pushAlert(r.error ?? "Annulation impossible.");
    }
  };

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
        <ProjectSelector
          projects={projects}
          current={currentProject}
          onSwitch={switchProject}
          onCreate={createProjectAndSwitch}
        />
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
        <span className="appbar__status">
          <span className={`dot dot--${connected ? "on" : "off"}`} />
          {connected ? "connecté" : "hors-ligne"}
        </span>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => setDrawer((d) => (d === "workorder" ? null : "workorder"))}
        >
          Work order
        </button>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => setDrawer((d) => (d === "settings" ? null : "settings"))}
        >
          Paramètres
        </button>
      </header>

      <div className="layout">
        <div className="chat">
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
          />
        </div>

        {drawer === "settings" && (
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
        )}
        {drawer === "workorder" && (
          <WorkOrderPanel
            generating={wo.generating}
            result={wo.result}
            woStatus={wo.status}
            exec={exec}
            onGenerate={generateWO}
            onDecide={decideWO}
            onRun={runExecutor}
            onCancel={cancelRun}
            onClose={() => setDrawer(null)}
          />
        )}
      </div>

      <div className="alerts">
        {alerts.map((a) => (
          <div className="alert" key={a.id}>
            {a.text}
          </div>
        ))}
      </div>
    </div>
  );
}
