import { useUIStore } from "../../store/uiStore.ts";
// ClaudeShell — refonte UI « style claude.ai » branchée aux vraies données.
// Clair par défaut + toggle sombre. Réutilise les vraies briques (ChatThread,
// Composer) re-stylées dans le scope .bclaude (cf styles/claude.css).
// Activée via ?ui=claude (cf App.tsx), puis basculée par défaut une fois validée.
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type ComponentType } from "react";
import {
  Sun, Moon, Search, Plus, BarChart3, Menu, X,
  MessageSquare, FolderKanban, Hammer, FileCode, Bot, Bell,
  ShoppingBag, Plug, ClipboardList, GraduationCap, Brain, Settings,
  Scale, RefreshCcw, MoreHorizontal, Archive, ArchiveRestore, Trash2, Clock, Sunrise, Package,
  type LucideProps,
} from "lucide-react";
import type { ConnectorInfo, Conversation, Message, Mode, Project } from "../../lib/types.ts";
import { MODES, MODE_INFO, MODE_LABEL } from "../../lib/modes.ts";
import type { NavId } from "../NavDock.tsx";
import type { ActivityEvent } from "../ActivityFeed.tsx";
import { AutonomyHaltButton } from "../AutonomyHaltButton.tsx";
import { ChatThread } from "../ChatThread.tsx";
import { PixelAvatarsContext } from "../PixelAvatar.tsx";
import { ThreadV2, type RelaunchChoice } from "./ThreadV2.tsx";
import { V2Me, V2SettingsButton, V2SideNav, V2StatusBar, V2Toolbar, useNewRequestShortcut, useShellStatus } from "./ShellV2.tsx";
import { chatMeta, conversationTitle, formatUsd, groupRecents, projectLine, sidebarConversations } from "../../lib/shell_v2.ts";
import { V3ConvSearch, V3ModeSwitch, V3SideNav, V3SpaceTabs, HALT_ALL, V3FootMenu, V3HaltBanner, haltAll, useHaltShortcut } from "./ShellV3.tsx";
import { filterByTitle, v3Heading } from "../../lib/shell_v3.ts";
import { EmptyState } from "../ui/empty-state.tsx";
import { Button } from "../ui/button.tsx";
import { Tip } from "../ui/tooltip.tsx";
import { ConfirmHost } from "../ui/confirm-dialog.tsx";
import { draftStoreKey, loadDraft, saveDraft } from "../../lib/draft_store.ts";
import { EMPTY_HISTORY, groupByStatus, type LiveHistory } from "../../lib/live_history.ts";
import { StatusDot as V3StatusDot } from "../ui/status-dot.tsx";
import type { RoundProgress } from "../../lib/discuter_v2.ts";
import { Composer, type ComposerSendBinding } from "../Composer.tsx";
import { isConnectorSelectable, selectableConnectorIds } from "../../lib/connector_selection.ts";
import { Money } from "../Money.tsx";
import { useDrawerFocus } from "../../lib/useDrawerFocus.ts";
import { useMedia } from "../../lib/useMedia.ts";
import { systemHealth } from "../../lib/system_health.ts";
import { AskSlot } from "./accueilSlots.ts";


/**
 * v3 : titre complet en infobulle seulement quand la ligne le coupe (mesuré à l'affichage et à
 * chaque changement de taille), jamais de `title` natif.
 */
function TitleTip({ on, title, children }: { on: boolean; title: string; children: React.ReactElement }): React.ReactElement {
  const box = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const t = box.current?.querySelector<HTMLElement>(".bclaude__conv-title");
    if (!on || !t) return;
    const measure = (): void => setCut(t.scrollWidth > t.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(t);
    return () => ro.disconnect();
  }, [on, title]);
  if (!on) return children;
  return <span ref={box} className="contents"><Tip label={title} side="right" disabled={!cut}>{children}</Tip></span>;
}

type LucideIcon = ComponentType<LucideProps>;

const NAV_ITEMS: Array<{ id: NavId; icon: LucideIcon; label: string }> = [
  { id: "day", icon: Sunrise, label: "Ma journée" },
  { id: "chats", icon: MessageSquare, label: "Discussions" },
  { id: "editor", icon: FileCode, label: "Studio" },
  { id: "projects", icon: FolderKanban, label: "Projets" },
  { id: "engine-runs", icon: Hammer, label: "Missions" },
  { id: "agentic-runs", icon: Bot, label: "Runs agentiques" },
  { id: "proposals", icon: Bell, label: "Propositions" },
  { id: "marketplace", icon: ShoppingBag, label: "Catalogue" },
  { id: "connectors", icon: Plug, label: "Connecteurs" },
  { id: "packs", icon: Package, label: "Packs" },
  { id: "workorders", icon: ClipboardList, label: "Ordres de travail" },
  { id: "classroom", icon: GraduationCap, label: "Atelier" },
  { id: "memory", icon: Brain, label: "Mémoire" },
  { id: "routines", icon: Clock, label: "Routines" },
  { id: "settings", icon: Settings, label: "Réglages" },
];

// Mapping mode → icône Lucide (local au shell ; lib/modes.ts conserve ses emojis
// pour les écrans legacy). Couvre tous les Mode du type pour rester exhaustif.
const MODE_ICON: Record<Mode, LucideIcon> = {
  boby: Bot,
  direct: MessageSquare,
  debate: Scale,
  discussion: RefreshCcw,
  agentique: Bot,
  projet: Hammer,
  group: MessageSquare,
  boss: Scale,
};

// Navs rendus dans la colonne centrale comme chat. Les autres → legacyPanel.
const CHAT_NAVS = new Set<NavId>(["chats"]);

