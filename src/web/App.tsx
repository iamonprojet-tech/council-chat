import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ConversationPreview, type GenerateResult, type Settings } from "./lib/api.ts";
import { connectWs, type WsClient } from "./lib/ws.ts";
import type { Attachment, ConnectorInfo, Message, Mode, ServerEvent } from "./lib/types.ts";
import { ChatThread } from "./components/ChatThread.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { Composer } from "./components/Composer.tsx";
import { ContextBar } from "./components/ContextBar.tsx";
import { Dashboard } from "./components/Dashboard.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import { ProjectSelector, type Project } from "./components/ProjectSelector.tsx";
import { SettingsPanel } from "./components/SettingsPanel.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { WorkOrderPanel, type ExecState } from "./components/WorkOrderPanel.tsx";

type View = "chat" | "dashboard";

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
  const [conversations, setConversations] = useState<ConversationPreview[]>([]);
  const [convsLoading, setConvsLoading] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem("boby.sidebarCollapsed") === "1"; }
    catch { return false; }
  });
  const [view, setView] = useState<View>("chat");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<Attachment[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [convAttachments, setConvAttachments] = useState<Attachment[]>([]);

  const wsRef = useRef<WsClient | null>(null);
  const currentProjectIdRef = useRef<string | null>(null);
  currentProjectIdRef.current = currentProject?.id ?? null;
  // Audit Codex P2 : ref pour la conv courante, car le callback WebSocket
  // est registered avec une closure qui capture l'état initial. Sans ref,
  // turn.complete utilise `conversationId === null` au premier boot.
  const currentConversationIdRef = useRef<string | null>(null);
  currentConversationIdRef.current = conversationId;

  const refreshConversations = useCallback(async (projectIdOverride?: string | null): Promise<void> => {
    // projectIdOverride : `undefined` = utilise currentProject, sinon override.
    // pid `string` = ce projet, `null` = pas de projet courant → toutes les
    // convs (mode "vue globale").
    const pid =
      projectIdOverride === undefined ? currentProjectIdRef.current : projectIdOverride;
    setConvsLoading(true);
    try {
      const r = await api.listConversations({
        projectId: pid ?? undefined,
        preview: true,
      });
      setConversations(r.conversations ?? []);
    } finally {
      setConvsLoading(false);
    }
  }, []);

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
      currentProjectIdRef.current = initial?.id ?? null;
      // Recharge la liste des conversations du projet, puis ouvre la plus
      // récente. S'il n'y en a aucune, on en crée une (1ère utilisation).
      const convsRes = await api.listConversations({
        projectId: initial?.id ?? undefined,
        preview: true,
      });
      const convList = convsRes.conversations ?? [];
      setConversations(convList);
      if (convList.length > 0) {
        const last = convList[0];
        setConversationId(last.id);
        setView("chat");
        // Hydrate messages + contextPath + attachments de la conv existante.
        // Audit Codex P2 : sans listAttachments ici, les tiles d'une conv
        // restaurée au boot étaient invisibles tant que l'user n'avait pas
        // switché.
        const [detail, attRes] = await Promise.all([
          api.conversation(last.id),
          api.listAttachments(last.id),
        ]);
        if (Array.isArray(detail.messages)) setMessages(detail.messages);
        setConvAttachments(attRes.attachments ?? []);
        const ctx = (detail.conversation as { context_path?: string | null } | undefined)
          ?.context_path ?? null;
        setContextPathState(ctx);
      } else {
        // Aucune conv : on N'ouvre PAS une conv vide automatiquement.
        // Le dashboard s'affiche avec le bouton « Nouvelle conversation ».
        setConversationId(null);
        setMessages([]);
        setContextPathState(null);
        setView("dashboard");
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
  // Audit Codex P2 : on filtre les events au niveau du conversation_id
  // courant. Sinon, switcher de conv pendant qu'un tour produit encore des
  // events (group/debate/discussion sont lents) injecterait les bulles de
  // l'ancienne conv dans la nouvelle.
  function onEvent(e: ServerEvent): void {
    if (e.type === "message.created") {
      if (e.message.conversation_id !== currentConversationIdRef.current) return;
      setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
    } else if (e.type === "message.chunk") {
      setMessages((m) =>
        m.map((x) => (x.id === e.messageId ? { ...x, content: x.content + e.delta } : x)),
      );
    } else if (e.type === "message.done") {
      setMessages((m) =>
        m.map((x) => (x.id === e.messageId ? { ...x, status: e.status } : x)),
      );
    } else if (e.type === "message.replaced") {
      // Audit Codex P2 : remplace le contenu complet du message (cas PASS
      // en mode discussion : le serveur substitue « PASS » par
      // « (X passe son tour) » côté DB et notifie le client).
      setMessages((m) =>
        m.map((x) =>
          x.id === e.messageId
            ? { ...x, content: e.content, meta: e.meta ?? x.meta }
            : x,
        ),
      );
    } else if (e.type === "turn.complete") {
      setBusy(false);
      // À la fin d'un tour, la conv a un nouveau dernier message et un
      // updated_at frais — recharge la sidebar pour refléter le preview.
      void refreshConversations();
      // Re-fetch les attachments : le user msg vient d'être bindé.
      // Utilise e.conversationId (event payload) ou le ref — pas le state
      // capturé par closure qui peut être stale (audit Codex P2).
      const targetConvId = e.conversationId ?? currentConversationIdRef.current;
      if (targetConvId) {
        void api.listAttachments(targetConvId).then((r) => {
          // N'écrase que si on est toujours sur cette même conv (l'user
          // a pu changer entre temps).
          if (currentConversationIdRef.current === targetConvId) {
            setConvAttachments(r.attachments ?? []);
          }
        });
      }
    } else if (e.type === "discussion.stopped") {
      setBusy(false);
      void refreshConversations();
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
    if (pendingAttachments.length > 0) {
      payload.attachmentIds = pendingAttachments.map((a) => a.id);
    }
    wsRef.current.send(payload);
    setBusy(true);
    // Les attachments viennent d'être bindés au message — on vide la liste
    // côté UI pour la prochaine question.
    setPendingAttachments([]);

    // Auto-titre : si la conv a un titre générique ("Conseil — X" ou
    // "Nouvelle conversation"), on utilise les 60 premiers caractères du
    // premier message user comme titre. Best-effort : ne bloque pas l'envoi.
    if (messages.length === 0) {
      const currentTitle = conversations.find((c) => c.id === conversationId)?.title ?? "";
      const isGeneric =
        /^Conseil(\s|$|—)/.test(currentTitle) ||
        /^Nouvelle conversation/i.test(currentTitle);
      if (isGeneric) {
        const newTitle = text.trim().replace(/\s+/g, " ").slice(0, 60) || currentTitle;
        if (newTitle !== currentTitle) {
          void api.renameConversation(conversationId, newTitle).then((r) => {
            if (r.ok) {
              setConversations((arr) =>
                arr.map((c) =>
                  c.id === conversationId
                    ? { ...c, title: r.conversation?.title ?? newTitle }
                    : c,
                ),
              );
            }
          });
        }
      }
    }
  };

  const stopDiscussion = (): void => {
    if (!conversationId || !wsRef.current) return;
    wsRef.current.send({ type: "stop", conversationId });
  };

  // ---- Attachments ----
  const attachFiles = async (files: File[]): Promise<void> => {
    if (!conversationId) return;
    setUploadingCount((n) => n + files.length);
    try {
      const r = await api.uploadAttachments(conversationId, files);
      if (r.error) {
        pushAlert(`Upload échoué : ${r.error}`);
        return;
      }
      if (r.errors && r.errors.length > 0) {
        for (const e of r.errors) pushAlert(`« ${e.filename} » : ${e.error}`);
      }
      if (r.attachments && r.attachments.length > 0) {
        setPendingAttachments((prev) => [...prev, ...(r.attachments ?? [])]);
      }
    } finally {
      setUploadingCount((n) => Math.max(0, n - files.length));
    }
  };

  const removeAttachment = async (id: string): Promise<void> => {
    // Optimiste : retire du state, puis supprime côté serveur.
    setPendingAttachments((prev) => prev.filter((a) => a.id !== id));
    const r = await api.deleteAttachment(id);
    if (!r.ok) {
      pushAlert(r.error ?? "Suppression impossible.");
      // Rollback en cas d'échec serveur — on re-fetch la liste.
      if (conversationId) {
        const fresh = await api.listAttachments(conversationId);
        const unbinded = (fresh.attachments ?? []).filter((a) => a.message_id === null);
        setPendingAttachments(unbinded);
      }
    }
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
    currentProjectIdRef.current = p.id;
    localStorage.setItem("boby.currentProjectId", p.id);
    // Reprend la dernière conversation du projet plutôt que d'en créer une
    // nouvelle systématiquement (sinon, switcher de projet polluait la base
    // de convs vides).
    resetConvScopedState();
    setConvAttachments([]);
    const r = await api.listConversations({ projectId: p.id, preview: true });
    const convList = r.conversations ?? [];
    setConversations(convList);
    // Switcher de projet ouvre le dashboard du nouveau projet pour donner
    // un aperçu global. La sidebar reste navigable.
    setView("dashboard");
    setConversationId(null);
    setMessages([]);
    setContextPathState(p.root_path ?? null);
  };

  // ---- Sidebar / Dashboard handlers ------------------------------------
  const showDashboard = (): void => {
    setView("dashboard");
  };
  // Audit Codex P2 : reset des états per-conv (attachments pending, work
  // order et exec en cours, etc.) à chaque changement de conv. Sinon les
  // états de l'ancienne conv leakent dans la nouvelle (pendingAttachmentIds
  // sont envoyés au mauvais message, exec drawer affiche un run d'une
  // autre conv, etc.).
  const resetConvScopedState = (): void => {
    setPendingAttachments([]);
    setUploadingCount(0);
    setWo({ generating: false, result: null, status: "" });
    setExec(null);
    setDrawer(null);
  };

  const loadConversation = async (id: string): Promise<void> => {
    if (id === conversationId && view === "chat") return;
    setView("chat");
    if (id === conversationId) return;
    resetConvScopedState();
    // Fetch en parallèle : messages + attachments de la conv.
    const [detail, attRes] = await Promise.all([
      api.conversation(id),
      api.listAttachments(id),
    ]);
    setConvAttachments(attRes.attachments ?? []);
    const conv = detail.conversation as
      | { id: string; context_path?: string | null; project_id?: string | null }
      | undefined;
    if (!conv) {
      pushAlert("Conversation introuvable.");
      return;
    }
    setConversationId(id);
    setMessages(Array.isArray(detail.messages) ? detail.messages : []);
    setContextPathState(conv.context_path ?? null);
    // Si la conv appartient à un autre projet, synchronise currentProject.
    if (conv.project_id && conv.project_id !== currentProjectIdRef.current) {
      const target = projects.find((p) => p.id === conv.project_id);
      if (target) {
        setCurrentProject(target);
        currentProjectIdRef.current = target.id;
        localStorage.setItem("boby.currentProjectId", target.id);
      }
    }
  };

  const createNewConversation = async (): Promise<void> => {
    const p = currentProject;
    resetConvScopedState();
    setConvAttachments([]);
    const conv = await api.createConversation(
      p ? `Conseil — ${p.name}` : "Conseil",
      "direct",
      p?.id ?? null,
    );
    setConversationId(conv.id);
    setMessages([]);
    setView("chat");
    if (p?.root_path) {
      // Audit Codex P2 : on ignorait la réponse de setContext et on
      // affichait le contexte comme actif même si le backend l'avait
      // refusé (hors allowlist). Maintenant on check r.ok avant.
      const ctx = await api.setContext(conv.id, p.root_path);
      if (ctx.ok) {
        setContextPathState(ctx.contextPath);
      } else {
        setContextPathState(null);
        pushAlert(
          ctx.error ?? `Contexte « ${p.root_path} » refusé (hors allowlist). ` +
          "Ajoute-le dans Paramètres → Dossiers autorisés.",
        );
      }
    } else {
      setContextPathState(null);
    }
    await refreshConversations();
  };

  const renameConv = async (id: string, title: string): Promise<void> => {
    const r = await api.renameConversation(id, title);
    if (!r.ok) {
      pushAlert(r.error ?? "Renommage impossible.");
      return;
    }
    // Update optimiste local : pas besoin de re-fetch toute la liste.
    setConversations((arr) =>
      arr.map((c) => (c.id === id ? { ...c, title: r.conversation?.title ?? title } : c)),
    );
  };

  const deleteConv = async (id: string): Promise<void> => {
    const r = await api.deleteConversation(id);
    if (!r.ok) {
      pushAlert(r.error ?? "Suppression impossible.");
      return;
    }
    setConversations((arr) => arr.filter((c) => c.id !== id));
    if (conversationId === id) {
      // La conv active vient d'être supprimée → fallback sur la suivante
      // ou nouvelle conv si liste vide.
      const remaining = conversations.filter((c) => c.id !== id);
      if (remaining.length > 0) {
        await loadConversation(remaining[0].id);
      } else {
        await createNewConversation();
      }
    }
  };

  const toggleSidebar = (): void => {
    setSidebarCollapsed((c) => {
      const next = !c;
      try { localStorage.setItem("boby.sidebarCollapsed", next ? "1" : "0"); } catch { /* ok */ }
      return next;
    });
  };

  // Raccourcis clavier globaux. Mod = Cmd (Mac) / Ctrl. Nav sans mod (j/k
  // façon vim) actif uniquement hors champs texte.
  useEffect(() => {
    const isEditable = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      if (el.isContentEditable) return true;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
    };
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod) {
        if (e.key.toLowerCase() === "b" && !e.shiftKey) {
          e.preventDefault();
          toggleSidebar();
        } else if (e.shiftKey && e.key.toLowerCase() === "o") {
          e.preventDefault();
          void createNewConversation();
        } else if (e.key.toLowerCase() === "j" && !e.shiftKey) {
          e.preventDefault();
          setView("dashboard");
        } else if (e.key.toLowerCase() === "k" && !e.shiftKey) {
          e.preventDefault();
          setPaletteOpen((o) => !o);
        }
        return;
      }
      // Nav vim-style hors champs texte.
      if (isEditable(e.target)) return;
      if (e.key === "j" || e.key === "k") {
        if (conversations.length === 0) return;
        e.preventDefault();
        const idx = conversations.findIndex((c) => c.id === conversationId);
        const dir = e.key === "j" ? 1 : -1;
        let next = idx + dir;
        if (next < 0) next = conversations.length - 1;
        if (next >= conversations.length) next = 0;
        void loadConversation(conversations[next].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProject, conversations, conversationId]);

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
        <Sidebar
          collapsed={sidebarCollapsed}
          onToggleCollapsed={toggleSidebar}
          conversations={conversations}
          currentConversationId={view === "chat" ? conversationId : null}
          currentProject={currentProject}
          loading={convsLoading}
          dashboardActive={view === "dashboard"}
          onShowDashboard={showDashboard}
          onSelect={(id) => void loadConversation(id)}
          onNew={() => void createNewConversation()}
          onRename={(id, title) => void renameConv(id, title)}
          onDelete={(id) => void deleteConv(id)}
        />
        {view === "dashboard" ? (
          <Dashboard
            currentProject={currentProject}
            onSelectConversation={(id) => void loadConversation(id)}
            onNewConversation={() => void createNewConversation()}
            onOpenWorkOrder={() => setDrawer("workorder")}
            onOpenSettings={() => setDrawer("settings")}
          />
        ) : (
          <div className="chat">
            <ContextBar
              contextPath={contextPath}
              busy={ctxBusy}
              onSet={setContext}
              onClear={clearContext}
            />
            <ChatThread messages={messages} attachments={convAttachments} />
            <Composer
              connectors={connectors}
              selected={selected}
              mode={mode}
              judgeId={judgeId}
              busy={busy}
              maxRounds={maxRounds}
              attachments={pendingAttachments}
              uploadingCount={uploadingCount}
              onToggle={toggle}
              onSelectAll={selectAll}
              onJudge={setJudgeId}
              onSend={send}
              onMaxRounds={setMaxRounds}
              onStop={stopDiscussion}
              onAttach={attachFiles}
              onRemoveAttachment={(id) => void removeAttachment(id)}
            />
          </div>
        )}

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

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        conversations={conversations}
        projects={projects}
        currentProject={currentProject}
        currentMode={mode}
        onSelectConversation={(id) => void loadConversation(id)}
        onSwitchProject={(p) => void switchProject(p)}
        onSwitchMode={(m) => setMode(m)}
        onNewConversation={() => void createNewConversation()}
        onShowDashboard={() => setView("dashboard")}
        onToggleSidebar={toggleSidebar}
        onOpenSettings={() => setDrawer("settings")}
        onOpenWorkOrder={() => setDrawer("workorder")}
        onLogout={() => void handleLogout()}
      />
    </div>
  );
}
