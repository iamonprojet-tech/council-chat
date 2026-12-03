import { MoneyProvider } from "./lib/useMoney.tsx";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { api, type Assistant, type GenerateResult, type Settings } from "./lib/api.ts";
import { confirm as askConfirm } from "./lib/confirm.ts";
import { errorMessage } from "./lib/api_error.ts";
import { DAY_CHANGED } from "./components/claude/ShellV2.tsx";
import { connectWs, onServerEvent, type WsClient } from "./lib/ws.ts";
import { onSessionLost, SESSION_LOST_MESSAGE } from "./lib/session_lost.ts";
import {
  matchesConfirmedProjectBinding,
  resolvePersistedProject,
} from "./lib/engine_workspace_state.ts";
import type { ConnectorInfo, Conversation, Message, Mode, Project, ServerEvent } from "./lib/types.ts";
import { MODE_LABEL, MODES } from "./lib/modes.ts";
import { resolveCoreCouncilIds } from "./lib/council_preset.ts";
import { estimateTurnCost, needsCostConfirmation } from "./lib/turn_estimate.ts";
import { pauseAlert, recordedCast } from "./lib/discuter_v2.ts";
import {
  costsByAuthor,
  formatEstimatedUsd,
  parseAgentBudget,
  type AgentBudget,
  parseSevenDayUsage,
  totalSessionCost,
  totalTokenCount,
} from "./lib/pricing.ts";
import { ChatThread } from "./components/ChatThread.tsx";
import { Composer, type ComposerSendBinding } from "./components/Composer.tsx";
import { ContextBar } from "./components/ContextBar.tsx";
import { LoginScreen } from "./components/LoginScreen.tsx";
import { hasUnsavedEditorSessions, clearEditorSessions } from "./lib/editor_session.ts";
import { AppDialog } from "./components/AppDialog.tsx";
// PR-PERF v0.94.0 — lazy-load des panels lourds pour réduire le bundle initial.
// Le chat (ChatThread + Composer) reste eager. Suspense fallback simple.
const SettingsPanel = lazy(() => import("./components/SettingsPanel.tsx").then((m) => ({ default: m.SettingsPanel })));
const ClassroomPanel = lazy(() => import("./components/ClassroomPanel.tsx").then((m) => ({ default: m.ClassroomPanel })));
const TerminalPanel = lazy(() => import("./components/TerminalPanel.tsx").then((m) => ({ default: m.TerminalPanel })));
const Bureau = lazy(() => import("./components/claude/Bureau.tsx"));
const AgenticRunsPanel = lazy(() => import("./components/AgenticRunsPanel.tsx").then((m) => ({ default: m.AgenticRunsPanel })));
const EngineRunsPanel = lazy(() => import("./components/EngineRunsPanel.tsx").then((m) => ({ default: m.EngineRunsPanel })));
const EditorPanel = lazy(() => import("./components/EditorPanel.tsx").then((m) => ({ default: m.EditorPanel })));
const DevStudioPanel = lazy(() => import("./components/DevStudioPanel.tsx").then((m) => ({ default: m.DevStudioPanel })));
const MemoryPage = lazy(() => import("./pages/Memory.tsx").then((m) => ({ default: m.MemoryPage })));
const ProjectDashboard = lazy(() => import("./components/ProjectDashboard.tsx").then((m) => ({ default: m.ProjectDashboard })));
const ConnectorsMarketplace = lazy(() => import("./components/ConnectorsMarketplace.tsx").then((m) => ({ default: m.ConnectorsMarketplace })));
const ConnectorsAdmin = lazy(() => import("./components/ConnectorsAdmin.tsx").then((m) => ({ default: m.ConnectorsAdmin })));
const RoutinesPanel = lazy(() => import("./components/RoutinesPanel.tsx").then((m) => ({ default: m.RoutinesPanel })));
const AssistantsPanel = lazy(() => import("./components/AssistantsPanel.tsx").then((m) => ({ default: m.AssistantsPanel })));
const MyDay = lazy(() => import("./components/MyDay.tsx").then((m) => ({ default: m.MyDay })));
const AValiderV2 = lazy(() => import("./components/claude/AValiderV2.tsx").then((m) => ({ default: m.AValiderV2 })));
const HomeDashboard = lazy(() => import("./components/HomeDashboard.tsx").then((m) => ({ default: m.HomeDashboard })));
import type { HomeEvent } from "./components/HomeDashboard.tsx";
const PacksPanel = lazy(() => import("./components/PacksPanel.tsx").then((m) => ({ default: m.PacksPanel })));
import { WorkOrderPanel, type ExecState, type Isolation } from "./components/WorkOrderPanel.tsx";
import { applyCliEvent, isCliEvent } from "./lib/cli_hooks_view.ts";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { Topbar } from "./components/Topbar.tsx";
import { NavDock, type NavId } from "./components/NavDock.tsx";
import type { DayTarget } from "./lib/my_day.ts";
import { formatUsd, navWithoutV2 } from "./lib/shell_v2.ts";
import { SystemOverview } from "./components/SystemOverview.tsx";
import { ActivityFeed, type ActivityEvent } from "./components/ActivityFeed.tsx";
import { UsageChart } from "./components/UsageChart.tsx";
import { AgentBar } from "./components/AgentBar.tsx";
import { Statusbar } from "./components/Statusbar.tsx";
import { CommandCenter } from "./components/CommandCenter.tsx";
import { playSuccessSound, playErrorSound, playCooldownSound } from "./lib/sounds.ts";
import { useUIStore } from "./store/uiStore.ts";
import { takePendingFileIds, uploadRefusal, usePendingFiles } from "./lib/pending_files.ts";
import { sendWithFiles, uploadConversationFile } from "./lib/send_with_files.ts";
import { modelsForEstimate, modelsForSend, useModelStore } from "./store/modelStore.ts";
import { ClaudeShell } from "./components/claude/ClaudeShell.tsx";
import { HALT_ALL, V3ConfierHost } from "./components/claude/ShellV3.tsx";
import { ProjetPage } from "./components/claude/ProjetPage.tsx";
import { refocusConfier } from "./components/claude/accueilSlots.ts";
import { requestTitle, simpleCost } from "./lib/shell_v3.ts";
import { clearChatDrafts, confirmPendingSend, keepPendingSend, pendingSends, type PendingSend } from "./lib/send_receipts.ts";
import { draftStoreKey, loadDraft, saveDraft } from "./lib/draft_store.ts";
import { EMPTY_HISTORY, markSeen, trackTurns, type LiveHistory } from "./lib/live_history.ts";
import { classifyWhoami, resolveClassroomAuthGate, resolveV3AuthGate } from "./lib/v3_auth_gate.ts";
import { takeNavLink, type NavLink } from "./lib/nav_link.ts";
import { previewAsk } from "./lib/home_ask.ts";
import {
  isConnectorSelectable,
  keepSelectableSelection,
  selectableConnectorIds,
} from "./lib/connector_selection.ts";
import type { ReactNode } from "react";

const LazyFallback = (): React.ReactElement => (
  <div style={{ padding: 20, color: "var(--muted, #888)", fontSize: 13 }}>Chargement…</div>
);


interface WoState {
  conversationId?: string | null;
  loading?: boolean;
  generating: boolean;
  result: GenerateResult | null;
  status: string;
  deciding?: boolean;
  decisionError?: string;
}