export interface ClaudeShellProps {
  /** Conversation d'un assistant personnel : son nom et son IA, montrés dans la zone de saisie. */
  assistantLabel?: string | null;
  assistantCanBuild?: boolean;
  activeNav: NavId;
  /** Interface v2 (réglage `ui.v2.enabled`). Éteinte : rendu inchangé. */
  uiV2?: boolean;
  /** Interface v3 (réglage `ui.v3.enabled`) : jetons v3 sur <html> (styles/tokens.css). */
  uiV3?: boolean;
  /** Mode Expert de la v3 (réglage `ui.expert.enabled`) : machinerie et terminal montrés. */
  uiExpert?: boolean;
  onExpertChange?: (expert: boolean) => void;
  /** v3 : envoi d'une nouvelle demande (Accueil, ⌘N) — la discussion n'est créée qu'à cet envoi. */
  onAskNew?: (text: string) => Promise<boolean>;
  /** v3 : une nouvelle demande est en cours de création ; aucun envoi avant son départ. */
  holdSend?: boolean;
  /** v3 : discussions en cours et terminées non lues (lib/live_history.ts). */
  liveHistory?: LiveHistory;
  /** v3 : appliquer une équipe d'IA enregistrée. */
  onSetTeam?: (ids: string[]) => void;
  /** Spec 019 — entrée « Ma journée », affichée seulement si la gate est allumée. */
  showDay?: boolean;
  /** Spec 019 — entrée « Packs », affichée seulement si `packs.enabled` est allumée. */
  showPacks?: boolean;
  onSelectNav: (id: NavId) => void;
  alertCount: number;
  conversations: Conversation[];
  /** La liste n'a pas pu être lue (serveur saturé) : ce n'est pas « aucune discussion ». */
  listUnavailable?: boolean;
  archivedConversations: Conversation[];
  conversationId: string | null;
  /** `false` : la discussion n'a pas pu être chargée. */
  onSelectConversation: (id: string) => void | Promise<boolean>;
  onCreateConversation: () => void;
  projects: Project[];
  currentProject: Project | null;
  onSwitchProject: (p: Project) => void;
  onClearProject: () => void;
  mode: Mode;
  onSwitchMode: (m: Mode) => void;
  messages: Message[];
  connectors: ConnectorInfo[];
  selected: string[];
  judgeId: string;
  busy: boolean;
  maxRounds: number;
  onToggle: (id: string) => void;
  onSelectAll: () => void;
  onSelectAllStrict: () => void;
  onSelectCoreCouncil: () => void;
  onJudge: (id: string) => void;
  onSend: (text: string, binding?: ComposerSendBinding) => void | Promise<boolean>;
  onMaxRounds: (n: number) => void;
  onStop: () => void;
  onSetContext: (path: string) => Promise<string | null>;
  /** Dossier joint à la discussion ouverte, et sa levée (puce du composer). */
  contextPath?: string | null;
  onClearContext?: () => Promise<void>;
  /** `fresh` : lancée d'une nouvelle demande (aucune discussion visée). */
  onCommand: (cmd: string, args?: string, fresh?: boolean) => void;
  /** Relayé au Composer : focus la saisie après création de conversation. */
  composerFocusSignal?: number;
  /** Texte à poser dans le composer à son montage (demande saisie sur l'accueil v2). */
  composerDraft?: string | null;
  onComposerDraftUsed?: () => void;
  tokenCount: number;
  sessionCost: number;
  wsConnected: boolean;
  activityEvents: ActivityEvent[];
  historicalCosts: number[] | null;
  usageError?: string | null;
  dailyBudget: number;
  onSetBudget: () => void;
  onOpenSearch: () => void;
  legacyPanel: ReactNode | null;
  /** Une page projet est ouverte sur l'Accueil : pas de zone de saisie au-dessus (la phrase partirait en discussion ordinaire). */
  hideHomeAsk?: boolean;
  terminalSlot?: ReactNode;
  /** Palette ⌘K — rendue DANS le root .bclaude pour hériter du thème (clair/sombre). */
  overlaySlot?: ReactNode;
  /** Toasts d'alerte — même raison (sinon ils gardent le style sombre legacy). */
  alertsSlot?: ReactNode;
  /** v2 : avancement du débat en cours, montré dans le fil plutôt qu'en toast. */
  roundProgress?: RoundProgress | null;
  /** Un tour tourne (contrairement à `busy`, vrai aussi pendant un chargement). */
  generating?: boolean;
  /** v2 : Relancer ou Corriger la demande d'un tour (barre d'actions). */
  onRelaunch?: (userMessageId: string, text: string, edit: boolean, over?: RelaunchChoice["over"]) => void;
  /** Plafond de contexte du mode courant, en caractères (#48). */
  contextBudgetChars?: number;
  /** Repart d'une conversation neuve amorcée par un résumé (#48 / #49). */
  onSummarizeRestart?: () => void;
  /** Spec 005 — « Repartir d'ici » : variante qui reprend le fil jusqu'au message. */
  onForkMessage?: (messageId: string) => void;
  /** Renomme une conversation (menu ⋯ de la sidebar — audit P1 #21). */
  onRenameConversation?: (id: string, title: string) => void;
  /** Archive une conversation. Réversible : rien n'est détruit. */
  onArchiveConversation?: (id: string) => void;
  /** Restaure une conversation archivée, sans toucher à ses messages. */
  onRestoreConversation?: (id: string) => void;
  /** Suppression définitive, proposée dans les archives seulement. */
  onDeleteConversation?: (id: string, title: string) => void;
}

interface ConvGroup { label: string; items: Conversation[]; }

function groupConversations(convs: Conversation[]): ConvGroup[] {
  const now = Date.now();
  const day = 86_400_000;
  const buckets: Record<string, Conversation[]> = {
    "Aujourd'hui": [], "Hier": [], "7 derniers jours": [], "Plus ancien": [],
  };
  for (const c of convs) {
    const t = new Date(c.updated_at || c.created_at).getTime();
    const age = now - t;
    if (age < day) buckets["Aujourd'hui"].push(c);
    else if (age < 2 * day) buckets["Hier"].push(c);
    else if (age < 7 * day) buckets["7 derniers jours"].push(c);
    else buckets["Plus ancien"].push(c);
  }
  return Object.entries(buckets)
    .filter(([, items]) => items.length > 0)
    .map(([label, items]) => ({ label, items }));
}

function StatusDot({ ok }: { ok: boolean | null }): React.ReactElement {
  const cls = ok === null ? "idle" : ok ? "live" : "err";
  return <span className={`bclaude__dot bclaude__dot--${cls}`} />;
}

export function ClaudeShell(props: ClaudeShellProps): React.ReactElement {
  const dark = useUIStore((s) => s.theme === "dark");
  const toggleTheme = useUIStore((s) => s.toggleTheme);
  const [sysOpenLegacy, setSysOpenLegacy] = useState<boolean>(() => {
    try { return localStorage.getItem("boby.claudeSys") === "1"; } catch { return false; }
  });
  // Interface v2 : la barre d'état remplace le panneau système, fermé par
  // défaut ; il reste ouvrable, et ce choix est retenu à part (clé dédiée)
  // pour ne rien changer au réglage éteint.
  const [sysOpenV2, setSysOpenV2] = useState<boolean>(() => {
    try { return localStorage.getItem("boby.claudeSys.v2") === "1"; } catch { return false; }
  });
  const v2 = props.uiV2 === true;
  // v3 en mode Simple : pas de panneau système (son bouton n'y est pas), même s'il était resté ouvert.
  const sysOpen = (v2 ? sysOpenV2 : sysOpenLegacy) && !(props.uiV2 === true && props.uiV3 === true && props.uiExpert !== true);
  const setSysOpen = v2 ? setSysOpenV2 : setSysOpenLegacy;
  const [projOpen, setProjOpen] = useState(false);
  const projBtn = useRef<HTMLButtonElement>(null);
  // Échap referme le menu du projet et rend le focus à son bouton.
  useEffect(() => {
    if (!projOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      setProjOpen(false);
      projBtn.current!.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [projOpen]);
  const [showArchived, setShowArchived] = useState(false);
  const [convQuery, setConvQuery] = useState("");
  const navNow = useRef(props.activeNav);
  navNow.current = props.activeNav;
  // Mobile (≤900px) : sidebar off-canvas, fermée par défaut, ouverte au hamburger.
  const [sideOpen, setSideOpen] = useState(false);
  // En tiroir : fermé, il sort du parcours clavier ; ouvert, le focus y entre, y reste, Échap le ferme et le rend au bouton menu.
  const drawer = useMedia("(max-width: 900px)");
  const sideRef = useRef<HTMLElement>(null);
  const closeSide = useCallback(() => setSideOpen(false), []);
  useDrawerFocus(sideRef, closeSide, sideOpen && drawer);
  useEffect(() => {
    try { localStorage.setItem("boby.claudeTheme", dark ? "dark" : "light"); } catch { /* quota */ }
  }, [dark]);
  // Sur <html> et non sur ce conteneur : les surcouches en portail lisent les mêmes jetons.
  const v3 = props.uiV2 === true && props.uiV3 === true;
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("v3", v3);
    if (v3) root.dataset.theme = dark ? "dark" : "light";
    else delete root.dataset.theme;
    // Démonté (déconnexion), le shell ne laisse pas la v3 à l'écran suivant.
    return () => {
      root.classList.remove("v3");
      delete root.dataset.theme;
    };
  }, [v3, dark]);
  // Mode Simple : pas de terminal, donc pas de place réservée pour lui en bas.
  const expert = v3 && props.uiExpert === true;
  // Mode Simple : l'Accueil déclare où poser la zone de saisie (sous « Confier un projet »).
  const [askEl, setAskEl] = useState<HTMLElement | null>(null);
  const terminal = !v3 || expert;
  useEffect(() => {
    if (terminal) return;
    const root = document.documentElement;
    root.style.setProperty("--boby-terminal-h", "0px");
    return () => {
      root.style.removeProperty("--boby-terminal-h");
    };
  }, [terminal]);
  useEffect(() => {
    try { localStorage.setItem("boby.claudeSys", sysOpenLegacy ? "1" : "0"); } catch { /* quota */ }
  }, [sysOpenLegacy]);
  useEffect(() => {
    try { localStorage.setItem("boby.claudeSys.v2", sysOpenV2 ? "1" : "0"); } catch { /* quota */ }
  }, [sysOpenV2]);

  const convForProject = useMemo(
    () => sidebarConversations(props.conversations, props.currentProject?.id ?? null, v2),
    [props.conversations, props.currentProject, v2],
  );
  const archivedForProject = useMemo(
    () => sidebarConversations(props.archivedConversations, props.currentProject?.id ?? null, v2),
    [props.archivedConversations, props.currentProject, v2],
  );
  const shellStatus = useShellStatus(v2, props.activeNav);
  const newRequest = (): void => { setSideOpen(false); props.onCreateConversation(); };
  useNewRequestShortcut(v2, newRequest);
  // v3 : « Tout arrêter » depuis le menu du pied, la palette (événement) ou ⌘⇧., toujours confirmé.
  const halt = (on: boolean): void => { void haltAll(on, shellStatus.setHalted); };
  useHaltShortcut(v3, () => halt(true));
  useEffect(() => {
    if (!v3) return;
    const onHalt = (): void => halt(true);
    window.addEventListener(HALT_ALL, onHalt);
    return () => window.removeEventListener(HALT_ALL, onHalt);
  });
  // Calcul peu coûteux NON mémoïsé : recompute à chaque render → les buckets
  // "Aujourd'hui/Hier" ne deviennent pas stale si l'app reste ouverte (fix Codex).
  const convList = filterByTitle(showArchived ? archivedForProject : convForProject, v3 ? convQuery : "");
  const recents = v2 ? groupRecents(convList, new Date()) : groupConversations(convList);
  // v3 : « En cours · N » et « Terminées, non lues · N » en tête de la liste.
  const live = v3 ? props.liveHistory ?? EMPTY_HISTORY : EMPTY_HISTORY;
  const sameTitle = new Set(convList.filter((c, i) => convList.findIndex((o) => o.title === c.title) !== i).map((c) => c.title));
  const convGroups = v3 && !showArchived ? groupByStatus(recents, live) : recents;

  const currentConvTitle =
    props.conversations.find((c) => c.id === props.conversationId)?.title ?? "Discussion";

  // Sert l'estimation de coût avant envoi (P2 #38) : c'est l'historique, renvoyé
  // à chaque appel de modèle, qui domine le coût d'un tour.
  const historyChars = useMemo(
    () => props.messages.reduce((n, m) => n + m.content.length, 0),
    [props.messages],
  );

  // Remplissage de la fenêtre de contexte (#48). Le compteur de tokens existait
  // déjà mais ne se comparait à RIEN : impossible de savoir si 300 000 tokens
  // était confortable ou au bord de la rupture. Alerte à 70 %, avant la
  // saturation et pas après.
  const budget = props.contextBudgetChars ?? 0;
  const remplissage = budget > 0 ? historyChars / budget : 0;
  const contexteTendu = remplissage >= 0.7;

  const { ready: okCount, total, ratio: health } = systemHealth(props.connectors);
  // « Relancer avec… » : chaque IA disponible seule, puis le débat de l'équipe choisie.
  const relaunchWith: RelaunchChoice[] = props.connectors.filter(isConnectorSelectable)
    .map((c): RelaunchChoice => ({ label: `${c.displayName} seul`, over: { mode: "direct", participantIds: [c.id] } }))
    .concat(props.selected.length > 1 ? [{ label: `Le débat (${props.selected.length} IA)`, over: { mode: "debate", participantIds: props.selected } }] : []);
  const recent = props.activityEvents.slice(-6).reverse();
  const usageCosts = props.historicalCosts ?? [];
  const maxCost = Math.max(0.01, ...usageCosts);
  const isChat = CHAT_NAVS.has(props.activeNav) && props.legacyPanel === null;

  // v3 : un seul composer, dans le fil et sur l'Accueil. Depuis l'Accueil ou une
  // nouvelle demande (aucune discussion encore), l'envoi crée la discussion : rien avant.
  const composer = (home: boolean): React.ReactElement => {
    const ask = v3 && props.onAskNew && (home || props.conversationId === null) ? props.onAskNew : null;
    return (
      <Composer
        assistantLabel={props.assistantLabel}
        assistantCanBuild={props.assistantCanBuild}
        connectors={props.connectors}
        selected={props.selected}
        mode={props.mode}
        judgeId={props.judgeId}
        busy={props.busy}
        maxRounds={props.maxRounds}
        onToggle={props.onToggle}
        onSelectAll={props.onSelectAll}
        onSelectAllStrict={props.onSelectAllStrict}
        onSelectCoreCouncil={props.onSelectCoreCouncil}
        onSetTeam={v3 ? props.onSetTeam : undefined}
        onJudge={props.onJudge}
        // Réussi, le brouillon de la nouvelle demande est vidé s'il n'a pas changé (le composer de l'Accueil a pu
      // disparaître entre-temps) ; repris pendant la création, il reste pour la prochaine demande.
      onSend={ask ? (t) => ask(t).then((ok) => { if (ok && loadDraft(draftStoreKey(null)).trim() === t.trim()) saveDraft(draftStoreKey(null), ""); return ok; }) : props.onSend}
        onMaxRounds={props.onMaxRounds}
        onStop={props.onStop}
        // Accueil ou nouvelle demande : un dépôt ne change pas le contexte de la discussion restée ouverte derrière.
        onSetContext={ask ? undefined : props.onSetContext}
        contextPath={ask ? null : props.contextPath}
        onClearContext={props.onClearContext}
        holdSend={props.holdSend}
        // Accueil ou nouvelle demande : la commande ne vise pas la discussion restée ouverte derrière.
        onCommand={ask ? (cmd, args) => props.onCommand(cmd, args, true) : props.onCommand}
        focusSignal={props.composerFocusSignal}
        draft={props.composerDraft}
        onDraftUsed={props.onComposerDraftUsed}
        historyChars={home ? 0 : historyChars}
        projectTargetName={props.currentProject?.name ?? null}
        projectTargetId={props.currentProject?.id ?? null}
        conversationId={home ? null : props.conversationId}
        draftKey={v3 ? (home ? null : props.conversationId) : undefined}
        v2={v2 ? (home || props.messages.length === 0 ? "start" : "reply") : undefined}
        onSwitchMode={props.onSwitchMode}
      />
    );
  };

  // `bclaude--expert` : ce que le mode Simple range (jetons de la réflexion…) se montre.
  const rootClass = `bclaude${v2 ? " bclaude--v2" : ""}${expert ? " bclaude--expert" : ""}${dark ? " dark" : ""}${sysOpen ? " bclaude--sys" : ""}${sideOpen ? " bclaude--sideopen" : ""}`;

  return (
    <div className={rootClass}>
      {/* Backdrop mobile : ferme le tiroir au tap (display:none en desktop). */}
      <button
        className="bclaude__side-backdrop"
        aria-label="Fermer le menu"
        tabIndex={sideOpen ? 0 : -1}
        onClick={() => setSideOpen(false)}
      />
      {/* ── Sidebar ─────────────────────────────────────────────── */}
      <aside ref={sideRef} className={`bclaude__side${v2 ? " v2-side" : ""}`} inert={drawer && !sideOpen}>
        {v3 ? (
          <V3SideNav
            activeNav={props.activeNav}
            showPacks={props.showPacks === true}
            showDay={props.showDay === true}
            expert={expert}
            inboxTotal={shellStatus.inboxTotal}
            onSelectNav={(id) => { props.onSelectNav(id); setSideOpen(false); }}
            onNew={newRequest}
            onSearch={() => { setSideOpen(false); props.onOpenSearch(); }}
          />
        ) : v2 ? (
          <V2SideNav
            activeNav={props.activeNav}
            showPacks={props.showPacks === true}
            showDay={props.showDay === true}
            inboxTotal={shellStatus.inboxTotal}
            onSelectNav={(id) => { props.onSelectNav(id); setSideOpen(false); }}
            onNew={newRequest}
            onSearch={() => { setSideOpen(false); props.onOpenSearch(); }}
          />
        ) : (<>
        <div className="bclaude__brand">
          <span className="bclaude__logo">b</span>
          <span className="bclaude__brand-name">boby</span>
        </div>

        <button className="bclaude__newchat" onClick={() => {
          setSideOpen(false);
          props.onCreateConversation();
        }}>
          <Plus size={16} /> Nouvelle conversation
        </button>

        <nav className="bclaude__nav">
          {NAV_ITEMS.filter((it) => (it.id !== "day" || props.showDay) && (it.id !== "packs" || props.showPacks)).map((it) => {
            const Icon = it.icon;
            return (
            <button
              key={it.id}
              className={`bclaude__nav-item ${props.activeNav === it.id ? "bclaude__nav-item--active" : ""}`}
              onClick={() => { props.onSelectNav(it.id); setSideOpen(false); }}
              title={it.label}
            >
              <Icon size={16} />
              <span>{it.label}</span>
              {it.id === "settings" && props.alertCount > 0 && (
                <span className="bclaude__nav-badge">{props.alertCount > 9 ? "9+" : props.alertCount}</span>
              )}
            </button>
            );
          })}
        </nav>
        </>)}

        {/* v3 : la liste des discussions reste là sur tous les écrans, avec sa recherche. */}
        {v3 && <V3ConvSearch value={convQuery} onChange={setConvQuery} />}
        {(v3 || props.activeNav === "chats") && (
          <div className="bclaude__recents">
            <div style={{ padding: "6px 10px 0" }}>
              <button
                type="button"
                className="btn btn--xs"
                aria-pressed={showArchived}
                onClick={() => setShowArchived((visible) => !visible)}
              >
                {showArchived
                  ? <>Discussions actives ({convForProject.length})</>
                  : <>Archives ({archivedForProject.length})</>}
              </button>
            </div>
            {convGroups.length === 0 && (
              v3 ? (
                // États vides v3 (SYSTEME v3 §1.6) : une phrase et une action, par la primitive.
                convQuery.trim() ? (
                  <EmptyState className="min-h-0" title={`Rien pour « ${convQuery.trim()} ».`} description="La recherche porte sur les titres.">
                    <Button variant="text" onClick={() => setConvQuery("")}>Effacer le filtre</Button>
                  </EmptyState>
                ) : showArchived ? (
                  <EmptyState className="min-h-0" title="Aucune discussion archivée." />
                ) : props.listUnavailable ? (
                  <EmptyState className="min-h-0" title="Discussions momentanément illisibles." description="boby réessaie tout seul dans quelques secondes. Vos discussions ne sont pas perdues." />
                ) : (
                  <EmptyState className="min-h-0" title="Aucune discussion." description="Posez une question à une ou plusieurs IA.">
                    <Button variant="text" onClick={newRequest}>Nouvelle demande</Button>
                  </EmptyState>
                )
              ) : (
              <div className="bclaude__empty-list">
                {showArchived ? "Aucune conversation archivée" : "Aucune conversation"}
              </div>
              )
            )}
            {convGroups.map((g) => (
              <div key={g.label}>
                <div className="bclaude__group-label">{g.label}</div>
                {g.items.map((c) => (
                  // Ligne = conteneur positionné : le menu ⋯ ne peut pas être
                  // un bouton DANS un bouton (HTML invalide, clic capturé).
                  <div
                    key={c.id}
                    className={`bclaude__conv-row ${props.conversationId === c.id && (!v3 || props.activeNav === "chats") ? "bclaude__conv-row--active" : ""}`}
                  >
                    {showArchived ? (
                      <div className="bclaude__conv" title={c.title}>
                        <div className="bclaude__conv-title">{c.title}</div>
                        <div className="bclaude__conv-meta">
                          <span className="mono">{MODE_LABEL[c.mode] ?? c.mode}</span>
                          <span className="mono">
                            {new Date(c.archived_at ?? c.updated_at).toLocaleDateString("fr-FR")}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <TitleTip on={v3} title={c.title}>
                      <button
                        // v3 : hors de Discussions, seul l'espace est « ici » ; la discussion ouverte n'est pas surlignée en plus.
                        className={`bclaude__conv ${props.conversationId === c.id && (!v3 || props.activeNav === "chats") ? "bclaude__conv--active" : ""}`}
                        // v3 : la liste est là sur tous les écrans ; choisir une discussion l'ouvre aussi à l'écran, une fois chargée.
                        onClick={() => {
                          setSideOpen(false);
                          // Un autre écran choisi pendant le chargement l'emporte.
                          const from = navNow.current;
                          void Promise.resolve(props.onSelectConversation(c.id)).then((ok) => { if (v3 && ok !== false && navNow.current === from) props.onSelectNav("chats"); });
                        }}
                        // v3 : jamais de `title` natif (SYSTEME v3 §1.4) ; le titre complet est dans la barre d'outils une fois ouverte.
                        title={v3 ? undefined : c.title}
                      >
                        {/* Colonne de marque réservée même vide (§5.10) : la pastille dit qu'une réponse s'écrit. */}
                        {/* La pastille porte l'état dans le nom du bouton (« en cours Chantier Garnier »). */}
                        {v3 && <span className="v3-conv__mark">{live.running.has(c.id) ? <V3StatusDot status="running" /> : live.unseen.has(c.id) && <V3StatusDot status="unread" />}</span>}
                        <div className="bclaude__conv-title">{c.title}</div>
                        {/* Même titre que d'autres lignes : l'heure de création les distingue. */}
                        {v3 && sameTitle.has(c.title) && <span className="v3-conv__time">{new Date(c.created_at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span>}
                        <div className="bclaude__conv-meta">
                          <span className="mono">{MODE_LABEL[c.mode] ?? c.mode}</span>
                          {/* Sans surcharge de couleur : sur une ligne active, le
                              fond est teinté d'accent et `--fg-subtle` y tombait
                              à 3,7:1. L'heure s'aligne sur le libellé de mode
                              voisin (P3 #43). */}
                          <span className="mono">
                            {new Date(c.created_at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}
                          </span>
                        </div>
                      </button>
                      </TitleTip>
                    )}
                    {showArchived && props.onRestoreConversation ? (<>
                      <button
                        type="button"
                        className="btn btn--xs"
                        aria-label={`Restaurer « ${c.title} »`}
                        style={{ margin: "0 10px 8px" }}
                        onClick={() => props.onRestoreConversation?.(c.id)}
                      >
                        <ArchiveRestore size={13} aria-hidden="true" /> Restaurer
                      </button>
                      {props.onDeleteConversation && (
                        <button
                          type="button"
                          className="btn btn--xs"
                          aria-label={`Supprimer définitivement « ${c.title} »`}
                          style={{ margin: "0 10px 8px 0", color: "var(--danger)" }}
                          onClick={() => props.onDeleteConversation?.(c.id, c.title)}
                        >
                          <Trash2 size={13} aria-hidden="true" /> Supprimer
                        </button>
                      )}
                    </>) : (props.onRenameConversation || props.onArchiveConversation) && (
                      <ConvMenu
                        conv={c}
                        onRename={props.onRenameConversation}
                        onArchive={props.onArchiveConversation}
                      />
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}
        {!v3 && props.activeNav !== "chats" && <div className="bclaude__recents" />}

        <div className="bclaude__side-foot">
          {v3 && props.onExpertChange && <V3ModeSwitch expert={expert} onChange={props.onExpertChange} />}
          <button
            ref={projBtn}
            className="bclaude__proj"
            onClick={() => setProjOpen((v) => !v)}
            title={v3 ? undefined : "Changer de projet"}
            aria-label={v2 ? projectLine(props.currentProject).label : undefined}
            aria-haspopup="menu"
            aria-expanded={projOpen}
          >
            {v2 ? <V2Me project={projectLine(props.currentProject).name} /> : (<>
            <span className="bclaude__proj-dot" style={{ background: props.currentProject?.color ?? "#9a9a9a" }} />
            <span className="bclaude__proj-name">{props.currentProject?.name ?? "Sans projet"}</span>
            <span style={{ marginLeft: "auto", color: "var(--fg-subtle)", fontSize: 11 }}>{projOpen ? "▾" : "▸"}</span>
            </>)}
          </button>
          {v3 && <V3FootMenu halted={shellStatus.halted} onHalt={halt} onHaltedKnown={shellStatus.setHalted} />}
          {v2 && <V2SettingsButton alerts={props.alertCount} active={props.activeNav === "settings"} onClick={() => { props.onSelectNav("settings"); setSideOpen(false); }} />}
          {projOpen && (
            <div className="bclaude__proj-menu" role="menu">
              <button
                className={`bclaude__proj-mi ${!props.currentProject ? "bclaude__proj-mi--active" : ""}`}
                role="menuitem"
                onClick={() => { props.onClearProject(); setProjOpen(false); }}
              >
                <span className="bclaude__proj-dot" style={{ background: "#9a9a9a" }} />
                <span>Sans projet</span>
              </button>
              {props.projects.map((p) => (
                <button
                  key={p.id}
                  className={`bclaude__proj-mi ${props.currentProject?.id === p.id ? "bclaude__proj-mi--active" : ""}`}
                  role="menuitem"
                  onClick={() => { props.onSwitchProject(p); setProjOpen(false); }}
                  title={v3 ? undefined : p.root_path ?? ""}
                >
                  <span className="bclaude__proj-dot" style={{ background: p.color }} />
                  <span className="bclaude__proj-name">{p.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </aside>

      {/* ── Main ────────────────────────────────────────────────── */}
      {/* <main> et non <div> : sans landmark principal, un lecteur d'écran n'a
          aucun moyen de sauter la navigation (audit ticket unique, P2 #27). */}
      <main className={`bclaude__main${v2 && isChat && props.messages.length === 0 ? " v2-main--start" : ""}`}>
        {v2 ? (
          <V2Toolbar
            nav={props.activeNav}
            heading={{ conversationTitle: conversationTitle(props.conversations, props.conversationId), modeLabel: MODE_LABEL[props.mode], inboxTotal: shellStatus.inboxTotal, inboxOldestAt: shellStatus.inboxOldestAt, now: new Date() }}
            // v3 Simple : le coût seulement ; jetons et contexte en mode Expert.
            meta={!isChat ? null : v3 && !expert ? (props.sessionCost > 0 && <Money amount={props.sessionCost} estimated />) : props.tokenCount > 0 && <>{chatMeta(props.tokenCount, budget, historyChars, props.sessionCost, "")}<Money amount={props.sessionCost} estimated /></>}
            // En Simple, seul le coût est montré : l'alerte de contexte ne le colore pas.
            metaWarn={contexteTendu && !(v3 && !expert)}
            sideOpen={sideOpen}
            sysOpen={sysOpen}
            dark={dark}
            onMenu={() => setSideOpen((v) => !v)}
            onToggleSys={() => setSysOpen((v) => !v)}
            onToggleTheme={toggleTheme}
            onHaltChange={shellStatus.setHalted}
            relabel={v3 ? (h) => v3Heading(props.activeNav, h) : undefined}
            v3={v3 ? { expert } : undefined}
          />
        ) : (
        <header className="bclaude__top">
          <button
            className="bclaude__icon-btn bclaude__menu-btn"
            onClick={() => setSideOpen((v) => !v)}
            title="Menu"
            aria-label="Ouvrir le menu"
            aria-expanded={sideOpen}
          >
            <Menu size={18} />
          </button>
          <div className="bclaude__crumbs">
            <b>boby</b>
            <span>/</span>
            <span className="bclaude__crumb-proj" title={props.currentProject?.name ?? undefined}>
              {props.currentProject?.name ?? "sans projet"}
            </span>
            <span>/</span>
            <span className="bclaude__crumb-mode">{MODE_LABEL[props.mode] ?? props.mode}</span>
          </div>

          {/* Sous 480px le libellé et le badge ⌘K sont masqués en CSS : il ne
              reste que la loupe, d'où le aria-label (audit UI #19). */}
          <button
            className="bclaude__search"
            onClick={props.onOpenSearch}
            aria-label="Rechercher"
            title="Rechercher (⌘K)"
          >
            <Search size={14} />
            <span>Rechercher…</span>
            <kbd>⌘K</kbd>
          </button>

          <div className="bclaude__top-actions">
            <div className={`bclaude__stat${contexteTendu ? " bclaude__stat--warn" : ""}`}>
              <div className="bclaude__stat-k">
                tokens{budget > 0 ? ` · ${Math.round(remplissage * 100)}%` : ""}
              </div>
              <div className="bclaude__stat-v">{props.tokenCount.toLocaleString("fr-FR")}</div>
            </div>
            <div className="bclaude__stat">
              <div className="bclaude__stat-k">session</div>
              <div className="bclaude__stat-v"><Money amount={props.sessionCost} estimated /></div>
            </div>
            <AutonomyHaltButton />
            <button className="bclaude__icon-btn" onClick={() => setSysOpen((v) => !v)} title="Panneau système" aria-label={sysOpen ? "Masquer le panneau système" : "Afficher le panneau système"} aria-pressed={sysOpen}>
              <BarChart3 size={17} />
            </button>
            <button className="bclaude__icon-btn" onClick={toggleTheme} title="Thème clair/sombre" aria-label={dark ? "Passer en thème clair" : "Passer en thème sombre"}>
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
          </div>
        </header>
        )}

        {/* Le contexte se remplit : on le dit AVANT la troncature, avec la
            sortie de secours à portée de clic (#48, #49). */}
        {v3 && shellStatus.halted === true && <V3HaltBanner onResume={() => halt(false)} />}
        {v3 && <V3SpaceTabs activeNav={props.activeNav} showDay={props.showDay === true} showPacks={props.showPacks === true} expert={expert} onSelectNav={props.onSelectNav} />}
        {isChat && contexteTendu && props.onSummarizeRestart && (
          <div className="bclaude__ctx-warn" role="status">
            <span>
              Contexte rempli à {Math.round(remplissage * 100)} %. Au-delà, les
              tours les plus anciens sont condensés automatiquement.
            </span>
            <button className="btn btn--xs" onClick={props.onSummarizeRestart}>
              Résumer et repartir
            </button>
          </div>
        )}

        {isChat ? (
          <PixelAvatarsContext.Provider value={v2}>
            <div className="bclaude__scroll">
              <div className="bclaude__col">
                {props.messages.length === 0 ? (
                  v2 ? <h1 className="v2-start__h">Que voulez-vous faire ?</h1> : <HeroHome {...props} />
                ) : (
                  <>
                    {/* L'état vide est titré par le hero ; le fil ne l'était par
                        rien du tout (P2 #26). Le titre est déjà visible dans le
                        fil d'Ariane, d'où le rendu hors écran. */}
                    <h1 className="sr-only">{currentConvTitle}</h1>
                    {v2
                      ? <ThreadV2 connectors={props.connectors} messages={props.messages} onFork={props.onForkMessage} onRelaunch={props.onRelaunch} relaunchWith={relaunchWith} busy={props.generating} progress={props.roundProgress} />
                      : <ChatThread messages={props.messages} onFork={props.onForkMessage} />}
                  </>
                )}
              </div>
            </div>
            <div className="bclaude__dock">
              <div className="bclaude__dock-inner">
                {composer(false)}
              </div>
            </div>
          </PixelAvatarsContext.Provider>
        ) : (
          <>
          {/* Expert : la zone de saisie au-dessus de l'Accueil (pas au-dessus d'une page projet). Simple : sous « Confier un projet ». */}
          {expert && props.activeNav === "home" && !props.hideHomeAsk && <div className="v3-home-ask">{composer(true)}</div>}
          {v3 && !expert && props.activeNav === "home" && askEl && createPortal(<div className="v3-home-ask v3-home-ask--simple">{composer(true)}</div>, askEl)}
          <div className={`bclaude__panel-wrap${props.activeNav === "editor" || props.activeNav === "inbox" || props.activeNav === "bureau" ? " bclaude__panel-wrap--full" : (props.activeNav === "projects" || props.activeNav === "marketplace") ? " bclaude__panel-wrap--wide" : ""}`}><AskSlot.Provider value={setAskEl}>{props.legacyPanel}</AskSlot.Provider></div>
          </>
        )}

        {/* Région live PERMANENTE : une région insérée en même temps que son
            contenu n'est pas annoncée. Elle porte l'état de génération, muet
            jusque-là pour un lecteur d'écran (P2 #28). */}
        <div className="bclaude__live-status sr-only" role="status" aria-live="polite">
          {props.busy ? "Génération en cours." : ""}
        </div>
        {v2 && (
          <V2StatusBar
            health={{ wsConnected: props.wsConnected, halted: shellStatus.halted, degraded: shellStatus.degraded }}
            busy={props.generating === true}
            ready={okCount}
            total={total}
            budget={shellStatus.budget}
            dark={dark}
            onToggleTheme={toggleTheme}
            onCommands={props.onOpenSearch}
          />
        )}
      </main>

      {/* ── System panel (toggle) ──────────────────────────────── */}
      {sysOpen && (
        <>
        <button
          type="button"
          className="bclaude__sys-backdrop"
          aria-label="Fermer le panneau système"
          onClick={() => setSysOpen(false)}
        />
        <aside className="bclaude__sys" aria-label="État du système">
          <button
            type="button"
            className="bclaude__sys-close"
            aria-label="Fermer le panneau système"
            onClick={() => setSysOpen(false)}
          >
            <X size={17} />
          </button>
          <div className="bclaude__sys-sec">
            <div className="bclaude__sys-h"><span>Système</span><StatusDot ok={props.wsConnected} /></div>
            <div className="bclaude__ring-wrap">
              <Ring pct={health} />
              <div>
                <div className="bclaude__ring-num">{Math.round(health * 100)}<span style={{ fontSize: 18, color: "var(--fg-subtle)" }}>%</span></div>
                <div className="bclaude__stat-k">santé</div>
              </div>
            </div>
            <dl style={{ marginTop: 16 }}>
              <div className="bclaude__kv"><dt>IA prêtes</dt><dd>{okCount} / {total}</dd></div>
              <div className="bclaude__kv"><dt>WebSocket</dt><dd style={{ color: props.wsConnected ? "var(--success)" : "var(--danger)" }}>{props.wsConnected ? "live" : "off"}</dd></div>
            </dl>
          </div>

          <div className="bclaude__sys-sec">
            <div className="bclaude__sys-h"><span>Activité</span><span className="mono" style={{ fontSize: 11, color: "var(--fg-subtle)" }}>{props.activityEvents.length}</span></div>
            {recent.length === 0 && <div className="bclaude__act bclaude__act--empty">Aucune activité — démarre une conversation.</div>}
            {recent.map((e) => (
              <div key={e.id} className="bclaude__act">
                <span style={{ color: "var(--fg-subtle)" }}>·</span>
                <span>{e.actor ? `${e.actor} — ` : ""}{e.text}</span>
              </div>
            ))}
          </div>

          <div className="bclaude__sys-sec" style={{ borderBottom: 0 }}>
            <div className="bclaude__sys-h">
              <span>Usage estimé 7j</span>
              <span className="serif" style={{ fontSize: 15 }} title={props.usageError ?? undefined}>
                {props.historicalCosts === null
                  ? props.usageError ? "Indisponible" : "Chargement…"
                  : <Money amount={usageCosts.reduce((a, b) => a + b, 0)} estimated />}
              </span>
            </div>
            <div className="bclaude__bars">
              {usageCosts.map((c, i) => (
                <div
                  key={i}
                  className={`bclaude__bar ${i === usageCosts.length - 1 ? "bclaude__bar--today" : ""}`}
                  style={{ height: `${Math.max(4, (c / maxCost) * 100)}%` }}
                />
              ))}
            </div>
            <button
              type="button"
              className="bclaude__budget"
              onClick={props.onSetBudget}
              aria-label="Modifier le budget quotidien"
            >
              <span>Budget quotidien</span>
              <strong>{props.dailyBudget > 0 ? formatUsd(props.dailyBudget) : "Sans plafond"}</strong>
            </button>
          </div>
        </aside>
        </>
      )}

      {/* Simple : le terminal est masqué, jamais démonté (le démonter fermerait sa session et la commande en cours). */}
      {v3 ? <div style={{ display: terminal ? "contents" : "none" }}>{props.terminalSlot}</div> : props.terminalSlot}
      {props.overlaySlot}
      {v3 && <ConfirmHost />}
      {props.alertsSlot}
    </div>
  );
}

/**
 * Anneau de progression. `pathLength={100}` normalise la longueur du tracé :
 * plus de circonférence à calculer, et l'arc se lit directement en pourcents.
 * On anime `stroke-dashoffset` (une seule valeur numérique) et non
 * `stroke-dasharray` (une liste) — l'anneau restait vide à 100 % (audit UI
 * 2026-08-10, P3 #22).
 */
function Ring({ pct }: { pct: number }): React.ReactElement {
  const clamped = Number.isFinite(pct) ? Math.max(0, Math.min(1, pct)) : 0;
  return (
    <svg
      viewBox="0 0 64 64"
      width="56"
      height="56"
      style={{ transform: "rotate(-90deg)", flex: "none" }}
      role="img"
      aria-label={`Santé ${Math.round(clamped * 100)} %`}
    >
      <circle cx="32" cy="32" r="26" fill="none" stroke="var(--surface-3)" strokeWidth="5" />
      <circle
        cx="32"
        cy="32"
        r="26"
        fill="none"
        stroke="var(--primary)"
        strokeWidth="5"
        // À 0 %, un cap arrondi dessinerait un point sur un anneau vide.
        strokeLinecap={clamped === 0 ? "butt" : "round"}
        pathLength={100}
        strokeDasharray="100"
        strokeDashoffset={100 - clamped * 100}
        style={{ transition: "stroke-dashoffset 600ms var(--ease)" }}
      />
    </svg>
  );
}

function HeroHome(props: ClaudeShellProps): React.ReactElement {
  // C4 : afficher TOUS les agents du conseil (le cap à 6 cachait le 7e et
  // rendait incohérent le compteur « N/total » et les Réglages).
  const agents = props.connectors;
  const selectable = selectableConnectorIds(agents);
  return (
    <div>
      <div className="stagger d1" style={{ marginBottom: 8 }}>
        <h1 className="bclaude__hero-h">boby<span className="dot">.</span></h1>
        <p className="bclaude__hero-sub">centre de commande</p>
        <p className="bclaude__hero-p">
          Pilote tes agents depuis un seul cockpit. Choisis des participants, un mode, et lance le conseil.
        </p>
      </div>

      <section className="bclaude__section stagger d2">
        <h2 className="bclaude__section-h">Mode de session</h2>
        <div className="bclaude__cards bclaude__cards--modes">
          {MODES.map((m) => {
            const info = MODE_INFO[m];
            const Icon = MODE_ICON[m];
            const active = props.mode === m;
            return (
              <button key={m} className={`bclaude__card ${active ? "bclaude__card--active" : ""}`} onClick={() => props.onSwitchMode(m)}>
                <div className="bclaude__card-ic"><Icon size={18} /></div>
                <div className="bclaude__card-t">{info.label}</div>
                <div className="bclaude__card-d">{info.desc}</div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="bclaude__section stagger d3">
        <h2 className="bclaude__section-h">
          Agents
          <span className="mono" style={{ fontSize: 10, color: "var(--fg-subtle)" }}>
            {selectable.length} disponibles · {props.selected.filter((id) => selectable.includes(id)).length} sélectionnés
          </span>
        </h2>
        <div className="bclaude__cards bclaude__cards--agents">
          {agents.map((a) => {
            const active = props.selected.includes(a.id);
            const available = isConnectorSelectable(a);
            return (
              <button key={a.id} className={`bclaude__card ${active ? "bclaude__card--active" : ""}`} onClick={() => props.onToggle(a.id)} disabled={!available} aria-disabled={!available} style={{ opacity: available ? 1 : 0.55 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                  <span className="bclaude__chip-emoji mono" style={{ fontSize: 11, fontWeight: 600 }}>{a.displayName.slice(0, 2).toUpperCase()}</span>
                  <span className="bclaude__card-t" style={{ fontSize: 15 }}>{a.displayName}</span>
                  <span style={{ marginLeft: "auto" }}><StatusDot ok={a.health ? a.health.ok : null} /></span>
                </div>
                <div className="bclaude__card-d" style={{ marginTop: 0 }}>{a.health?.detail ?? a.kind}</div>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}


/**
 * Menu ⋯ d'une conversation (audit ticket unique 2026-08-10, P1 #21).
 *
 * Il n'existait AUCUN moyen de renommer une conversation : pas de menu
 * contextuel, pas d'action au survol, et le double-clic se contentait de
 * l'ouvrir. Le renommage se fait en place (input), l'archivage est confirmé.
 *
 * Pas de suppression définitive : elle serait irréversible et aucune route ne
 * l'expose. L'archivage sort la conversation de la liste sans rien détruire.
 */
function ConvMenu(props: {
  conv: Conversation;
  onRename?: (id: string, title: string) => void;
  onArchive?: (id: string) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.conv.title);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);

  // Un clic ailleurs referme le menu — sinon il reste ouvert en permanence
  // dès qu'on navigue. Échap aussi, en rendant le focus au bouton.
  useEffect(() => {
    if (!open) return;
    const close = (): void => setOpen(false);
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      setOpen(false);
      btn.current!.focus();
    };
    window.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (editing) {
    const commit = (): void => {
      const t = draft.trim();
      // Le serveur borne à 1-200 caractères ; un titre vide est ignoré plutôt
      // que rejeté en 400.
      if (t.length > 0 && t !== props.conv.title) props.onRename?.(props.conv.id, t.slice(0, 200));
      setEditing(false);
    };
    return (
      <input
        className="bclaude__conv-rename"
        aria-label="Nouveau titre de la conversation"
        value={draft}
        autoFocus
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") { setDraft(props.conv.title); setEditing(false); }
        }}
      />
    );
  }

  return (
    <div className="bclaude__conv-menu">
      <button
        ref={btn}
        className="bclaude__conv-menu-btn"
        aria-label={`Actions sur « ${props.conv.title} »`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
      >
        <MoreHorizontal size={15} aria-hidden="true" />
      </button>
      {open && (
        <div className="bclaude__conv-menu-pop" role="menu">
          {props.onRename && (
            <button
              role="menuitem"
              onClick={(e) => { e.stopPropagation(); setDraft(props.conv.title); setEditing(true); setOpen(false); }}
            >
              Renommer
            </button>
          )}
          {props.onArchive && (
            <button
              role="menuitem"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmArchive(true);
              }}
            >
              {/* Action destructive : icône ET libellé (P3 #47). */}
              <Archive size={13} aria-hidden="true" /> Archiver
            </button>
          )}
          {confirmArchive && (
            <div className="bclaude__conv-confirm" role="group" aria-label={`Confirmer l'archivage de ${props.conv.title}`}>
              <span>Retirer de la liste ?</span>
              <button onClick={(e) => { e.stopPropagation(); props.onArchive?.(props.conv.id); setConfirmArchive(false); setOpen(false); }}>Confirmer</button>
              <button onClick={(e) => { e.stopPropagation(); setConfirmArchive(false); }}>Annuler</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