const TEAM_KEY = "boby.equipe";
/** Équipe d'IA choisie la dernière fois sur cet appareil. */
function savedTeam(): string[] {
  try { const v: unknown = JSON.parse(localStorage.getItem(TEAM_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; }
  catch { return []; }
}

export function App(): React.ReactElement {
  const selectedModels = useModelStore(s => s.models);
  // Feature flag refonte UI V3 (cf docs/boby_claude_theme_v3.jsx).
  // Activation via ?v3=1 dans l'URL — pas de localStorage, pas de cookie,
  // l'URL est la seule source de vérité tant que la V3 n'est pas validée
  // bout en bout. Calculé une fois au mount (URL ne change pas en cours
  // de session sans reload), donc useMemo([], []).
  const v3Flag = useMemo<"" | "1" | "monolith">(() => {
    if (typeof window === "undefined") return "";
    const v = new URLSearchParams(window.location.search).get("v3");
    if (v === "1") return "1";
    if (v === "monolith") return "monolith";
    return "";
  }, []);

  // Refonte UI « style claude.ai » — DÉFAUT depuis 9-juin (validée). Échappatoire
  // vers l'ancienne UI via ?ui=legacy. Les flags ?v3 / ?classroom restent prioritaires.
  const uiClaude = useMemo<boolean>(() => {
    if (typeof window === "undefined") return true;
    return new URLSearchParams(window.location.search).get("ui") !== "legacy";
  }, []);

  // PR-UX-V2 — Classroom standalone (?classroom=1) conservé en backward
  // compat. La voie principale est désormais l'onglet "Classroom" du NavDock
  // (cf activeNav === "classroom" plus bas).
  const classroomFlag = useMemo<boolean>(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("classroom") === "1";
  }, []);
  const [authState, setAuthState] = useState<"checking" | "anon" | "authed" | "error">("checking");
  const [connectors, setConnectors] = useState<ConnectorInfo[]>([]);
  const [connected, setConnected] = useState(false);
  const [mode, setMode] = useState<Mode>("boby");
  const [selected, setSelected] = useState<string[]>([]);
  const [judgeId, setJudgeId] = useState("");
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [busy, setBusy] = useState(false);
  // `busy` couvre aussi les chargements ; ceci ne dit que « un tour tourne »
  // (ligne d'avancement du fil, « boby répond… » de la barre d'état).
  const [turnRunning, setTurnRunning] = useState(false);
  const [maxRounds, setMaxRounds] = useState(2);
  const drawer = useUIStore((s) => s.drawer);
  const setDrawer = useUIStore((s) => s.setDrawer);
  const toggleDrawer = useUIStore((s) => s.toggleDrawer);
  const rightPanelOpen = useUIStore((s) => s.rightPanelOpen);
  const setRightPanelOpen = useUIStore((s) => s.setRightPanelOpen);
  const toggleRightPanel = useUIStore((s) => s.toggleRightPanel);
  const isCommandPaletteOpen = useUIStore((s) => s.isCommandPaletteOpen);
  const setCommandPaletteOpen = useUIStore((s) => s.setCommandPaletteOpen);
  const toggleCommandPalette = useUIStore((s) => s.toggleCommandPalette);
  // Change à chaque fermeture de la palette : une discussion choisie puis abandonnée (Échap, ⌘K)
  // pendant son chargement ne ramène pas sur Discuter.
  const paletteNav = useRef(0);
  useEffect(() => {
    if (!isCommandPaletteOpen) paletteNav.current += 1;
  }, [isCommandPaletteOpen]);
  const hydrateUiPrefs = useUIStore((s) => s.hydrateUiPrefs);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  // Assistants personnels : lus au démarrage, relus quand leur écran les modifie.
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  // Session expirée : la réponse 401 n'a pas de liste, et `undefined` faisait planter l'écran avant la page de connexion.
  const reloadAssistants = (): void => { void api.listAssistants().then((r) => setAssistants(r.assistants ?? []), () => undefined); };
  useEffect(reloadAssistants, []);
  const [archivedConversations, setArchivedConversations] = useState<Conversation[]>([]);
  const [showNewProjForm, setShowNewProjForm] = useState(false);
  const [newProjName, setNewProjName] = useState("");
  const [newProjPath, setNewProjPath] = useState("");
  const [newProjBusy, setNewProjBusy] = useState(false);
  const [alerts, setAlerts] = useState<{ id: number; text: string }[]>([]);
  /**
   * Round de débat en cours (null hors débat) — cf event `round.start`.
   * `done` compte les agents ayant terminé DANS ce round, pour afficher
   * « agent 4/7 » et non un simple libellé figé (audit P0 #4).
   */
  const [roundProgress, setRoundProgress] = useState<
    { round: number; label: string; total: number; done: number } | null
  >(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [woState, setWo] = useState<WoState>({ generating: false, result: null, status: "" });
  const wo: WoState = woState.conversationId === conversationId ? woState : { generating: false, result: null, status: "" };
  const woRequestSeq = useRef(0);
  const woIntent = useRef<"read" | "mutation">("read");
  const [execByOrder, setExecByOrder] = useState<Record<string, ExecState | null>>({});
  const exec = wo.result?.row?.id ? execByOrder[wo.result.row.id] ?? null : null;
  const setExec = (next: ExecState | null | ((previous: ExecState | null) => ExecState | null), orderId = wo.result?.row?.id): void => {
    if (!orderId) return;
    setExecByOrder((runs) => ({ ...runs, [orderId]: typeof next === "function" ? next(runs[orderId] ?? null) : next }));
  };
  /** Dernier échec de lancement d'executor, affiché dans le panneau (P0 #6). */
  const [runError, setRunError] = useState<string | null>(null);
  const [runPending, setRunPending] = useState(false);
  const [contextPath, setContextPathState] = useState<string | null>(null);
  const [ctxBusy, setCtxBusy] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [logoutRequested, setLogoutRequested] = useState(false);
  const [currentProject, setCurrentProject] = useState<Project | null>(null);

  // --- Command Center state ---
  const [activeNav, setActiveNav] = useState<NavId>("chats");
  // « Confier un projet » : page du projet ouverte sur l'Accueil (null : l'Accueil lui-même).
  const [projetId, setProjetId] = useState<string | null>(null);
  useEffect(() => { if (activeNav !== "home") setProjetId(null); }, [activeNav]);
  const openAssistant = assistants.find((a) => a.id === conversations.find((c) => c.id === conversationId)?.assistant_id);
  // Seulement dans la conversation : l'accueil et « Nouvelle demande » ouvrent une autre discussion.
  const assistantLabel = openAssistant && activeNav === "chats"
    ? `${openAssistant.name} · ${connectors.find((c) => c.id === openAssistant.connector_id)?.displayName ?? openAssistant.connector_id}`
    : null;
  const assistantCanBuild = assistantLabel !== null && openAssistant?.can_build === 1;
  // Spec 019 — « Ma journée » n'apparaît que gate `day.screen.enabled` allumée ;
  // relue en quittant Réglages, où elle se bascule.
  const [dayEnabled, setDayEnabled] = useState(false);
  const [packsEnabled, setPacksEnabled] = useState(false);
  // Interface v2 (réglage `ui.v2.enabled`), relue comme les gates ci-dessus.
  const [uiV2, setUiV2] = useState(false);
  // Interface v3 (réglage `ui.v3.enabled`), seulement par-dessus la v2.
  const [uiV3, setUiV3] = useState(false);
  const [uiExpert, setUiExpert] = useState(false);
  const [liveHistory, setLiveHistory] = useState<LiveHistory>(EMPTY_HISTORY);
  // Ouvrir une discussion (ou revenir à son fil) la marque lue.
  const activeNavRef = useRef(activeNav);
  activeNavRef.current = activeNav;
  const listedFor = useRef(new Set<string>());
  useEffect(() => { if (activeNav === "chats") setLiveHistory((h) => markSeen(h, conversationId)); }, [conversationId, activeNav]);
  // Interface v2 : on arrive sur l'accueil, une seule fois, à la première lecture des réglages,
  // sauf si l'utilisateur a déjà choisi où aller (écran, discussion, nouvelle demande).
  const landedRef = useRef(false);
  const inSettings = activeNav === "settings";
  // « Ajouter une IA » demandé depuis le sélecteur d'IA du composer : la boîte vit dans Réglages.
  const addAiOpen = useUIStore((s) => s.addAiOpen);
  useEffect(() => { if (addAiOpen) setActiveNav("settings"); }, [addAiOpen]);
  useEffect(() => {
    if (authState !== "authed" || inSettings) return;
    // Lecture refusée (plafond de requêtes, réseau) : on réessaie, sinon le
    // réglage changé dans Réglages ne s'appliquerait qu'au prochain passage.
    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const again = (): void => {
      if (!stopped) retry = setTimeout(read, 5_000);
    };
    const read = (): void => void api.features.list().then((r) => {
      // Réponse d'une lecture devenue périmée (retour dans Réglages entre-temps).
      if (stopped) return;
      if (!r.ok) return again();
      const day = r.features.some((f) => f.key === "day.screen.enabled" && f.enabled);
      setDayEnabled(day);
      setPacksEnabled(r.features.some((f) => f.key === "packs.enabled" && f.enabled));
      const v2 = r.features.some((f) => f.key === "ui.v2.enabled" && f.enabled);
      setUiV2(v2);
      setFeaturesRead(true);
      setUiV3(v2 && r.features.some((f) => f.key === "ui.v3.enabled" && f.enabled));
      setUiExpert(r.features.some((f) => f.key === "ui.expert.enabled" && f.enabled));
      useModelStore.getState().setExpert(r.features.some((f) => f.key === "ui.expert.enabled" && f.enabled));
      // Retour à l'interface actuelle : ses menus n'ont ni « À valider » ni, gate
      // éteinte, « Ma journée » ; sans redirection l'écran resterait vide.
      if (!v2) setActiveNav((nav) => navWithoutV2(nav, day));
      else {
        const initialHome = !landedRef.current && uiClaude;
        setActiveNav((nav) => (nav === "day" && !day) || (nav === "chats" && initialHome) ? "home" : nav);
      }
      landedRef.current = true;
    }).catch(again);
    read();
    return () => {
      stopped = true;
      clearTimeout(retry);
    };
  }, [authState, inSettings]);
  const openDayTarget = (t: DayTarget): void => {
    if (t.nav === "telegram") return;
    // Un projet prêt s'ouvre sur sa page, pas dans la discussion (sans interface v3, la discussion reste la cible).
    if (t.mission_id && uiV2 && uiV3) { setProjetId(t.mission_id); setActiveNav("home"); return; }
    setProjetId(null);
    if (t.conversation_id) void handleSelectConversation(t.conversation_id);
    setActiveNav(t.nav);
  };
  // Accueil v2 : écran d'une tâche (et sa conversation si elle en a une).
  const openTask = (nav: NavId, conversationId: string | undefined): void => {
    setProjetId(null);
    if (conversationId) void handleSelectConversation(conversationId);
    setActiveNav(nav);
  };
  // Accueil v2 : la demande part directement dans une nouvelle conversation, par le même
  // envoi que le composer (mêmes réglages, aucun champ en plus). Sans IA connue ou si
  // l'ouverture n'a pas abouti, elle attend dans le composer au lieu de partir.
  const [composerDraft, setComposerDraft] = useState<string | null>(null);
  const creatingNew = useRef(false);
  const [creatingNewShown, setCreatingNewShown] = useState(false);
  // `hold` : la demande attend dans le composer au lieu de partir (coût à confirmer, app Mac).
  // Mode Projet éteint (réglage par défaut) : le serveur refuserait le tour après coup. On le dit avant
  // d'envoyer et on propose de l'allumer ; un refus laisse la demande dans la zone de saisie.
  const projectModeReady = async (): Promise<boolean> => {
    if (mode !== "projet" || !settings || settings.engineEnabled) return true;
    return askConfirm({
      title: "Allumer le mode Projet ?",
      description: "Il est éteint dans vos réglages. En mode Projet, plusieurs IA préparent, réalisent et relisent le travail, et écrivent de vrais fichiers dans le dossier du projet. Vous pourrez l'éteindre dans Réglages, Avancé.",
      confirmLabel: "Allumer et envoyer", doneLabel: "Allumé",
      onConfirm: async () => {
        const r = await api.setEngineEnabled(true);
        if (r.engineEnabled !== true) throw new Error("Le mode Projet n'a pas pu être allumé.");
        setSettings((s0) => (s0 ? { ...s0, engineEnabled: true } : s0));
      },
    });
  };
  const askInNew = async (text: string, cancelled: () => boolean, hold = false, fromProject = false): Promise<{ conversationId: string; sent: boolean } | null> => {
    // Comme le composer : pas de second tour pendant qu'un autre tourne (état et Stop non séparés par conversation).
    if (busy) {
      pushAlert("Un tour est en cours : attendez sa fin ou arrêtez-le dans Discuter.");
      return null;
    }
    if (!(await projectModeReady())) return null;
    // Une création à la fois, quel que soit le composer qui l'a lancée (il peut avoir été remplacé entre-temps) ;
    // les composers restent verrouillés jusqu'au départ de la demande.
    if (creatingNew.current) return null;
    const expectedProjectId = currentProject?.id ?? null;
    creatingNew.current = true;
    setCreatingNewShown(true);
    try {
      // v3 : titre tiré de la demande, jamais « Conseil 16:13 ».
      const created = await handleCreateConversation(cancelled, uiV3 || fromProject ? requestTitle(text) : undefined);
      // Annulée pendant la préparation (dossier de contexte…) : rien ne part.
      if (!created || cancelled()) return null;
      // v3 : une autre discussion ouverte pendant la création — rien ne part dans un fil qui n'est plus à l'écran.
      if (uiV3 && conversationIdRef.current !== created.id) {
        void api.archiveConversation(created.id).then(() => reloadConversations(), () => undefined);
        saveDraft(draftStoreKey(null), text);
        pushAlert("Demande non envoyée : vous avez ouvert une autre discussion. Elle vous attend dans « Nouvelle demande ».");
        return null;
      }
      if (!fromProject) {
        const localFiles = usePendingFiles.getState().local[""] ?? [];
        usePendingFiles.getState().setLocal(created.id, localFiles);
        usePendingFiles.getState().setLocal("", []);
      }
      // Envoi fait dans le composer pendant la préparation : la demande attend au lieu de doubler le tour.
      if (hold || !created.ready || selected.length === 0 || busyRef.current) {
        setComposerDraft(text);
        pushAlert(created.refusal ? `Demande non envoyée : ${created.refusal} Elle attend dans la zone de saisie.` : "Demande non envoyée : elle attend dans le composer.");
        return { conversationId: created.id, sent: false };
      }
      const sent = await sendFiles(created.id, text, mode === "projet" ? { conversationId: created.id, expectedProjectId } : undefined);
      return { conversationId: created.id, sent };
    } finally {
      creatingNew.current = false;
      setCreatingNewShown(false);
    }
  };
  const askFromHome = async (text: string, cancelled: () => boolean): Promise<boolean> => (await askInNew(text, cancelled))?.sent === true;
  const [homeEvent, setHomeEvent] = useState<HomeEvent | null>(null);
  // Incrémenté pour redonner le focus au composer (création de conversation).
  const [composerFocusSignal, setComposerFocusSignal] = useState(0);
  const [activityEvents, setActivityEvents] = useState<ActivityEvent[]>([]);
  // Mission e2e — compteur bumpé à chaque event WS `engine.phase` : le panneau
  // Moteur recharge immédiatement (au lieu d'attendre le polling 8s).
  const [engineTick, setEngineTick] = useState(0);
  const focusMode = useUIStore((s) => s.focusMode);
  const setFocusMode = useUIStore((s) => s.setFocusMode);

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
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null);
  const [historicalCosts, setHistoricalCosts] = useState<number[] | null>(null);
  // Plafond quotidien réel du serveur (getDailyBudgetUsd) et dépense des agents
  // qu'il borne, tracés sur le graphique 7j.
  const [agentBudget, setAgentBudget] = useState<AgentBudget | null>(null);
  // 0 = plafond désactivé côté serveur (BOBY_DAILY_BUDGET_USD=0) ; 5 le temps du chargement.
  const dailyBudget = agentBudget ? agentBudget.capUsd : 5;
  const [usageError, setUsageError] = useState<string | null>(null);

  const wsRef = useRef<WsClient | null>(null);
  const chatSession = useRef(0);
  const conversationIdRef = useRef<string | null>(conversationId);
  // Ref vers onEvent : permet à connectWs() de toujours appeler la
  // dernière version du handler, sans avoir à reconnecter à chaque
  // render. Évite les closures stales (audit A #9).
  const onEventRef = useRef<(e: ServerEvent) => void>(() => {});
  const resyncAfterReconnectRef = useRef<() => Promise<void>>(async () => {});
  const connectorHealthDirtyRef = useRef(false);
  const connectorHealthRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Lecture synchrone par les callbacks async : un event A ne doit jamais
  // réappliquer le projet A après que l'utilisateur a ouvert B.
  conversationIdRef.current = conversationId;
  const readingWO = (id: string | null): boolean => conversationIdRef.current === id && woIntent.current === "read";
  const readWO = (conversationId: string | null): void => {
    woIntent.current = "read";
    const seq = ++woRequestSeq.current;
    setWo({ conversationId, loading: Boolean(conversationId), generating: false, result: null, status: "" });
    if (!conversationId) return;
    const current = (): boolean => seq === woRequestSeq.current && conversationIdRef.current === conversationId;
    void api.latestWorkOrder(conversationId).then((result) => {
      if (!current()) return;
      if (!result.ok || (result.row && result.row.conversation_id !== conversationId)) {
        throw new Error(result.error ?? "Le plan reçu ne correspond pas à cette discussion.");
      }
      setWo({ conversationId, generating: false, result: result.row ? result : null, status: result.row?.status ?? "" });
    }).catch((error: unknown) => {
      if (current()) setWo({ conversationId, generating: false, result: { ok: false, errors: [`Lecture du plan impossible : ${errorMessage(error)}`] }, status: "" });
    });
  };
  useEffect(() => {
    readWO(conversationId);
    setRunError(null);
    setRunPending(false);
    return () => { woRequestSeq.current++; };
  }, [conversationId]);
  // État du tour au moment où l'envoi de l'Accueil, asynchrone, reprend.

  const busyRef = useRef(busy);
  busyRef.current = busy;
  const sendSettings = JSON.stringify([mode, selected, judgeId, maxRounds, currentProject?.id ?? null]);
  const sendSettingsRef = useRef(sendSettings);
  sendSettingsRef.current = sendSettings;

  const pushAlert = (text: string): void => {
    const id = Date.now() + Math.random();
    setAlerts((a) => [...a, { id, text }]);
    setTimeout(() => setAlerts((a) => a.filter((x) => x.id !== id)), 6500);
  };

  function restorePending(target: string, item: PendingSend): void {
    const key = draftStoreKey(target);
    const draft = loadDraft(key);
    if (!draft || draft === item.text) {
      saveDraft(key, item.text);
      if (conversationIdRef.current === target) setComposerDraft(item.text);
    }
  }

  function reconcileSends(target: string, messages: Message[], running: boolean): void {
    for (const item of pendingSends(target)) {
      if (messages.some(m => m.role === "user" && m.meta?.client_request_id === item.requestId)) {
        confirmPendingSend(target, item.requestId);
        if (loadDraft(draftStoreKey(target)) === item.text) {
          saveDraft(draftStoreKey(target), "");
        }
        for (const id of item.fileIds) usePendingFiles.getState().remove(target, id);
      } else if (!running) restorePending(target, item);
    }
  }

  const reloadUsage = async (): Promise<void> => {
    try {
      const raw = await api.usageCosts();
      const usage = parseSevenDayUsage(raw);
      if (!usage) {
        const serverError = raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as { error?: unknown }).error
          : null;
        const detail = typeof serverError === "string"
          ? serverError
          : "réponse serveur invalide";
        const message = `Usage 7j indisponible : ${detail}`;
        setHistoricalCosts(null);
        setUsageError(message);
        pushAlert(message);
        return;
      }
      setHistoricalCosts(usage.days.map((day) => day.estimatedUsd));
      setAgentBudget(parseAgentBudget(raw));
      setUsageError(null);
    } catch (error) {
      const message = `Usage 7j indisponible : ${errorMessage(error)}`;
      setHistoricalCosts(null);
      setUsageError(message);
      pushAlert(message);
    }
  };

  // Dernière liste des IA reçue : elle reste quand une relecture échoue.
  const knownConnectors = useRef<ConnectorInfo[]>([]);
  const reloadConnectors = async (): Promise<ConnectorInfo[]> => {
    const r = await api.connectors();
    // Réponse sans liste (limite de requêtes du serveur…) : l'état connu reste, l'écran ne plante pas.
    if (!Array.isArray(r.connectors)) return knownConnectors.current;
    knownConnectors.current = r.connectors;
    setConnectors(r.connectors);
    setSelected((current) => keepSelectableSelection(current, r.connectors));
    return r.connectors;
  };

  const scheduleConnectorHealthRefresh = (): void => {
    connectorHealthDirtyRef.current = true;
    if (connectorHealthRefreshTimerRef.current) return;
    connectorHealthRefreshTimerRef.current = setTimeout(() => {
      connectorHealthRefreshTimerRef.current = null;
      if (!connectorHealthDirtyRef.current) return;
      connectorHealthDirtyRef.current = false;
      void reloadConnectors();
    }, 250);
  };

  // --- Vérification d'auth au montage ---
  // Session perdue en cours d'usage (401, socket fermée par le serveur) : retour à la connexion, avec un mot simple.
  const [sessionNotice, setSessionNotice] = useState("");
  useEffect(
    () =>
      onSessionLost(() => {
        setAuthState((s) => {
          if (s === "authed") setSessionNotice(SESSION_LOST_MESSAGE);
          return s === "authed" ? "anon" : s;
        });
      }),
    [],
  );
  const refreshAuth = async (): Promise<void> => {
    setAuthState("checking");
    const me = await api.whoami();
    setAuthState(classifyWhoami(me));
  };

  useEffect(() => {
    void refreshAuth();
  }, []);

  // Serveur saturé ou momentanément injoignable : la liste n'est pas « vide », elle est illisible. On réessaie.
  const [listUnavailable, setListUnavailable] = useState(false);
  const listRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reloadConversations = async (): Promise<void> => {
    clearTimeout(listRetry.current);
    try {
      const res = await api.listConversations();
      // Réponse d'erreur (429, 500…) : la liste est illisible, pas vide.
      if (!Array.isArray(res.conversations)) throw new Error("liste illisible");
      setConversations(res.conversations);
      setListUnavailable(false);
    } catch (e) {
      console.error("Erreur listConversations :", e);
      setListUnavailable(true);
      listRetry.current = setTimeout(() => void reloadConversations(), 4000);
    }
  };
  const reloadArchivedConversations = async (): Promise<void> => {
    try {
      const res = await api.listConversations("archived");
      if (Array.isArray(res.conversations)) setArchivedConversations(res.conversations);
    } catch (e) {
      console.error("Erreur listConversations archivées :", e);
    }
  };

  // Seq token : clic rapide conv A puis B charge en parallèle. Sans ce
  // garde, la réponse de A peut arriver APRÈS celle de B et écraser
  // les messages affichés (audit A #16). On ne valide que le résultat
  // du dernier appel émis.
  const convSelectSeqRef = useRef(0);
  /** Vrai quand la discussion est bien celle affichée (ni échec ni réponse périmée). */
  const handleSelectConversation = async (id: string): Promise<boolean> => {
    landedRef.current = true;
    const seq = ++convSelectSeqRef.current;
    let live = false;
    try {
      setBusy(true);
      const res = await api.conversation(id);
      if (seq !== convSelectSeqRef.current) return false; // stale
      // Réponse d'erreur (401, 429, 500) : rien n'est touché, l'appelant sait que rien n'est ouvert.
      if (!res.conversation || !Array.isArray(res.messages)) {
        pushAlert("Impossible de charger la conversation.");
        return false;
      }
      reconcileSends(id, res.messages, res.running === true);
      setConversationId(id);
      setMessages(res.messages);
      // Réponse encore en cours (rechargement de la page) : « Arrêter » est de nouveau proposé.
      live = res.running === true;
      setTurnRunning(live);
      const matchingConv = res.conversation;
      if (matchingConv) {
        setConversations((list) => {
          const found = list.some((c) => c.id === matchingConv.id);
          return found
            ? list.map((c) => (c.id === matchingConv.id ? matchingConv : c))
            : [matchingConv, ...list];
        });
        setContextPathState(matchingConv.context_path);
        // Le mode persisté de la conversation n'était jamais relu : `mode`
        // restait sur son initialisation "direct", donc le badge du fil
        // d'ariane et le pied du composeur annonçaient DIRECT même sur une
        // conversation stockée en projet ou en agentique.
        if (matchingConv.mode) setMode(matchingConv.mode);
        if (matchingConv.project_id) {
          let p = projects.find((x) => x.id === matchingConv.project_id);
          if (!p) {
            const projectResult = await api.listProjects();
            if (seq !== convSelectSeqRef.current) return false;
            const latestProjects = projectResult.projects ?? [];
            setProjects(latestProjects);
            p = latestProjects.find((x) => x.id === matchingConv.project_id);
          }
          if (p) {
            setCurrentProject(p);
            localStorage.setItem("boby.currentProjectId", p.id);
          }
        } else {
          setCurrentProject(null);
          localStorage.removeItem("boby.currentProjectId");
        }
      }
      return true;
    } catch (e) {
      if (seq !== convSelectSeqRef.current) return false; // stale
      console.error(e);
      pushAlert("Impossible de charger la conversation.");
      return false;
    } finally {
      if (seq === convSelectSeqRef.current) setBusy(live);
    }
  };

  // `cancelled` (Accueil) : vrai si l'utilisateur a annulé pendant la création ; rien n'est ouvert.
  // `named` (v3) : titre tiré de la demande, jamais « Conseil 16:13 » ; le serveur l'affine au premier tour.
  const handleCreateConversation = async (cancelled?: () => boolean, named?: string): Promise<{ id: string; ready: boolean; refusal?: string } | null> => {
    landedRef.current = true;
    // Une discussion déjà ouverte et encore vide (même projet) sert de nouvelle demande :
    // « Nouvelle demande » répété n'empile plus des « Conseil HH:MM » vides.
    const openConv = conversations.find((c) => c.id === conversationId);
    if (!named && conversationId && messages.length === 0 && openConv && (openConv.project_id ?? null) === (currentProject?.id ?? null)) {
      setActiveNav("chats");
      setComposerFocusSignal((n) => n + 1);
      return { id: conversationId, ready: true };
    }
    // Heure EN TÊTE : le titre est ellipsé dans la sidebar, un suffixe (HH:MM)
    // rendait toutes les nouvelles conversations visuellement identiques.
    const hhmm = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const title = named ?? (currentProject
      ? `Conseil ${hhmm} — ${currentProject.name}`
      : `Conseil ${hhmm}`);
    // Renseigné dès que la conversation existe et s'affiche, même si une étape suivante échoue.
    let opened: string | null = null;
    let ready = true;
    let refusal: string | undefined;
    try {
      const conv = await api.createConversation(title, mode, currentProject?.id ?? null);
      // Une erreur HTTP revient en JSON sans id : rien n'est ouvert.
      if (typeof conv.id !== "string") throw new Error("création de conversation refusée");
      if (cancelled?.()) {
        // v3 : la discussion créée pour une demande abandonnée ne reste pas, vide, dans la liste (archivée, réversible).
        if (uiV3) void api.archiveConversation(conv.id).catch(() => undefined);
        return null;
      }
      setConversationId(conv.id);
      setMessages([]);
      // La conversation était bien créée (200) mais la vue restait sur l'écran
      // courant : depuis Réglages, la frappe suivante partait dans le champ
      // « dossier autorisé » (audit UI 2026-08-10, P0 #3). On bascule sur
      // Discussions et on redonne le focus au composer.
      setActiveNav("chats");
      opened = conv.id;
      setDrawer(null);
      if (currentProject?.root_path) {
        // Dossier refusé (introuvable, hors liste autorisée) : l'Accueil n'envoie pas sans lui.
        const ctx = await api.setContext(conv.id, currentProject.root_path);
        ready = ctx.ok === true;
        if (!ready) refusal = ctx.error;
        setContextPathState(currentProject.root_path);
      } else {
        setContextPathState(null);
      }
      await reloadConversations();
      setComposerFocusSignal((n) => n + 1);
      return { id: conv.id, ready, refusal };
    } catch (e) {
      console.error(e);
      pushAlert("Impossible de créer une nouvelle conversation.");
      return opened ? { id: opened, ready: false } : null;
    }
  };

  // Lien direct (app Mac) : ?nav=inbox ou ?nav=new, lu au chargement et à chaque popstate,
  // appliqué après le rendu de la conversation de départ et des réglages (ils décident de
  // l'écran et du mode de la nouvelle demande, qui sinon serait remplacée ou mal réglée).
  const [navLink, setNavLink] = useState<NavLink | null>(null);
  const [startupReady, setStartupReady] = useState(false);
  // Garde l'équipe à chaque changement, une fois le démarrage fini (avant, `selected` n'est pas encore le choix de l'utilisateur).
  useEffect(() => {
    if (!startupReady) return;
    try { localStorage.setItem(TEAM_KEY, JSON.stringify(selected)); } catch { /* stockage indisponible : l'équipe repartira du défaut */ }
  }, [selected, startupReady]);
  useEffect(() => {
    if (!startupReady) return;
    if (conversationId) localStorage.setItem("boby.currentConversationId", conversationId);
    else localStorage.removeItem("boby.currentConversationId");
  }, [conversationId, startupReady]);
  const [featuresRead, setFeaturesRead] = useState(false);
  useEffect(() => {
    const take = (): void => {
      const taken = takeNavLink(window.location.href);
      if (!taken) return;
      window.history.replaceState(window.history.state, "", taken.rest);
      setNavLink(taken.link);
    };
    take();
    window.addEventListener("popstate", take);
    return () => window.removeEventListener("popstate", take);
  }, []);
  useEffect(() => {
    if (!navLink || !startupReady || !featuresRead) return;
    setNavLink(null);
    landedRef.current = true;
    if (navLink === "inbox") setActiveNav(uiV2 ? "inbox" : navWithoutV2("inbox", dayEnabled));
    else void handleCreateConversation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navLink, startupReady, featuresRead]);

  // Nouvelle demande de l'app Mac : événement `boby:demande` { text, reply, expired } (pris en
  // charge = preventDefault), envoyé comme depuis l'Accueil. `reply` reçoit, dès la commande
  // confiée à la WebSocket, la conversation et si la demande est partie, ou null si rien n'est
  // parti ; la confirmation du coût se fait ici. `expired()` vrai : l'app a renoncé à attendre,
  // la demande ne doit plus partir. `boby:demande-suivi` { conversationId, reply } : vrai si le
  // serveur a refusé la commande ou clos le tour de cette conversation sans l'enregistrer.
  const [macAsk, setMacAsk] = useState<{ text: string; projectId?: string; reply: (r: unknown) => void; expired: () => boolean } | null>(null);
  const macRefused = useRef(new Set<string>());
  useEffect(() => {
    const take = (e: Event): void => {
      const d = (e as CustomEvent<{ text?: unknown; projectId?: unknown; reply?: unknown; expired?: unknown } | null>).detail;
      if (typeof d?.text !== "string" || typeof d.reply !== "function" || typeof d.expired !== "function") return;
      if (d.projectId !== undefined && (typeof d.projectId !== "string" || !d.projectId)) return;
      e.preventDefault();
      setMacAsk({ text: d.text, projectId: d.projectId, reply: d.reply as (r: unknown) => void, expired: d.expired as () => boolean });
    };
    const follow = (e: Event): void => {
      const d = (e as CustomEvent<{ conversationId?: unknown; reply?: unknown } | null>).detail;
      if (typeof d?.conversationId !== "string" || typeof d.reply !== "function") return;
      e.preventDefault();
      (d.reply as (r: boolean) => void)(macRefused.current.has(d.conversationId));
    };
    window.addEventListener("boby:demande", take);
    window.addEventListener("boby:demande-suivi", follow);
    return () => {
      window.removeEventListener("boby:demande", take);
      window.removeEventListener("boby:demande-suivi", follow);
    };
  }, []);
  useEffect(() => {
    if (!macAsk || !startupReady || !featuresRead) return;
    if (macAsk.expired()) { setMacAsk(null); return; }
    if (macAsk.projectId && macAsk.projectId !== currentProject?.id) {
      if (busyRef.current || creatingNew.current) {
        pushAlert("Attendez la fin de la demande en cours avant de changer de projet.");
        setMacAsk(null);
        macAsk.reply(null);
        return;
      }
      let cancelled = false;
      void api.listProjects("active").then(result => {
        if (cancelled) return;
        if (macAsk.expired()) { setMacAsk(null); return; }
        const project = result.projects?.find(p => p.id === macAsk.projectId);
        if (!project) throw new Error("Projet indisponible");
        setCurrentProject(project);
        localStorage.setItem("boby.currentProjectId", project.id);
      }).catch(() => {
        if (cancelled) return;
        pushAlert("Impossible d’ouvrir ce projet. La demande n’a pas été envoyée.");
        setMacAsk(null);
        macAsk.reply(null);
      });
      return () => { cancelled = true; };
    }
    setMacAsk(null);
    const hold = previewAsk(macAsk.text, { models: modelsForEstimate(useModelStore.getState().models, connectors, selected), mode, participantIds: selected, maxRounds, projectName: currentProject?.name ?? null }).confirm !== null;
    void askInNew(macAsk.text, macAsk.expired, hold, macAsk.projectId !== undefined).then((r) => {
      // Suivi jusqu'au premier signe du serveur, même après une longue coupure de la WebSocket.
      if (r?.sent) {
        const off = onServerEvent((e) => {
          if (e.type === "message.created" && e.message.conversation_id === r.conversationId) off();
          else if ((e.type === "turn.complete" || e.type === "error") && e.conversationId === r.conversationId) {
            macRefused.current.add(r.conversationId);
            off();
          }
        });
      }
      macAsk.reply(r);
    }, () => macAsk.reply(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [macAsk, startupReady, featuresRead, currentProject?.id]);

  // --- Montage applicatif : connecteurs, settings, conversation, WebSocket ---
  // Ne se déclenche QUE quand l'utilisateur est authentifié.
  useEffect(() => {
    if (authState !== "authed") return;
    setStartupReady(false);
    const initialSelection = convSelectSeqRef.current;
    // Un clic sur une discussion ou « Nouvelle demande » a priorité sur la reprise automatique.
    const selectionChanged = (): boolean => {
      if (initialSelection === convSelectSeqRef.current) return false;
      setStartupReady(true);
      return true;
    };
    void (async () => {
      const list = await reloadConnectors();
      const ok = selectableConnectorIds(list);
      // L'équipe choisie la dernière fois est reprise (moins les IA devenues indisponibles) ; sinon toutes.
      const kept = savedTeam().filter((id) => ok.includes(id));
      setSelected(kept.length > 0 ? kept : ok);
      setJudgeId(ok[0] ?? "");
      const loadedSettings = await api.settings();
      setSettings(loadedSettings);
      void reloadUsage();
      // P1 #23 — les préférences d'affichage font autorité côté serveur : on
      // les applique par-dessus la valeur locale lue au démarrage du store.
      if (loadedSettings.uiPrefs) hydrateUiPrefs(loadedSettings.uiPrefs);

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
        await reloadArchivedConversations();
      } catch (err) {
        console.error("Erreur chargement convs :", err);
      }

      if (selectionChanged()) return;
      const lastId =
        localStorage.getItem("boby.currentProjectId") ??
        localStorage.getItem("hermes.currentProjectId");
      // Aucun choix implicite : sans sélection persistée valide, le mode Projet
      // doit auto-créer une cible au lieu de réutiliser le premier vieux projet.
      // (Retirer le repli « premier projet qui a une conversation » : il plaçait l'utilisateur
      // dans un projet de test, « boby (self-audit) », à chaque ouverture sans choix mémorisé.)
      const initial = resolvePersistedProject(projList, lastId);
      if (lastId && !initial) {
        localStorage.removeItem("boby.currentProjectId");
        localStorage.removeItem("hermes.currentProjectId");
      }
      setCurrentProject(initial);

      // Si une conversation existe déjà pour ce projet, on charge la plus récente
      const projectConvs = convList.filter((c) => c.project_id === (initial?.id ?? null));
      const savedConversation = localStorage.getItem("boby.currentConversationId");
      let convIdToLoad = projectConvs.find((c) => c.id === savedConversation)?.id ?? projectConvs[0]?.id ?? null;

      if (convIdToLoad) {
        const res = await api.conversation(convIdToLoad);
        if (selectionChanged()) return;
        setConversationId(convIdToLoad);
        if (Array.isArray(res.messages)) reconcileSends(convIdToLoad, res.messages, res.running === true);
        setMessages(res.messages ?? []);
        if (res.running) { setBusy(true); setTurnRunning(true); }
        // update context path
        const matchingConv = convList.find((c) => c.id === convIdToLoad);
        if (matchingConv) {
          setContextPathState(matchingConv.context_path);
          // Le mode par défaut reste « boby choisit » : y reprendre celui de la dernière
          // conversation (Projet, 6 IA) imposait le mode le plus lourd à chaque ouverture.
        }
      } else {
        // Nouvelle conversation liée au projet (ou sans projet si aucun).
        const conv = await api.createConversation(
          initial ? `Conseil — ${initial.name}` : "Conseil",
          "direct",
          initial?.id ?? null,
        );
        if (selectionChanged()) return;
        setConversationId(conv.id);
        // Pré-remplit le contexte avec le root du projet si défini.
        if (initial?.root_path) {
          await api.setContext(conv.id, initial.root_path);
          if (selectionChanged()) return;
          setContextPathState(initial.root_path);
        }
        await reloadConversations();
      }
      setStartupReady(true);
    })();

    // Assign le ref AVANT connectWs : sinon il y aurait une fenêtre
    // entre l'ouverture du WS et le useEffect post-render qui laisserait
    // onEventRef.current à sa valeur d'init no-op (audit final).
    onEventRef.current = onEvent;
    const ws = connectWs(
      (e) => onEventRef.current(e),
      setConnected,
      () => void resyncAfterReconnectRef.current(),
    );
    wsRef.current = ws;
    return () => ws.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  // Met à jour le ref à chaque render — connectWs continue d'appeler
  // la dernière version du handler.
  useEffect(() => {
    onEventRef.current = onEvent;
  });

  // Rattrapage après une coupure WebSocket. Les événements émis pendant la
  // coupure sont définitivement perdus : sans ce rechargement, un débat qui
  // s'est déroulé côté serveur restait invisible jusqu'à un rechargement
  // manuel de la page (audit ticket unique 2026-08-10, P0 #4).
  useEffect(() => {
    resyncAfterReconnectRef.current = async () => {
      // Des fins de tour ont pu être manquées pendant la coupure : « en cours » n'est plus sûr, on l'oublie.
      setLiveHistory((h) => ({ ...h, running: new Set() }));
      if (!conversationId) return;
      try {
        const res = await api.conversation(conversationId);
        // Réponse d'erreur (401, 429, 500) : on garde le fil affiché, on ne le vide pas.
        if (!Array.isArray(res.messages)) return;
        reconcileSends(conversationId, res.messages, res.running === true);
        if (conversationIdRef.current !== conversationId) return;
        setMessages(res.messages);
        // Un tour a pu se terminer pendant la coupure : sans ça l'UI reste
        // bloquée en « occupé » et le composer refuse toute saisie.
        setBusy(res.running === true);
        setTurnRunning(res.running === true);
      } catch {
        /* la prochaine reconnexion réessaiera */
      }
    };
  }, [conversationId]);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        toggleCommandPalette();
      }
      // ⌘⇧F appartient au filtre des discussions (v3), pas au mode Focus.
      if (!uiV3 && (e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        // Read latest value via store.getState() pour ne pas dépendre du
        // closure (le useEffect a [] en deps).
        const next = !useUIStore.getState().focusMode;
        setFocusMode(next);
        pushAlert(next ? "Mode Focus activé (⌘F)" : "Mode Focus désactivé");
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [uiV3]);

  const handleLogin = async (
    token: string,
  ): Promise<{ ok: boolean; error?: string; message?: string }> => {
    const r = await api.login(token);
    if (!r.ok) return r;
    // Cookie Secure + page en HTTP : le navigateur peut ignorer Set-Cookie.
    // Sans ce contrôle l'UI passait en "authed" puis 401 en rafale.
    const me = await api.whoami();
    if (classifyWhoami(me) !== "authed") {
      return {
        ok: false,
        error: "session_not_stored",
        message:
          "Session non enregistrée (cookie Secure). Ouvre https://myboby.org, ou en local HTTP mets COUNCIL_COOKIE_SECURE=false.",
      };
    }
    setSessionNotice("");
    setAuthState("authed");
    return r;
  };
  const performLogout = async (): Promise<void> => {
    await api.logout();
    chatSession.current++;
    clearChatDrafts();
    setComposerDraft(null);
    usePendingFiles.setState({ byConversation: {}, local: {} });
    clearEditorSessions();
    setLogoutRequested(false);
    wsRef.current?.close();
    setAuthState("anon");
    setMessages([]);
    setConversationId(null);
    setDrawer(null);
  };

  const handleLogout = async (): Promise<void> => {
    if (hasUnsavedEditorSessions()) { setLogoutRequested(true); return; }
    await performLogout();
  };
  const logoutDialog = <AppDialog open={logoutRequested} title="Quitter avec une saisie non enregistrée ?"
    description="Une saisie ou sauvegarde de l’éditeur est encore en attente. Annule pour retourner au Studio et vérifier son enregistrement."
    confirmLabel="Me déconnecter" onCancel={() => setLogoutRequested(false)} onConfirm={() => void performLogout()} />;

  // --- Événements temps réel ---
  function onEvent(e: ServerEvent): void {
    // v3 : historique vivant (en cours, terminées non lues), lu dans les événements de toutes les discussions.
    // « Vue » seulement si le fil est à l'écran ; une discussion encore inconnue de la liste la fait relire.
    setLiveHistory((h) => trackTurns(h, e, activeNavRef.current === "chats" ? conversationIdRef.current : null));
    if (uiV3 && e.type === "message.created" && !conversations.some((c) => c.id === e.message.conversation_id) && !listedFor.current.has(e.message.conversation_id)) {
      // Relecture en vol notée ; finie (même en échec), un prochain message de cette discussion peut la relancer.
      const unknown = e.message.conversation_id;
      listedFor.current.add(unknown);
      void reloadConversations().finally(() => listedFor.current.delete(unknown));
    }
    if (e.type === "message.created") {
      if (e.message.role === "user" && typeof e.message.meta?.client_request_id === "string") {
        reconcileSends(e.message.conversation_id, [e.message], true);
      }
      // Seuls les messages de la discussion affichée entrent dans le fil : le serveur diffuse ceux de toutes.
      if (e.message.conversation_id === conversationIdRef.current) setMessages((m) => (m.some((x) => x.id === e.message.id) ? m : [...m, e.message]));
      pushActivity({
        kind: "msg",
        actor: e.message.author_name,
        text: e.message.role === "user" ? "prompt envoyé" : "réponse démarrée",
      });
    } else if (e.type === "message.chunk" || e.type === "message.chunk.batch") {
      setMessages((m) =>
        m.map((x) => (x.id === e.messageId ? { ...x, content: x.content + e.delta } : x)),
      );
    } else if (e.type === "message.thinking") {
      setMessages((m) =>
        m.map((x) =>
          x.id === e.messageId
            ? { ...x, thinking: (x.thinking ?? "") + e.delta }
            : x,
        ),
      );
    } else if (e.type === "message.done") {
      // Un agent de plus a fini son tour dans le round courant.
      setRoundProgress((p) => (p ? { ...p, done: Math.min(p.done + 1, p.total || p.done + 1) } : p));
      setMessages((m) =>
        m.map((x) =>
          x.id === e.messageId
            ? {
                ...x,
                status: e.status,
                content: e.content ?? x.content,
                thinking: e.thinking !== undefined ? e.thinking : x.thinking,
                meta: e.meta ?? x.meta,
              }
            : x,
        ),
      );
      if (e.status === "error") scheduleConnectorHealthRefresh();
    } else if (e.type === "message.meta") {
      setMessages((m) => m.map((x) => (x.id === e.messageId ? { ...x, meta: e.meta } : x)));
    } else if (e.type === "conversation.renamed") {
      // Le serveur a dérivé le titre du 1er message : on met la sidebar à
      // jour sans recharger toute la liste.
      setConversations((list) =>
        list.map((c) => (c.id === e.conversationId ? { ...c, title: e.title } : c)),
      );
    } else if (e.type === "conversation.mode_changed") {
      // Le serveur a réaligné le mode sur celui réellement joué : la sidebar
      // affichait sinon le mode figé à la création (P0 #9).
      setConversations((list) =>
        list.map((c) => (c.id === e.conversationId ? { ...c, mode: e.mode } : c)),
      );
      // La sidebar suivait, mais pas le badge du fil d'ariane ni le pied du
      // composeur, qui lisent `mode` et restaient sur DIRECT.
      if (e.conversationId === conversationId) setMode(e.mode);
    } else if (e.type === "conversation.project_bound") {
      // L'auto-création est devenue la cible durable côté serveur. On met à
      // jour immédiatement la conversation, puis on recharge le projet créé
      // afin que la prochaine confirmation n'annonce jamais « nouveau projet ».
      setConversations((list) =>
        list.map((c) =>
          c.id === e.conversationId ? { ...c, project_id: e.projectId } : c,
        ),
      );
      const selectionSeq = convSelectSeqRef.current;
      void (async () => {
        const projectResult = await api.listProjects();
        const latestProjects = projectResult.projects ?? [];
        setProjects(latestProjects);
        if (
          e.conversationId === conversationIdRef.current &&
          selectionSeq === convSelectSeqRef.current
        ) {
          const project = latestProjects.find((p) => p.id === e.projectId);
          if (project) {
            setCurrentProject(project);
            localStorage.setItem("boby.currentProjectId", project.id);
          }
        }
        await reloadConversations();
      })().catch(() => {
        pushAlert("Projet créé, mais la cible n'a pas pu être rafraîchie dans l'interface.");
      });
    } else if (e.type === "round.start") {
      // Débat : sans ce retour, les longues phases entre rounds n'affichaient
      // strictement rien et donnaient l'impression d'un tour mort (P0 #4).
      setRoundProgress({ round: e.round, label: e.label, total: e.totalAgents ?? 0, done: 0 });
      pushActivity({ kind: "turn", text: e.label });
    } else if (e.type === "turn.complete") {
      if (pendingSends(e.conversationId).length) {
        void api.conversation(e.conversationId).then(r => {
          if (Array.isArray(r.messages)) reconcileSends(e.conversationId, r.messages, r.running === true);
        }).catch(() => undefined);
      }
      setBusy(false);
      setTurnRunning(false);
      setRoundProgress(null);
      pushActivity({ kind: "turn", text: "tour terminé" });
      void reloadUsage();
      if (connectorHealthDirtyRef.current) {
        connectorHealthDirtyRef.current = false;
        void reloadConnectors();
      }
    } else if (e.type === "connectors.changed") {
      scheduleConnectorHealthRefresh();
    } else if (e.type === "discussion.stopped") {
      setBusy(false);
      setTurnRunning(false);
      setRoundProgress(null);
      pushActivity({ kind: "system", text: "discussion stoppée" });
      void reloadUsage();
    } else if (e.type === "error") {
      scheduleConnectorHealthRefresh();
      pushAlert(e.message);
      playErrorSound();
      pushActivity({ kind: "error", text: e.detail ? `${e.message} Détail technique : ${e.detail}` : e.message });
      // Demande refusée avant tout tour (trop longue, trop rapprochées, tour déjà actif) : plus d'attente, et le texte revient.
      if (e.refused) {
        setBusy(false);
        setTurnRunning(false);
        if (e.conversationId) {
          const copies = pendingSends(e.conversationId);
          const item = e.clientRequestId ? copies.find(p => p.requestId === e.clientRequestId) : copies.length === 1 ? copies[0] : undefined;
          if (item) restorePending(e.conversationId, item);
        }
      }
    } else if (e.type === "cooldown") {
      pushAlert(pauseAlert(e.connectorName, e.reason));
      playCooldownSound();
      pushActivity({
        kind: "error",
        actor: e.connectorName,
        text: `cooldown (${e.reason})`,
      });
      scheduleConnectorHealthRefresh();
    } else if (e.type === "executor.log") {
      if (!e.workOrderId) return;
      setExec((x) =>
        x
          ? { ...x, runId: x.runId || e.runId, logs: [...x.logs, { stream: e.stream, line: e.line }] }
          : { runId: e.runId, status: "running", logs: [{ stream: e.stream, line: e.line }] },
        e.workOrderId,
      );
    } else if (e.type === "executor.status") {
      if (!e.workOrderId) return;
      setExec((x) =>
        x
          ? { ...x, runId: x.runId || e.runId, status: e.status }
          : { runId: e.runId, status: e.status, logs: [] },
        e.workOrderId,
      );
      if (e.workOrderId !== wo.result?.row?.id || wo.result.row.conversation_id !== conversationIdRef.current) return;
      if (e.status === "done") {
        playSuccessSound();
      } else if (e.status === "error") {
        playErrorSound();
      }
    } else if (e.type === "engine.phase") {
      // Streaming live du moteur (mode 'projet'/'boby'), y compris l'exécution
      // post-approbation (routes.ts approve-plan → broadcast). detail borné (anti-spam).
      const icon = e.status === "error" ? "❌" : e.status === "done" ? "✅" : "🤖";
      const detail = e.detail ? ` — ${e.detail.slice(0, 200)}` : "";
      pushActivity({ kind: "wo", text: `${icon} moteur · ${e.phase} ${e.status}${detail}` });
      setEngineTick((t) => t + 1);
      setHomeEvent(e);
      if (e.status === "error") playErrorSound();
    } else if (e.type === "quota.update") {
      setHomeEvent(e);
    } else if (e.type === "run.guard") {
      // Spec 007 — palier du garde-fou gradué (moteur ou boucle agentique du moteur).
      pushActivity({
        kind: "system",
        text: `🛡️ garde-fou · ${e.surface} ${e.runId.slice(0, 8)} → ${e.level}${e.reason ? ` — ${e.reason.slice(0, 120)}` : ""}`,
      });
      setEngineTick((t) => t + 1);
    } else if (e.type === "routing.classified") {
      // Observabilité du cerveau LIVE : décision du routeur LLM.
      pushActivity({ kind: "system", text: `🧠 routing · ${e.kind}/${e.risk} (${e.mode})` });
    } else if (e.type === "routing.requires_approval") {
      // Filet humain : action risquée routée mais non exécutée.
      pushActivity({ kind: "system", text: `⏸️ action ${e.risk} en attente d'approbation — ${e.reason.slice(0, 120)}` });
    } else if (e.type === "search.grounding") {
      // GROUNDING deep_search : des sources web ont été injectées avant le council.
      pushActivity({
        kind: "system",
        text: `🔎 recherche web · ${e.sourceCount} source(s) injectée(s)${e.flagged ? " ⚠️ (scan a flaggé du contenu)" : ""}`,
      });
    } else if (isCliEvent(e)) {
      // Spec 008 — pont hooks CLI : timeline d'outils, jauge et état du run
      // dans le panneau d'exécution (seulement pour le run affiché) ; un refus
      // est aussi dit dans le fil d'activité, quel que soit le run.
      setExec((x) => (x && x.runId === e.runId ? { ...x, cli: applyCliEvent(x.cli, e) } : x));
      if (e.type === "cli.hook" && e.decision === "deny") {
        pushActivity({ kind: "error", text: `⛔ ${e.kind} · ${e.toolName ?? e.event} refusé — ${(e.reason ?? "").slice(0, 120)}` });
      }
    }
  }

  // --- Actions ---
  const send = async (text: string, binding?: ComposerSendBinding): Promise<boolean> => {
    if (!(await projectModeReady())) return false;
    return conversationId ? sendFiles(conversationId, text, binding) : false;
  };
  const sendFiles = async (target: string, text: string, binding?: ComposerSendBinding): Promise<boolean> => {
    const session = chatSession.current;
    const draftBeforeUpload = loadDraft(draftStoreKey(target));
    const { sent } = await sendWithFiles({
      files: usePendingFiles.getState().local[target] ?? [],
      uploadedIds: (usePendingFiles.getState().byConversation[target] ?? []).map((f) => f.id),
      ensureConversation: async () => target,
      upload: async (id, file) => {
        const result = await uploadConversationFile(fetch, id, file);
        if (session !== chatSession.current) return { ok: false, code: "SESSION_CLOSED" };
        const pending = usePendingFiles.getState();
        if (result.ok) {
          pending.add(id, { id: result.id, name: file.name });
          pending.setLocal(id, (pending.local[id] ?? []).filter((f) => f !== file));
        } else pushAlert(`« ${file.name} » : ${uploadRefusal(result.code)}.`);
        return result;
      },
      send: async (_conversationId, fileIds) => {
        if (session !== chatSession.current) return false;
        if (conversationIdRef.current !== target || sendSettingsRef.current !== sendSettings || busyRef.current) {
          pushAlert("Demande non envoyée : la discussion ou les réglages ont changé. Le brouillon et les fichiers sont conservés.");
          return false;
        }
        return sendTo(target, text, binding, undefined, fileIds);
      },
    });
    if (session !== chatSession.current) return false;
    if (!sent && loadDraft(draftStoreKey(target)) === draftBeforeUpload) {
      if (conversationIdRef.current === target) setComposerDraft(text);
      else saveDraft(draftStoreKey(target), text);
    }
    return sent;
  };
  // La conversation est passée explicitement : l'Accueil envoie dans celle qu'il vient de créer.
  // `over` : « Relancer avec… » une autre IA ou le débat, sans attendre que l'état suive.
  const sendTo = (target: string, text: string, binding?: ComposerSendBinding, over?: { mode: Mode; participantIds: string[]; judgeId?: string; maxRounds?: number }, attachedFileIds?: string[]): boolean => {
    if (!wsRef.current) return false;
    // Pendant qu'une relance prépare sa variante, seul son propre envoi (avec `over`) part :
    // un autre tour se mêlerait à elle et serait facturé en plus.
    if (relaunching.current && !over) {
      pushAlert("Une relance se prépare : attendez qu'elle s'ouvre.");
      return false;
    }
    const turnMode = over?.mode ?? mode;
    const ids = over?.participantIds ?? selected;
    if (turnMode === "projet") {
      const currentProjectId = currentProject?.id ?? null;
      if (!matchesConfirmedProjectBinding(binding, target, currentProjectId)) {
        pushAlert("La conversation ou la cible Projet a changé. Aucun appel IA lancé ; confirme de nouveau.");
        return false;
      }
    } else if (binding) {
      pushAlert("Le mode a changé depuis la confirmation. Message non envoyé.");
      return false;
    }
    const judge = over?.judgeId ?? judgeId;
    const payload: Record<string, unknown> = {
      type: "send",
      conversationId: target,
      mode: turnMode,
      text,
      participantIds: ids,
      judgeId: (!over || ids.includes(judge) ? judge : "") || ids[0],
    };
    const fileIds = attachedFileIds ?? takePendingFileIds(target);
    if (fileIds.length > 0) payload.fileIds = fileIds;
    const chosenModels = modelsForSend(useModelStore.getState().models, connectors, ids);
    if (chosenModels) payload.models = chosenModels;
    if (turnMode === "discussion") {
      payload.maxRounds = over?.maxRounds ?? maxRounds;
    }
    if (turnMode === "projet") {
      payload.expectedProjectId = binding!.expectedProjectId;
    }
    // PR-UX-V2 — shareThinking n'a d'effet que pour debate/discussion côté
    // backend. On envoie quand même la pref pour rester explicite.
    if (turnMode === "debate" || turnMode === "discussion") {
      payload.shareThinking = useUIStore.getState().shareThinking;
    }
    if (!over) {
      const item = keepPendingSend(target, text, fileIds);
      if (!item) {
        pushAlert("Stockage local indisponible : la demande reste dans la saisie.");
        return false;
      }
      payload.clientRequestId = item.requestId;
    }
    if (!wsRef.current.send(payload)) {
      pushAlert("Connexion perdue : votre message n'est pas parti. Il est conservé, renvoyez-le dans un instant.");
      return false;
    }
    if (over) for (const id of fileIds) usePendingFiles.getState().remove(target, id);
    setBusy(true);
    setTurnRunning(true);
    return true;
  };

  const stopDiscussion = (): void => {
    if (!conversationId || !wsRef.current) return;
    if (!wsRef.current.send({ type: "stop", conversationId })) pushAlert("Connexion perdue : l'arrêt n'est pas parti, réessayez dans un instant.");
  };

  const toggle = (id: string): void => {
    const connector = connectors.find((c) => c.id === id);
    if (!connector || !isConnectorSelectable(connector)) {
      pushAlert(`${connector?.displayName ?? id} est indisponible et ne peut pas participer.`);
      return;
    }
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  };
  const selectAll = (): void => {
    const all = selectableConnectorIds(connectors);
    const allSelected = all.length > 0 && all.every((id) => selected.includes(id));
    setSelected(allSelected ? [] : all);
  };
  // Variante NON-toggle pour la mention @Tous du composer : mentionner « tous »
  // doit toujours sélectionner, jamais désélectionner (l'envoi devenait
  // silencieusement impossible quand tout était déjà sélectionné).
  const selectAllStrict = (): void => {
    setSelected(selectableConnectorIds(connectors));
  };
  const selectCoreCouncil = (): void => {
    const core = resolveCoreCouncilIds(connectors);
    if (core.length === 0) {
      pushAlert("Aucune IA de l'équipe n'est prête pour le moment.");
      return;
    }
    setSelected(core);
    setJudgeId(core[0] ?? "");
    setMode("discussion");
    setMaxRounds(3);
  };

  // v3 : une équipe enregistrée, réduite aux IA disponibles ; le juge reste dans l'équipe.
  const setTeam = (ids: string[]): void => {
    const ok = ids.filter((id) => { const c = connectors.find((x) => x.id === id); return c !== undefined && isConnectorSelectable(c); });
    if (ok.length === 0) {
      pushAlert("Aucune IA de cette équipe n'est disponible pour le moment.");
      return;
    }
    const gone = ids.length - ok.length;
    if (gone > 0) pushAlert(gone > 1 ? `${gone} IA de cette équipe sont indisponibles : l'équipe est appliquée sans elles.` : "Une IA de cette équipe est indisponible : l'équipe est appliquée sans elle.");
    setSelected(ok);
    if (!ok.includes(judgeId)) setJudgeId(ok[0]);
  };

  const killSwitch = async (id: string, killed: boolean): Promise<void> => {
    await api.killSwitch(id, killed);
    await reloadConnectors();
  };
  const refresh = async (): Promise<ConnectorInfo[]> => {
    const r = await api.testConnectors();
    setConnectors(r.connectors);
    setSelected((current) => keepSelectableSelection(current, r.connectors));
    return r.connectors;
  };
  const testConnector = async (id: string): Promise<ConnectorInfo> => {
    const result = await api.connectorHealth(id);
    setConnectors((current) => {
      const next = current.map((connector) => connector.id === id ? { ...connector, ...result } : connector);
      setSelected((selectedIds) => keepSelectableSelection(selectedIds, next));
      return next;
    });
    return result;
  };
  const addRoot = async (path: string): Promise<void> => {
    const r = await api.addAllowedRoot(path) as {
      ok?: boolean; allowedRoots?: unknown; error?: string; httpStatus?: number;
    };
    if (r.ok !== true || !Array.isArray(r.allowedRoots) ||
        !r.allowedRoots.every((root) => typeof root === "string")) {
      throw new Error(r.error ?? `Ajout refusé${r.httpStatus ? ` (HTTP ${r.httpStatus})` : ""}`);
    }
    setSettings((s) => (s ? { ...s, allowedRoots: r.allowedRoots as string[] } : s));
  };
  const removeRoot = async (path: string): Promise<void> => {
    const r = await api.removeAllowedRoot(path) as {
      ok?: boolean; allowedRoots?: unknown; error?: string; httpStatus?: number;
    };
    if (r.ok !== true || !Array.isArray(r.allowedRoots) ||
        !r.allowedRoots.every((root) => typeof root === "string")) {
      throw new Error(r.error ?? `Retrait refusé${r.httpStatus ? ` (HTTP ${r.httpStatus})` : ""}`);
    }
    setSettings((s) => (s ? { ...s, allowedRoots: r.allowedRoots as string[] } : s));
    pushAlert(`Dossier retiré de l'allowlist : ${path}`);
  };
  const toggleEngine = async (): Promise<void> => {
    const r = await api.setEngineEnabled(!(settings?.engineEnabled ?? false));
    setSettings((s) => (s ? { ...s, engineEnabled: r.engineEnabled } : s));
  };
  const toggleHostWorktree = async (): Promise<void> => {
    const r = await api.setHostWorktree(!(settings?.hostWorktree ?? false));
    setSettings((s) => (s ? { ...s, hostWorktree: r.hostWorktree } : s));
  };
  const toggleVerify = async (): Promise<void> => {
    const r = await api.setAutoVerify(!(settings?.autoVerify ?? true));
    setSettings((s) => (s ? { ...s, autoVerify: r.autoVerify } : s));
  };

  const generateWO = async (
    projectPath: string,
    executor: string,
    isolation: Isolation = "sandbox",
  ): Promise<void> => {
    if (!conversationId || wo.deciding || runPending) return;
    woIntent.current = "mutation";
    const seq = ++woRequestSeq.current;
    const current = (): boolean => seq === woRequestSeq.current && conversationIdRef.current === conversationId;
    if (!projectPath.trim()) {
      const result: GenerateResult = {
        ok: false,
        errors: ["Dossier projet cible requis avant de générer."],
      };
      setWo({ conversationId, generating: false, result, status: "" });
      pushAlert(result.errors![0]!);
      return;
    }
    setWo({ conversationId, generating: true, result: null, status: "" });
    setRunError(null);
    try {
      const response = await api.generateWorkOrder({ conversationId, projectPath, executor, isolation });
      if (!current()) {
        if (response.ok && response.row?.conversation_id === conversationId && readingWO(conversationId)) readWO(conversationId);
        return;
      }
      if (response.ok && response.row?.conversation_id !== conversationId) throw new Error("Le plan reçu ne correspond pas à cette discussion.");
      const result = response.ok ? response : {
        ...response,
        errors: response.errors ?? [response.error ?? "Échec réseau pendant la génération."],
      };
      setWo({ conversationId, generating: false, result, status: result.ok ? response.row?.status ?? "draft" : "" });
      if (!result.ok) {
        const firstError = Array.isArray(result.errors) && result.errors.length > 0
          ? result.errors[0]
          : "Work order non généré — voir le panneau.";
        pushAlert(firstError);
      }
    } catch (error) {
      if (!current()) return;
      const message = `Génération indisponible : ${errorMessage(error)}`;
      setWo({ conversationId, generating: false, result: { ok: false, errors: [message] }, status: "" });
      pushAlert(message);
    }
  };
  const decideWO = async (d: "approved" | "rejected"): Promise<void> => {
    const id = wo.result?.row?.id;
    if (!id || wo.deciding || wo.result?.row?.conversation_id !== conversationId || wo.status !== "draft") return;
    woIntent.current = "mutation";
    const seq = ++woRequestSeq.current;
    const current = (): boolean => seq === woRequestSeq.current && conversationIdRef.current === conversationId;
    setWo((w) => ({ ...w, deciding: true, decisionError: undefined }));
    try {
      const response = await api.decideWorkOrder(id, d);
      if (!current()) {
        if (response?.ok === true && response.httpStatus && response.httpStatus >= 200 && response.httpStatus < 300) {
          if (readingWO(conversationId)) readWO(conversationId);
          else setWo((w) => w.conversationId === conversationId && w.result?.row?.id === id && w.status === "draft" ? { ...w, status: d } : w);
        }
        return;
      }
      if (response?.ok !== true || !response.httpStatus || response.httpStatus < 200 || response.httpStatus >= 300) {
        throw new Error(response?.error ?? "Décision non confirmée par le serveur. Réessayez.");
      }
      setWo((w) => ({ ...w, status: d, deciding: false }));
      if (d === "approved") playSuccessSound();
      else playCooldownSound();
    } catch (error) {
      if (!current()) return;
      setWo((w) => ({ ...w, deciding: false, decisionError: `Décision non enregistrée : ${errorMessage(error)}` }));
    }
  };
  // P1 #21 — renommage / archivage depuis la sidebar. Mise à jour optimiste
  // puis rechargement : la liste doit refléter le serveur, pas l'espoir.
  const renameConversation = async (id: string, title: string): Promise<void> => {
    setConversations((list) => list.map((c) => (c.id === id ? { ...c, title } : c)));
    const r = await api.renameConversation(id, title);
    if (!r.ok) {
      pushAlert(r.error ?? "Renommage refusé.");
      const res = await api.listConversations();
      setConversations(res.conversations ?? []);
    }
  };

  const archiveConversation = async (id: string): Promise<void> => {
    const r = await api.archiveConversation(id);
    if (!r.ok) {
      pushAlert(r.error ?? "Archivage refusé.");
      return;
    }
    setConversations((list) => list.filter((c) => c.id !== id));
    await reloadArchivedConversations();
    pushAlert("Conversation archivée (rien n'a été supprimé).");
    // La conversation archivée était affichée : on repart sur une autre.
    if (conversationId === id) {
      const rest = conversations.filter((c) => c.id !== id);
      if (rest[0]) await handleSelectConversation(rest[0].id);
      else { setConversationId(null); setMessages([]); }
    }
  };

  const restoreConversation = async (id: string): Promise<void> => {
    const r = await api.archiveConversation(id, false);
    if (!r.ok) { pushAlert(r.error ?? "Restauration refusée."); return; }
    await reloadConversations();
    await reloadArchivedConversations();
    pushAlert("Conversation restaurée.");
  };
  const deleteConversation = (id: string, title: string): Promise<boolean> => askConfirm({
    title: `Supprimer définitivement « ${title} » ?`,
    description: "Ses messages, ses fichiers et son projet seront effacés de ce Mac. Rien ne permet de revenir en arrière. Un site déjà mis en ligne reste en ligne.",
    confirmLabel: "Supprimer définitivement", doneLabel: "Supprimée", destructive: true,
    onConfirm: async () => {
      const r = await api.deleteConversation(id);
      if (!r.ok) throw new Error(r.error ?? "La discussion n'a pas été supprimée.");
      await reloadArchivedConversations();
    },
  });

  const onProjectArchiveStateChanged = async (projectId: string, archived: boolean): Promise<void> => {
    const result = await api.listProjects("active");
    setProjects(result.projects ?? []);
    if (archived && currentProject?.id === projectId) {
      setCurrentProject(null);
      localStorage.removeItem("boby.currentProjectId");
      localStorage.removeItem("hermes.currentProjectId");
    }
  };

  /**
   * Repart d'une conversation neuve amorcée par le résumé de la courante
   * (audit ticket unique 2026-08-10, #48 et #49). L'ancienne n'est ni
   * archivée ni supprimée : on la quitte, elle reste consultable.
   */
  const summarizeAndRestart = async (): Promise<void> => {
    if (!conversationId) return;
    const r = await api.summarizeRestart(conversationId);
    if (!r.ok || !r.conversation) {
      pushAlert(r.error ?? "Impossible de repartir d'un résumé.");
      return;
    }
    await reloadConversations();
    await handleSelectConversation(r.conversation.id);
    setActiveNav("chats");
    setComposerFocusSignal((n) => n + 1);
    pushAlert("Nouvelle conversation démarrée à partir du résumé de la précédente.");
  };

  // Spec 005 — « Repartir d'ici » : variante qui reprend le fil jusqu'au message choisi.
  const forkFromMessage = async (messageId: string): Promise<void> => {
    if (!conversationId) return;
    const r = await api.forkConversation(conversationId, messageId);
    if (!r.ok || !r.conversation) {
      pushAlert(r.error ?? "Impossible de repartir d'ici.");
      return;
    }
    await reloadConversations();
    await handleSelectConversation(r.conversation.id);
    setActiveNav("chats");
    setComposerFocusSignal((n) => n + 1);
    pushAlert(`Variante ouverte : ${r.copied ?? 0} message(s) repris, l'original est intact.`);
  };

  // Relancer / Corriger la demande : variante coupée AVANT la demande, puis la
  // même demande renvoyée (Relancer, éventuellement avec d'autres IA) ou posée
  // dans la zone pour être corrigée. Une relance qui demanderait une
  // confirmation de coût attend elle aussi dans la zone : Envoyer la passe par
  // la confirmation habituelle.
  // Une relance à la fois : un double clic créerait deux variantes et deux tours facturés.
  const relaunching = useRef(false);
  const relaunchFrom = async (userMessageId: string, text: string, edit: boolean, over?: { mode: Mode; participantIds: string[] }): Promise<void> => {
    if (!conversationId || relaunching.current) return;
    // Même pour corriger : ouvrir la variante pendant un tour mêlerait ses événements à la variante.
    // `busy` retombe en ouvrant une autre discussion alors qu'un tour continue ailleurs.
    if (busy || turnRunning) {
      pushAlert("Un tour est en cours : attendez sa fin ou arrêtez-le.");
      return;
    }
    // Relancer reprend l'équipe et le juge enregistrés sur la demande ; « Relancer avec… » les remplace.
    const cast = recordedCast(messages.find((m) => m.id === userMessageId), (id) => {
      const c = connectors.find((x) => x.id === id);
      return c !== undefined && isConnectorSelectable(c);
    });
    if (!edit && !over && cast && cast.unavailable.length > 0) {
      const names = cast.unavailable.map((id) => connectors.find((c) => c.id === id)?.displayName ?? id).join(", ");
      pushAlert(`${names} ne peut plus répondre : choisissez « Relancer avec… ».`);
      return;
    }
    const turn: { mode: Mode; participantIds: string[]; judgeId?: string; maxRounds?: number } = over ?? {
      mode: cast?.mode ?? mode, participantIds: cast?.participantIds ?? selected, judgeId: cast?.judgeId, maxRounds: cast?.maxRounds,
    };
    if (!edit && turn.participantIds.length === 0) {
      pushAlert("Choisissez au moins une IA avant de relancer.");
      return;
    }
    relaunching.current = true;
    // Une autre discussion ouverte pendant la préparation annule la relance.
    const opened = convSelectSeqRef.current;
    try {
      const at = messages.findIndex((m) => m.id === userMessageId);
      const historyChars = messages.slice(0, Math.max(0, at)).reduce((n, m) => n + m.content.length, 0);
      const r = await api.forkConversation(conversationId, userMessageId, true);
      if (!r.ok || !r.conversation) {
        pushAlert(r.error ?? (edit ? "Impossible de corriger la demande." : "Impossible de relancer."));
        return;
      }
      await reloadConversations();
      if (convSelectSeqRef.current !== opened) return;
      // Variante créée mais pas affichée : rien n'est envoyé ni posé ailleurs.
      if (!(await handleSelectConversation(r.conversation.id))) return;
      setActiveNav("chats");
      // L'ouverture reprend le mode enregistré de la variante : on rétablit celui de la relance.
      setMode(turn.mode);
      setSelected(turn.participantIds);
      // Juge du tour, sinon la première IA : comme l'envoi immédiat, la relance confirmée garde le même juge.
      setJudgeId(turn.judgeId ?? turn.participantIds[0] ?? "");
      if (turn.maxRounds !== undefined) setMaxRounds(turn.maxRounds);
      const confirm = turn.mode === "projet" || needsCostConfirmation(estimateTurnCost({
        models: modelsForEstimate(useModelStore.getState().models, connectors, turn.participantIds), mode: turn.mode, participantIds: turn.participantIds, maxRounds: turn.maxRounds ?? maxRounds, promptChars: text.length, historyChars,
      }));
      if (edit || confirm) {
        setComposerDraft(text);
        setComposerFocusSignal((n) => n + 1);
        if (!edit) pushAlert("Relance prête dans la zone de saisie : vérifiez le coût, puis envoyez.");
        return;
      }
      // Même juge de repli que ci-dessus : l'envoi immédiat ne dépend pas du juge affiché.
      // Envoi impossible (connexion perdue) : la variante est ouverte, le texte revient dans la zone de saisie.
      if (!sendTo(r.conversation.id, text, undefined, { ...turn, judgeId: turn.judgeId ?? turn.participantIds[0] })) {
        setComposerDraft(text);
        setComposerFocusSignal((n) => n + 1);
      }
    } finally {
      relaunching.current = false;
    }
  };

  // v3 : nouvelle demande sans rien créer (la discussion naît au premier envoi, askFromHome).
  // Bascule Simple / Expert (pied de la barre et palette ⌘K) : l'écran suit tout de suite, le réglage est retenu ; un refus revient en arrière, et on le dit.
  const changeExpert = (on: boolean): void => {
    setUiExpert(on);
    useModelStore.getState().setExpert(on);
    const undo = (): void => { setUiExpert(!on); useModelStore.getState().setExpert(!on); pushAlert("Le mode n'a pas pu être enregistré : l'affichage reste comme avant."); };
    void api.features.set("ui.expert.enabled", on, false).then((r) => { if (!r.ok) undo(); }, undo);
  };
  const openDraft = (): void => {
    // Pendant un tour (pas un simple chargement), quitter sa discussion perdrait Arrêter ; pendant une création, elle doublerait.
    if (turnRunning || creatingNew.current) {
      pushAlert(creatingNew.current ? "Votre demande est en cours de création : un instant." : "Un tour est en cours : attendez sa fin ou arrêtez-le avant une nouvelle demande.");
      return;
    }
    landedRef.current = true;
    // Un chargement de discussion encore en vol ne rouvre pas celle-ci par-dessus la nouvelle demande ;
    // abandonné, il ne laisse pas l'écran « occupé » (aucun tour ne tourne ici, voir plus haut).
    convSelectSeqRef.current += 1;
    setBusy(false);
    setConversationId(null);
    setMessages([]);
    setActiveNav("chats");
    setDrawer(null);
    setComposerFocusSignal((n) => n + 1);
  };

  // P0 #10a — persiste le brouillon d'ordre de travail côté serveur.
  // Best-effort : un brouillon non sauvé ne doit jamais casser la saisie.
  const saveWorkOrderDraft = (draft: { projectPath: string; executor: string }): void => {
    void api.saveWorkOrderDraft(draft).catch(() => { /* le localStorage a déjà pris le relais */ });
  };

  const runExecutor = async (): Promise<void> => {
    const id = wo.result?.row?.id;
    if (!id || wo.result?.row?.conversation_id !== conversationId || wo.status !== "approved") return;
    woIntent.current = "mutation";
    const seq = ++woRequestSeq.current;
    const current = (): boolean => seq === woRequestSeq.current && conversationIdRef.current === conversationId;
    setRunError(null);
    setRunPending(true);
    setExec({ runId: "", status: "queued", logs: [] });
    try {
      const r = await api.runExecutor(id);
      if (r.ok && r.run) {
        const runId = r.run.id;
        setExec((x) => (x ? { ...x, runId } : { runId, status: "queued", logs: [] }), id);
      } else if (!current()) {
        setExec((x) => x?.runId ? x : null, id);
      }
      if (!current()) return;
      if (!r.ok) {
        const detail = r.error ?? "Échec du lancement de l'executor.";
        setRunError(detail);
        pushAlert(detail);
        setExec((x) => x?.runId ? x : null, id);
      } else if (!r.run) {
        throw new Error("Réponse de lancement incomplète");
      }
    } catch (error) {
      setExec((x) => x?.runId ? x : null, id);
      if (!current()) return;
      const detail = `Lancement indisponible : ${errorMessage(error)}`;
      setRunError(detail);
      pushAlert(detail);
    } finally {
      if (current()) setRunPending(false);
    }
  };
  // v3 : pas de changement de projet pendant un tour ou une création (le fil affiché resterait sous un autre projet).
  const projectLocked = (): boolean => {
    if (!uiV3 || !(turnRunning || creatingNew.current)) return false;
    pushAlert("Un tour ou une création est en cours : attendez sa fin avant de changer de projet.");
    return true;
  };
  const switchProject = async (p: Project): Promise<void> => {
    if (projectLocked()) return;
    ++convSelectSeqRef.current;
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

    // v3 : une nouvelle demande ouverte le reste (son brouillon ne part pas dans une ancienne discussion),
    // et rien n'est créé avant le premier envoi.
    if (uiV3 && conversationIdRef.current === null) return;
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
    } else if (uiV3) {
      openDraft();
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
    if (projectLocked()) return;
    ++convSelectSeqRef.current;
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

    // v3 : une nouvelle demande ouverte le reste (son brouillon ne part pas dans une ancienne discussion),
    // et rien n'est créé avant le premier envoi.
    if (uiV3 && conversationIdRef.current === null) return;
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
    } else if (uiV3) {
      openDraft();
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

  const setContext = async (path: string): Promise<string | null> => {
    if (!conversationId) return "Ouvrez une discussion.";
    const target = conversationId;
    setCtxBusy(true);
    try {
      const r = await api.setContext(target, path);
      if (!r.ok) throw new Error(r.error ?? "Impossible de définir le contexte.");
      if (conversationIdRef.current === target) setContextPathState(r.contextPath);
      return null;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Connexion interrompue.";
      pushAlert(message);
      return message;
    } finally { setCtxBusy(false); }
  };
  const clearContext = async (): Promise<void> => {
    if (!conversationId) return;
    setCtxBusy(true);
    const r = await api.setContext(conversationId, null);
    setCtxBusy(false);
    if (r.ok) setContextPathState(null);
    else pushAlert(r.error ?? "Impossible d'effacer le contexte.");
  };

  const handleCommand = async (cmd: string, args?: string, fresh?: boolean): Promise<void> => {
    // v3 : une nouvelle demande (Accueil, ⌘N) n'a pas encore de discussion ; /search, /wo et /cost en visent une
    // (rien n'est lancé pour rien, ni sur la discussion restée ouverte derrière).
    if (uiV3 && (fresh || !conversationId) && (cmd === "search" || cmd === "wo" || cmd === "cost")) {
      pushAlert("Cette commande s'applique à une discussion : envoyez d'abord votre demande, ou ouvrez une discussion.");
      return;
    }
    if (cmd === "search") {
      const rawQuery = (args ?? "").trim();
      if (!rawQuery) {
        pushAlert("Écrivez votre recherche après /search, par exemple : /search prix du bitcoin");
        return;
      }
      // Avant : appel direct à Perplexity, qui exige une clé absente de la plupart des installations
      // (« PERPLEXITY_API_KEY absente »). La recherche part maintenant comme une demande aux IA choisies,
      // dont Claude et Codex savent chercher sur le web.
      await send(`Cherche sur le web et cite tes sources : ${rawQuery.slice(0, 2000)}`);
      return;
    }

    if (cmd === "wo") {
      // Le layout rend WorkOrderPanel selon activeNav. Sans ce setActiveNav,
      // le WO généré reste caché derrière Chats/Projects (audit Codex PR #26 P2).
      setActiveNav("workorders");
      setRightPanelOpen(true);
      setDrawer(null);
      const projectPath = currentProject?.root_path || contextPath || "";
      const executor = args && ["claude-code", "codex"].includes(args.trim())
        ? args.trim()
        : "claude-code";
      await generateWO(projectPath, executor);
    } else if (cmd === "clear") {
      await handleCreateConversation();
      pushAlert("Nouvelle conversation démarrée.");
    } else if (cmd === "verify") {
      // « Auto-vérification : Désactivée » ne disait pas s'il s'agissait de
      // l'état AVANT ou APRÈS la bascule, et rien ne permettait de revenir en
      // arrière (audit ticket unique 2026-08-10, P1 #22). On annonce l'état
      // RÉSULTANT, lu depuis la réponse serveur, avec l'annulation.
      const before = settings?.autoVerify ?? true;
      const r = await api.setAutoVerify(!before);
      setSettings((s) => (s ? { ...s, autoVerify: r.autoVerify } : s));
      pushAlert(
        `Vérification automatique ${r.autoVerify ? "activée" : "désactivée"}. ` +
          `Tapez /verify de nouveau pour annuler.`,
      );
    } else if (cmd === "cost") {
      // Avant : `messages.length * 0.002`, un nombre inventé qui ne pouvait pas
      // coïncider avec le compteur d'en-tête (lequel somme les vrais coûts via
      // totalSessionCost) — d'où les 0,008 $ affichés contre ~0,012 $ annoncés.
      // Même source pour les deux, désormais.
      const total = totalSessionCost(messages);
      const tokens = totalTokenCount(messages);
      // Même écriture que l'en-tête de la discussion (« moins de 0,01 $ », « 0,83 $ »), pas « $0.0039 ».
      const coutFr = (usd: number): string => simpleCost(usd) ?? formatUsd(0);
      const parAuteur = Object.entries(costsByAuthor(messages))
        .filter(([, c]) => c > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([id, c]) => `${connectors.find((x) => x.id === id)?.displayName ?? id} ${coutFr(c)}`)
        .join(" · ");
      pushAlert(
        `Coût estimé de la discussion : ${coutFr(total)} · ` +
          `environ ${Math.round(tokens).toLocaleString("fr-FR")} jetons · ${messages.length} messages.` +
          (parAuteur ? `\nPar IA : ${parAuteur}` : ""),
      );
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
  const dailyCost = historicalCosts?.[historicalCosts.length - 1] ?? null;

  // Tokens & costs par agent — mémoïsés (sinon re-tournent à chaque chunk WS)
  const tokenCount = useMemo(() => totalTokenCount(messages), [messages]);
  const costsByAgent = useMemo(() => costsByAuthor(messages), [messages]);

  const promptBudget = (): void => {
    setBudgetDraft(dailyBudget > 0 ? String(dailyBudget) : "");
  };

  // Le plafond vit sur le serveur : le dialogue ne se ferme qu'une fois enregistré.
  const saveBudget = async (): Promise<void> => {
    const parsed = Number(budgetDraft);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    try {
      const r = await api.setDailyBudget(parsed);
      if (r.ok !== true) throw new Error(r.error ?? "réponse inattendue");
      setBudgetDraft(null);
      void reloadUsage();
      window.dispatchEvent(new Event(DAY_CHANGED));
    } catch (error) {
      pushAlert(`Budget non enregistré : ${errorMessage(error)}`);
    }
  };

  // Classroom garde la priorité historique sur les previews V3, tout en
  // passant par le même whoami fail-closed.
  if (classroomFlag) {
    const classGate = resolveClassroomAuthGate(authState);
    if (classGate === "checking") {
      return <div className="login__busy">Vérification de la session…</div>;
    }
    if (classGate === "auth_error") {
      return (
        <div className="login__busy" role="alert">
          Impossible de vérifier votre connexion pour l'instant (réseau coupé ou serveur occupé).
          <button type="button" onClick={() => void refreshAuth()}>Réessayer</button>
        </div>
      );
    }
    if (classGate === "login") {
      return <LoginScreen onLogin={handleLogin} notice={sessionNotice} />;
    }
    return <Suspense fallback={<LazyFallback />}><ClassroomPanel /></Suspense>;
  }

  // V3 : whoami d'abord. ?v3=1 / ?v3=monolith ne rendent le cockpit
  // qu'une fois authentifié — sinon Login, comme la route normale.
  const authGate = resolveV3AuthGate(authState, v3Flag);
  if (authGate === "checking") {
    return <div className="login__busy">Vérification de la session…</div>;
  }
  if (authGate === "auth_error") {
    return (
      <div className="login__busy" role="alert">
        Impossible de vérifier votre connexion pour l'instant (réseau coupé ou serveur occupé).
        <button type="button" onClick={() => void refreshAuth()}>Réessayer</button>
      </div>
    );
  }
  if (authGate === "login") {
    return <LoginScreen onLogin={handleLogin} notice={sessionNotice} />;
  }
  if (authGate === "preview") {
    return (
      <div
        data-testid="v3-monolith-preview"
        role="status"
        {...{ inert: true }}
      >
        Preview non interactive — aucun état live, aucun contrôle de juge.
      </div>
    );
  }

  // Refonte claude.ai (?ui=claude) : shell clair branché aux vraies données.
  // Les onglets non-chat sont rendus dans la colonne centrale via leurs vrais panels.
  if (uiClaude) {
    const legacyPanel: ReactNode | null =
      activeNav === "chats" ? null
      : activeNav === "projects" ? <Suspense fallback={<LazyFallback />}><ProjectDashboard onArchiveStateChanged={onProjectArchiveStateChanged} /></Suspense>
      : activeNav === "memory" ? <Suspense fallback={<LazyFallback />}><MemoryPage /></Suspense>
      : activeNav === "marketplace" ? <Suspense fallback={<LazyFallback />}><ConnectorsMarketplace onOpenConnectors={() => setActiveNav("connectors")} /></Suspense>
      : activeNav === "connectors" ? <Suspense fallback={<LazyFallback />}><ConnectorsAdmin /></Suspense>
      : activeNav === "classroom" ? <Suspense fallback={<LazyFallback />}><ClassroomPanel /></Suspense>
      : activeNav === "editor" ? (
          <Suspense fallback={<LazyFallback />}>
            <DevStudioPanel
              conversationId={conversationId}
              currentProject={currentProject}
              connectors={connectors}
              wsConnected={connected}
              refreshTick={engineTick}
              onStarted={(cid) => void handleSelectConversation(cid)}
              onOpenConnectors={() => setActiveNav("connectors")}
            />
          </Suspense>
        )
      : activeNav === "proposals" ? <Suspense fallback={<LazyFallback />}><AValiderV2 onOpen={openDayTarget} /></Suspense>
      : activeNav === "routines" ? <Suspense fallback={<LazyFallback />}><RoutinesPanel onClose={() => setActiveNav("chats")} /></Suspense>
      : activeNav === "assistants" ? (
          <Suspense fallback={<LazyFallback />}>
            <AssistantsPanel
              connectors={connectors}
              onChanged={reloadAssistants}
              onTalk={(cid) => { void reloadConversations().then(() => handleSelectConversation(cid)).then(() => setActiveNav("chats")); }}
            />
          </Suspense>
        )
      : activeNav === "day" && dayEnabled ? <Suspense fallback={<LazyFallback />}><MyDay onOpen={openDayTarget} inbox={uiV2} /></Suspense>
      : activeNav === "home" && uiV2 && uiV3 && projetId ? <ProjetPage key={projetId} id={projetId} onBack={() => { refocusConfier(); setProjetId(null); }} onOpen={setProjetId} />
      : activeNav === "home" && uiV2 ? (
          <Suspense fallback={<LazyFallback />}>
            <HomeDashboard expert={uiExpert} onOpenProject={setProjetId} event={homeEvent} onAsk={askFromHome} askSettings={{ models: modelsForEstimate(selectedModels, connectors, selected), mode, participantIds: selected, maxRounds, projectName: currentProject?.name ?? null }} onNav={setActiveNav} onOpenTask={openTask} onOpenDay={openDayTarget}
              office={uiV3 && (
                <section className="v3-home-bureau" aria-label="Votre bureau, en direct">
                  <h2 className="v3-home-bureau__title">Votre bureau, en direct</h2>
                  <Bureau embedded connectors={connectors} onOpen={openDayTarget} onInbox={() => setActiveNav("inbox")} />
                </section>
              )}
            />
          </Suspense>
        )
      : activeNav === "inbox" && uiV2 ? <Suspense key="inbox" fallback={<LazyFallback />}><AValiderV2 onOpen={openDayTarget} /></Suspense>
      : activeNav === "bureau" && uiV2 ? <Suspense fallback={<LazyFallback />}><Bureau connectors={connectors} onOpen={openDayTarget} onInbox={() => setActiveNav("inbox")} /></Suspense>
      : activeNav === "packs" && packsEnabled ? <Suspense fallback={<LazyFallback />}><PacksPanel onOpenMemory={() => setActiveNav("memory")} /></Suspense>
      : activeNav === "agentic-runs" ? <Suspense fallback={<LazyFallback />}><AgenticRunsPanel onClose={() => setActiveNav("chats")} /></Suspense>
      : activeNav === "engine-runs" ? <Suspense fallback={<LazyFallback />}><EngineRunsPanel onClose={() => setActiveNav("chats")} conversationId={conversationId} refreshTick={engineTick} onStarted={(cid) => void handleSelectConversation(cid)} /></Suspense>
      : activeNav === "workorders" ? (
          <WorkOrderPanel
            key={conversationId}
            asPage
            generating={wo.generating} result={wo.result} woStatus={wo.status} exec={exec}
            loading={wo.loading}
            decisionPending={wo.deciding} decisionError={wo.decisionError}
            allowedRoots={settings?.allowedRoots ?? []} hostWorktree={settings?.hostWorktree ?? false} runError={runError} runPending={runPending}
            savedDraft={settings?.workOrderDraft} onSaveDraft={saveWorkOrderDraft}
            onGenerate={generateWO} onDecide={decideWO} onRun={runExecutor} onCancel={cancelRun}
            onClose={() => setActiveNav("chats")}
          />
        )
      : activeNav === "settings" ? (
          <Suspense fallback={<LazyFallback />}>
            <SettingsPanel
              onSetBudget={promptBudget}
              asPage
              connectors={connectors} settings={settings} onKill={killSwitch} onRefresh={refresh} onTestOne={testConnector}
              onAddRoot={addRoot} onToggleVerify={toggleVerify} onToggleHostWorktree={toggleHostWorktree} onToggleEngine={toggleEngine} onLogout={handleLogout}
              onRemoveRoot={removeRoot}
              onClose={() => setActiveNav("chats")}
              conversationId={conversationId}
            />
          </Suspense>
        )
      : null;

    return (
      <MoneyProvider>
        <ClaudeShell
          assistantLabel={assistantLabel}
          assistantCanBuild={assistantCanBuild}
          activeNav={activeNav}
          uiV2={uiV2}
          uiV3={uiV3}
          uiExpert={uiExpert}
          liveHistory={liveHistory}
          // Bascule du pied : l'écran suit tout de suite, le réglage est retenu ; un refus revient en arrière.
          // v3 : « Nouvelle demande » ouvre une zone vide ; la discussion n'est créée qu'au premier envoi.
          // Annulée si une autre discussion est ouverte pendant la création.
          onAskNew={uiV3 ? (t) => { const seq = convSelectSeqRef.current; return askFromHome(t, () => convSelectSeqRef.current !== seq); } : undefined}
          holdSend={creatingNewShown}
          onSetTeam={setTeam}
          onExpertChange={changeExpert}
          showDay={dayEnabled}
          showPacks={packsEnabled}
          onSelectNav={(id) => { landedRef.current = true; setProjetId(null); setActiveNav(id); }}
          alertCount={alerts.length}
          conversations={conversations}
          listUnavailable={listUnavailable}
          archivedConversations={archivedConversations}
          conversationId={conversationId}
          onSelectConversation={handleSelectConversation}
          onCreateConversation={uiV3 ? openDraft : handleCreateConversation}
          onRenameConversation={(id, t) => void renameConversation(id, t)}
          onArchiveConversation={(id) => void archiveConversation(id)}
          onRestoreConversation={(id) => void restoreConversation(id)}
          onDeleteConversation={(id, title) => void deleteConversation(id, title)}
          projects={projects}
          currentProject={currentProject}
          onSwitchProject={switchProject}
          onClearProject={clearProject}
          mode={mode}
          onSwitchMode={setMode}
          messages={messages}
          connectors={connectors}
          selected={selected}
          judgeId={judgeId}
          busy={busy}
          maxRounds={maxRounds}
          onToggle={toggle}
          onSelectAll={selectAll}
          onSelectAllStrict={selectAllStrict}
          onSelectCoreCouncil={selectCoreCouncil}
          onJudge={setJudgeId}
          onSend={send}
          onMaxRounds={setMaxRounds}
          onStop={stopDiscussion}
          onSetContext={setContext}
          contextPath={contextPath}
          onClearContext={clearContext}
          onCommand={handleCommand}
          composerFocusSignal={composerFocusSignal}
          composerDraft={composerDraft}
          onComposerDraftUsed={() => setComposerDraft(null)}
          tokenCount={tokenCount}
          contextBudgetChars={settings?.contextBudget?.[mode]}
          onSummarizeRestart={() => void summarizeAndRestart()}
          onForkMessage={(id) => void forkFromMessage(id)}
          onRelaunch={(id, text, edit, over) => void relaunchFrom(id, text, edit, over)}
          sessionCost={sessionCost}
          wsConnected={connected}
          activityEvents={activityEvents}
          historicalCosts={historicalCosts}
          usageError={usageError}
          dailyBudget={dailyBudget}
          onSetBudget={promptBudget}
          onOpenSearch={() => setCommandPaletteOpen(true)}
          legacyPanel={legacyPanel}
          hideHomeAsk={projetId !== null}
          terminalSlot={<Suspense fallback={null}><TerminalPanel /></Suspense>}
          overlaySlot={
            <CommandPalette
              isOpen={isCommandPaletteOpen}
              onClose={() => setCommandPaletteOpen(false)}
              projects={projects}
              conversations={conversations}
              currentProject={currentProject}
              mode={mode}
              onSwitchProject={switchProject}
              // Depuis l'Accueil (ou tout autre écran), choisir une discussion l'ouvre aussi à l'écran ;
              // la palette attend le chargement ; fermée avant (Échap), elle n'écrase plus la navigation faite depuis.
              onSelectConversation={async (id) => {
                const at = paletteNav.current;
                if (await handleSelectConversation(id) && at === paletteNav.current) setActiveNav("chats");
              }}
              onSwitchMode={(m: Mode) => setMode(m)}
              onExecuteCommand={handleCommand}
              onToggleRightPanel={toggleRightPanel}
              navigation={uiV3 ? { here: activeNav, expert: uiExpert, showPacks: packsEnabled, showDay: dayEnabled, select: (id) => { setProjetId(null); setActiveNav(id); }, newRequest: openDraft, setExpert: changeExpert } : undefined}
              onHaltAll={uiV3 ? () => window.dispatchEvent(new Event(HALT_ALL)) : undefined}
              onToggleSettings={() => setActiveNav("settings")}
            />
          }
          roundProgress={roundProgress}
          generating={busy && turnRunning}
          alertsSlot={
            // Les toasts (erreurs, cooldowns, refus de commande) apparaissaient
            // et disparaissaient sans qu'un lecteur d'écran en dise un mot
            // (audit ticket unique 2026-08-10, P2 #28).
            <div className="alerts" role="status" aria-live="polite">
              {/* v2 : l'avancement est une ligne du fil, le toast recouvrait Arrêter. */}
              {roundProgress && !uiV2 && (
                <div className="alert alert--progress" role="status" aria-live="polite">
                  <span className="spinner-mini" /> {roundProgress.label} ({roundProgress.round}/3){roundProgress.total > 0 ? ` — agent ${Math.min(roundProgress.done + 1, roundProgress.total)}/${roundProgress.total}` : ""}
                </div>
              )}
              {alerts.map((a) => (<div className="alert" key={a.id}>{a.text}</div>))}
            </div>
          }
        />
        {logoutDialog}
        {uiV2 && uiV3 && <V3ConfierHost onOpen={(id) => { setActiveNav("home"); setProjetId(id); }} />}
        <AppDialog
          open={budgetDraft !== null}
          title="Budget quotidien"
          description="Plafond du jour, en dollars, pour les travaux que boby lance seul (tâches autonomes, routines, ordres de travail) : au-delà, ils s’arrêtent jusqu’à demain. C’est une estimation, pas votre facture ; les discussions ne sont pas bloquées."
          confirmLabel="Enregistrer"
          confirmDisabled={!Number.isFinite(Number(budgetDraft)) || Number(budgetDraft) <= 0}
          onCancel={() => setBudgetDraft(null)}
          onConfirm={() => void saveBudget()}
        >
          <label>
            Limite (USD)
            <input
              type="number"
              min="0.01"
              step="0.01"
              inputMode="decimal"
              value={budgetDraft ?? ""}
              onChange={(event) => setBudgetDraft(event.target.value)}
            />
          </label>
        </AppDialog>
      </MoneyProvider>
    );
  }

  return (
    <MoneyProvider><div className={`cc-shell ${focusMode ? "cc-shell--focus" : ""}`}>
      <Topbar
        projectName={currentProject?.name ?? null}
        mode={mode}
        connectors={connectors}
        selected={selected}
        tokenCount={tokenCount}
        sessionCost={sessionCost}
        onOpenSearch={() => setCommandPaletteOpen(true)}
      />

      <div className="cc-main">
        <NavDock
          activeId={activeNav}
          onSelect={(id) => {
            setActiveNav(id);
            if (id === "settings") {
              setDrawer("settings");
            } else if (id === "workorders" || id === "proposals") {
              setDrawer(null);
              setRightPanelOpen(true);
            } else if (id === "classroom" || id === "marketplace") {
              // Classroom and Marketplace take the center : close drawer + right panel
              setDrawer(null);
              setRightPanelOpen(false);
            } else {
              setDrawer(null);
            }
          }}
          alertCount={alerts.length}
        />

        {/* Secondary panel : projets / conversations selon activeNav (caché en focus mode) */}
        {!focusMode && (activeNav === "projects" || activeNav === "chats") && (
          <aside className="cc-secondary">
            {activeNav === "projects" ? (
              <>
                <div className="cc-secondary__header">
                  <span>Projets</span>
                  <button
                    className="cc-secondary__add"
                    onClick={() => setShowNewProjForm(!showNewProjForm)}
                    title="Nouveau projet"
                  >
                    {showNewProjForm ? "×" : "+"}
                  </button>
                </div>

                {showNewProjForm && (
                  <div className="cc-secondary__form">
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
                    <div className="cc-secondary__form-actions">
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

                <div className="cc-secondary__list">
                  <button
                    className={`cc-secondary__item ${!currentProject ? "cc-secondary__item--active" : ""}`}
                    onClick={clearProject}
                  >
                    <span
                      className="cc-secondary__dot"
                      style={{ background: "#7c8094" }}
                    />
                    <span>Sans projet</span>
                  </button>
                  {projects.map((p) => (
                    <button
                      key={p.id}
                      className={`cc-secondary__item ${currentProject?.id === p.id ? "cc-secondary__item--active" : ""}`}
                      onClick={() => switchProject(p)}
                      title={p.root_path ?? ""}
                    >
                      <span
                        className="cc-secondary__dot"
                        style={{ background: p.color }}
                      />
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <div className="cc-secondary__header">
                  <span>Conversations</span>
                  <button
                    className="cc-secondary__add"
                    onClick={() => void handleCreateConversation()}
                    title="Nouvelle conversation"
                  >
                    +
                  </button>
                </div>

                <div className="cc-secondary__list">
                  {conversations
                    .filter(
                      (c) =>
                        c.project_id === (currentProject?.id ?? null),
                    )
                    .map((c) => (
                      <button
                        key={c.id}
                        className={`cc-secondary__item ${conversationId === c.id ? "cc-secondary__item--active" : ""}`}
                        onClick={() => void handleSelectConversation(c.id)}
                        title={c.title}
                      >
                        <span className="cc-secondary__icon">💬</span>
                        <span>{c.title}</span>
                      </button>
                    ))}
                  {conversations.filter(
                    (c) => c.project_id === (currentProject?.id ?? null),
                  ).length === 0 && (
                    <div className="cc-secondary__empty">
                      Aucune conversation
                    </div>
                  )}
                </div>

                <div className="cc-secondary__modes">
                  <div className="cc-secondary__modes-label">Mode</div>
                  {MODES.map(
                    (m) => (
                      <button
                        key={m}
                        className={`cc-secondary__mode ${mode === m ? "cc-secondary__mode--active" : ""}`}
                        onClick={() => setMode(m)}
                      >
                        {MODE_LABEL[m]}
                      </button>
                    ),
                  )}
                </div>
              </>
            )}
          </aside>
        )}
        {/* Center : chat dominant + agentbar — OU Classroom plein écran. */}
        <main className="cc-center">
          {activeNav === "classroom" ? (
            <Suspense fallback={<LazyFallback />}><ClassroomPanel /></Suspense>
          ) : activeNav === "memory" ? (
            <Suspense fallback={<LazyFallback />}><MemoryPage /></Suspense>
          ) : activeNav === "projects" ? (
            <Suspense fallback={<LazyFallback />}><ProjectDashboard onArchiveStateChanged={onProjectArchiveStateChanged} /></Suspense>
          ) : activeNav === "marketplace" ? (
            <Suspense fallback={<LazyFallback />}><ConnectorsMarketplace onOpenConnectors={() => setActiveNav("connectors")} /></Suspense>
          ) : activeNav === "connectors" ? (
            <Suspense fallback={<LazyFallback />}><ConnectorsAdmin /></Suspense>
          ) : (
          <>
          <ContextBar
            contextPath={contextPath}
            busy={ctxBusy}
            onSet={setContext}
            onClear={clearContext}
          />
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
          <Composer
            assistantLabel={assistantLabel}
            assistantCanBuild={assistantCanBuild}
            connectors={connectors}
            selected={selected}
            mode={mode}
            judgeId={judgeId}
            busy={busy}
            maxRounds={maxRounds}
            onToggle={toggle}
            onSelectAll={selectAll}
            onSelectAllStrict={selectAllStrict}
            onSelectCoreCouncil={selectCoreCouncil}
            onJudge={setJudgeId}
            onSend={send}
            onMaxRounds={setMaxRounds}
            onStop={stopDiscussion}
            onSetContext={setContext}
            onCommand={handleCommand}
            focusSignal={composerFocusSignal}
            draft={composerDraft}
            onDraftUsed={() => setComposerDraft(null)}
            historyChars={messages.reduce((n, m) => n + m.content.length, 0)}
            projectTargetName={currentProject?.name ?? null}
            projectTargetId={currentProject?.id ?? null}
            conversationId={conversationId}
          />
          <AgentBar
            connectors={connectors}
            selected={selected}
            costsByAgent={costsByAgent}
            onToggle={toggle}
            onSelectAll={selectAll}
          />
          </>
          )}
        </main>

        {/* Right : SystemOverview + Activity + Usage OU Drawer (settings / workorders) */}
        <aside className="cc-right">
          {drawer === "settings" ? (
            <Suspense fallback={<LazyFallback />}>
              <SettingsPanel
              onSetBudget={promptBudget}
                connectors={connectors}
                settings={settings}
                onKill={killSwitch}
                onRefresh={refresh}
                onTestOne={testConnector}
                onAddRoot={addRoot}
                onRemoveRoot={removeRoot}
                onToggleVerify={toggleVerify} onToggleHostWorktree={toggleHostWorktree} onToggleEngine={toggleEngine}
                onLogout={handleLogout}
                conversationId={conversationId}
                onClose={() => {
                  setDrawer(null);
                  setActiveNav("chats");
                }}
              />
            </Suspense>
          ) : activeNav === "workorders" ? (
            <WorkOrderPanel
              key={conversationId}
              loading={wo.loading}
              generating={wo.generating}
              result={wo.result}
              woStatus={wo.status}
              decisionPending={wo.deciding}
              decisionError={wo.decisionError}
              exec={exec}
              allowedRoots={settings?.allowedRoots ?? []} hostWorktree={settings?.hostWorktree ?? false}
              runError={runError}
              runPending={runPending}
              savedDraft={settings?.workOrderDraft}
              onSaveDraft={saveWorkOrderDraft}
              onGenerate={generateWO}
              onDecide={decideWO}
              onRun={runExecutor}
              onCancel={cancelRun}
              onClose={() => setActiveNav("chats")}
            />
          ) : activeNav === "proposals" ? (
            <Suspense fallback={<LazyFallback />}>
              <AValiderV2 onOpen={openDayTarget} />
            </Suspense>
          ) : activeNav === "agentic-runs" ? (
            <Suspense fallback={<LazyFallback />}>
              <AgenticRunsPanel onClose={() => setActiveNav("chats")} />
            </Suspense>
          ) : activeNav === "engine-runs" ? (
            <Suspense fallback={<LazyFallback />}>
              <EngineRunsPanel onClose={() => setActiveNav("chats")} conversationId={conversationId} refreshTick={engineTick} onStarted={(cid) => void handleSelectConversation(cid)} />
            </Suspense>
          ) : activeNav === "editor" ? (
            <Suspense fallback={<LazyFallback />}>
              <EditorPanel key={(currentProject == null ? undefined : currentProject.id) ?? "personal"} project={currentProject} conversationId={conversationId} />
            </Suspense>
          ) : (
            <>
              <SystemOverview
                connectors={connectors}
                wsConnected={connected}
              />
              <ActivityFeed events={activityEvents} />
              <UsageChart
                costs={historicalCosts}
                budget={agentBudget}
                error={usageError}
              />
            </>
          )}
        </aside>
      </div>

      <Suspense fallback={null}><TerminalPanel /></Suspense>

      <Statusbar
        connectors={connectors}
        selected={selected}
        sessionCost={sessionCost}
        dailyCost={dailyCost}
        dailyBudget={dailyBudget}
        historicalCosts={historicalCosts}
        usageError={usageError}
        wsConnected={connected}
        onSetBudget={promptBudget}
      />

      <div className="alerts" role="status" aria-live="polite">
        {roundProgress && (
          <div className="alert alert--progress" role="status" aria-live="polite">
            <span className="spinner-mini" /> {roundProgress.label} ({roundProgress.round}/3){roundProgress.total > 0 ? ` — agent ${Math.min(roundProgress.done + 1, roundProgress.total)}/${roundProgress.total}` : ""}
          </div>
        )}
        {alerts.map((a) => (
          <div className="alert" key={a.id}>
            {a.text}
          </div>
        ))}
      </div>

      <CommandPalette
        isOpen={isCommandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        projects={projects}
        conversations={conversations}
        currentProject={currentProject}
        mode={mode}
        onSwitchProject={switchProject}
        onSelectConversation={(id) => void handleSelectConversation(id)}
        onSwitchMode={(m: Mode) => setMode(m)}
        onExecuteCommand={handleCommand}
        onToggleRightPanel={toggleRightPanel}
        onToggleSettings={() => toggleDrawer("settings")}
      />
      {logoutDialog}
      <AppDialog
        open={budgetDraft !== null}
        title="Budget quotidien"
        description="Plafond du jour, en dollars, pour les travaux que boby lance seul (tâches autonomes, routines, ordres de travail) : au-delà, ils s’arrêtent jusqu’à demain. C’est une estimation, pas votre facture ; les discussions ne sont pas bloquées."
        confirmLabel="Enregistrer"
        confirmDisabled={!Number.isFinite(Number(budgetDraft)) || Number(budgetDraft) <= 0}
        onCancel={() => setBudgetDraft(null)}
        onConfirm={() => void saveBudget()}
      >
        <label>
          Limite (USD)
          <input
            type="number"
            min="0.01"
            step="0.01"
            inputMode="decimal"
            value={budgetDraft ?? ""}
            onChange={(event) => setBudgetDraft(event.target.value)}
          />
        </label>
      </AppDialog>
    </div></MoneyProvider>
  );
}
