// Shell principal de Boby Workspace.
//
// Le nom historique ClaudeShell est conservé pour ne pas casser App.tsx, mais
// l'interface est désormais un workspace fournisseur-agnostique : missions,
// projets, exécutions, code, salle de classe, mémoire et réglages.
import {
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  BarChart3,
  Bot,
  Brain,
  FileCode,
  FolderKanban,
  GraduationCap,
  Hammer,
  Menu,
  MessageSquare,
  Moon,
  Plus,
  RefreshCcw,
  Scale,
  Search,
  Settings,
  Sun,
  type LucideProps,
} from "lucide-react";

import type { ActivityEvent } from "../ActivityFeed.tsx";
import { ChatThread } from "../ChatThread.tsx";
import { Composer } from "../Composer.tsx";
import type { NavId } from "../NavDock.tsx";
import { MODE_INFO, MODE_LABEL } from "../../lib/modes.ts";
import type {
  ConnectorInfo,
  Conversation,
  Message,
  Mode,
  Project,
} from "../../lib/types.ts";
import {
  visibleWorkspaceConnectors,
  workspaceHealth,
} from "../../lib/workspace.ts";

type LucideIcon = ComponentType<LucideProps>;

const NAV_ITEMS: Array<{ id: NavId; icon: LucideIcon; label: string }> = [
  { id: "chats", icon: MessageSquare, label: "Travail" },
  { id: "projects", icon: FolderKanban, label: "Projets" },
  { id: "engine-runs", icon: Hammer, label: "Exécutions" },
  { id: "editor", icon: FileCode, label: "Code" },
  { id: "classroom", icon: GraduationCap, label: "Salle de classe" },
  { id: "memory", icon: Brain, label: "Mémoire" },
  { id: "settings", icon: Settings, label: "Réglages" },
];

/** Parcours utiles au quotidien. Les anciens modes restent lisibles en base. */
const WORKSPACE_MODES: readonly Mode[] = [
  "direct",
  "discussion",
  "projet",
  "boby",
];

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

export interface ClaudeShellProps {
  activeNav: NavId;
  onSelectNav: (id: NavId) => void;
  alertCount: number;
  conversations: Conversation[];
  conversationId: string | null;
  onSelectConversation: (id: string) => void;
  onCreateConversation: () => void;
  projects: Project[];
  currentProject: Project | null;
  onSwitchProject: (project: Project) => void;
  onClearProject: () => void;
  mode: Mode;
  onSwitchMode: (mode: Mode) => void;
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
  onSend: (text: string) => void;
  onMaxRounds: (rounds: number) => void;
  onStop: () => void;
  onSetContext: (path: string) => Promise<void>;
  onCommand: (command: string, args?: string) => void;
  tokenCount: number;
  /** Conservé pour compatibilité App ; non affiché en mode abonnements. */
  sessionCost: number;
  wsConnected: boolean;
  activityEvents: ActivityEvent[];
  /** Conservé pour compatibilité App ; non affiché en mode abonnements. */
  historicalCosts: number[];
  /** Conservé pour compatibilité App ; non affiché en mode abonnements. */
  dailyBudget: number;
  onOpenSearch: () => void;
  legacyPanel: ReactNode | null;
  /** Compatibilité migration : le terminal n'est plus monté dans le shell. */
  terminalSlot?: ReactNode;
  overlaySlot?: ReactNode;
  alertsSlot?: ReactNode;
}

interface ConversationGroup {
  label: string;
  items: Conversation[];
}

function groupConversations(conversations: readonly Conversation[]): ConversationGroup[] {
  const now = Date.now();
  const day = 86_400_000;
  const buckets: Record<string, Conversation[]> = {
    "Aujourd'hui": [],
    "Hier": [],
    "7 derniers jours": [],
    "Plus ancien": [],
  };

  for (const conversation of conversations) {
    const timestamp = new Date(
      conversation.updated_at || conversation.created_at,
    ).getTime();
    const age = now - timestamp;
    if (age < day) buckets["Aujourd'hui"].push(conversation);
    else if (age < 2 * day) buckets.Hier.push(conversation);
    else if (age < 7 * day) buckets["7 derniers jours"].push(conversation);
    else buckets["Plus ancien"].push(conversation);
  }

  return Object.entries(buckets)
    .filter(([, items]) => items.length > 0)
    .map(([label, items]) => ({ label, items }));
}

function StatusDot({ ok }: { ok: boolean | null }): React.ReactElement {
  const state = ok === null ? "idle" : ok ? "live" : "err";
  return <span className={`bclaude__dot bclaude__dot--${state}`} />;
}

export function ClaudeShell(props: ClaudeShellProps): React.ReactElement {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem("boby.claudeTheme") === "dark";
    } catch {
      return false;
    }
  });
  const [systemOpen, setSystemOpen] = useState<boolean>(() => {
    try {
      return localStorage.getItem("boby.claudeSys") === "1";
    } catch {
      return false;
    }
  });
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem("boby.claudeTheme", dark ? "dark" : "light");
    } catch {
      // Le thème reste valable pour la session si le stockage est indisponible.
    }
  }, [dark]);

  useEffect(() => {
    try {
      localStorage.setItem("boby.claudeSys", systemOpen ? "1" : "0");
    } catch {
      // Le panneau reste valable pour la session si le stockage est indisponible.
    }
  }, [systemOpen]);

  const projectConversations = useMemo(
    () => props.conversations.filter(
      (conversation) =>
        conversation.project_id === (props.currentProject?.id ?? null),
    ),
    [props.conversations, props.currentProject],
  );
  const conversationGroups = groupConversations(projectConversations);
  const agents = useMemo(
    () => visibleWorkspaceConnectors(props.connectors),
    [props.connectors],
  );
  const health = useMemo(
    () => workspaceHealth(props.connectors),
    [props.connectors],
  );
  const recentActivity = props.activityEvents.slice(-6).reverse();
  const isChat = props.activeNav === "chats" && props.legacyPanel === null;
  const rootClass = [
    "bclaude",
    dark ? "dark" : "",
    systemOpen ? "bclaude--sys" : "",
    sidebarOpen ? "bclaude--sideopen" : "",
  ].filter(Boolean).join(" ");

  return (
    <div className={rootClass}>
      <button
        className="bclaude__side-backdrop"
        aria-label="Fermer le menu"
        tabIndex={sidebarOpen ? 0 : -1}
        onClick={() => setSidebarOpen(false)}
      />

      <aside className="bclaude__side">
        <div className="bclaude__brand">
          <span className="bclaude__logo">b</span>
          <span className="bclaude__brand-name">Boby Workspace</span>
        </div>

        <button
          className="bclaude__newchat"
          onClick={props.onCreateConversation}
        >
          <Plus size={16} /> Nouvelle mission
        </button>

        <nav className="bclaude__nav" aria-label="Espace de travail">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = props.activeNav === item.id;
            return (
              <button
                key={item.id}
                className={`bclaude__nav-item ${active ? "bclaude__nav-item--active" : ""}`}
                onClick={() => {
                  props.onSelectNav(item.id);
                  setSidebarOpen(false);
                }}
                title={item.label}
                aria-current={active ? "page" : undefined}
              >
                <Icon size={16} />
                <span>{item.label}</span>
                {item.id === "settings" && props.alertCount > 0 && (
                  <span className="bclaude__nav-badge">
                    {props.alertCount > 9 ? "9+" : props.alertCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {props.activeNav === "chats" ? (
          <div className="bclaude__recents">
            {conversationGroups.length === 0 && (
              <div className="bclaude__empty-list">
                Aucune mission dans ce projet
              </div>
            )}
            {conversationGroups.map((group) => (
              <div key={group.label}>
                <div className="bclaude__group-label">{group.label}</div>
                {group.items.map((conversation) => (
                  <button
                    key={conversation.id}
                    className={`bclaude__conv ${props.conversationId === conversation.id ? "bclaude__conv--active" : ""}`}
                    onClick={() => {
                      props.onSelectConversation(conversation.id);
                      setSidebarOpen(false);
                    }}
                    title={conversation.title}
                  >
                    <div className="bclaude__conv-title">
                      {conversation.title}
                    </div>
                    <div className="bclaude__conv-meta">
                      <span className="mono">
                        {MODE_LABEL[conversation.mode] ?? conversation.mode}
                      </span>
                      <span
                        className="mono"
                        style={{ color: "var(--fg-subtle)" }}
                      >
                        {new Date(conversation.created_at).toLocaleTimeString(
                          "fr-FR",
                          { hour: "2-digit", minute: "2-digit" },
                        )}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ))}
          </div>
        ) : (
          <div className="bclaude__recents" />
        )}

        <div className="bclaude__side-foot">
          <button
            className="bclaude__proj"
            onClick={() => setProjectMenuOpen((open) => !open)}
            title="Changer de projet"
            aria-haspopup="menu"
            aria-expanded={projectMenuOpen}
          >
            <span
              className="bclaude__proj-dot"
              style={{
                background: props.currentProject?.color ?? "#9a9a9a",
              }}
            />
            <span className="bclaude__proj-name">
              {props.currentProject?.name ?? "Sans projet"}
            </span>
            <span
              style={{
                marginLeft: "auto",
                color: "var(--fg-subtle)",
                fontSize: 11,
              }}
            >
              {projectMenuOpen ? "▾" : "▸"}
            </span>
          </button>

          {projectMenuOpen && (
            <div className="bclaude__proj-menu" role="menu">
              <button
                className={`bclaude__proj-mi ${!props.currentProject ? "bclaude__proj-mi--active" : ""}`}
                role="menuitem"
                onClick={() => {
                  props.onClearProject();
                  setProjectMenuOpen(false);
                }}
              >
                <span
                  className="bclaude__proj-dot"
                  style={{ background: "#9a9a9a" }}
                />
                <span>Sans projet</span>
              </button>
              {props.projects.map((project) => (
                <button
                  key={project.id}
                  className={`bclaude__proj-mi ${props.currentProject?.id === project.id ? "bclaude__proj-mi--active" : ""}`}
                  role="menuitem"
                  onClick={() => {
                    props.onSwitchProject(project);
                    setProjectMenuOpen(false);
                  }}
                  title={project.root_path ?? ""}
                >
                  <span
                    className="bclaude__proj-dot"
                    style={{ background: project.color }}
                  />
                  <span className="bclaude__proj-name">{project.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </aside>

      <div className="bclaude__main">
        <header className="bclaude__top">
          <button
            className="bclaude__icon-btn bclaude__menu-btn"
            onClick={() => setSidebarOpen((open) => !open)}
            title="Menu"
            aria-label="Ouvrir le menu"
            aria-expanded={sidebarOpen}
          >
            <Menu size={18} />
          </button>

          <div className="bclaude__crumbs">
            <b>Boby</b>
            <span>/</span>
            <span
              className="bclaude__crumb-proj"
              title={props.currentProject?.name ?? undefined}
            >
              {props.currentProject?.name ?? "sans projet"}
            </span>
            <span>/</span>
            <span className="bclaude__crumb-mode">
              {MODE_LABEL[props.mode] ?? props.mode}
            </span>
          </div>

          <button
            className="bclaude__search"
            onClick={props.onOpenSearch}
          >
            <Search size={14} />
            <span>Rechercher dans le workspace…</span>
            <kbd>⌘K</kbd>
          </button>

          <div className="bclaude__top-actions">
            <div className="bclaude__stat">
              <div className="bclaude__stat-k">conversation</div>
              <div className="bclaude__stat-v">
                {props.tokenCount.toLocaleString("fr-FR")}
              </div>
            </div>
            <div className="bclaude__stat">
              <div className="bclaude__stat-k">IA vérifiées</div>
              <div className="bclaude__stat-v">
                {health.healthy}/{health.checked || health.visible}
              </div>
            </div>
            <button
              className="bclaude__icon-btn"
              onClick={() => setSystemOpen((open) => !open)}
              title="État du workspace"
              aria-label="Afficher l'état du workspace"
              aria-pressed={systemOpen}
            >
              <BarChart3 size={17} />
            </button>
            <button
              className="bclaude__icon-btn"
              onClick={() => setDark((enabled) => !enabled)}
              title="Thème clair/sombre"
              aria-label={dark
                ? "Passer en thème clair"
                : "Passer en thème sombre"}
            >
              {dark ? <Sun size={17} /> : <Moon size={17} />}
            </button>
          </div>
        </header>

        {isChat ? (
          <>
            <div className="bclaude__scroll">
              <div className="bclaude__col">
                {props.messages.length === 0 ? (
                  <HeroHome {...props} />
                ) : (
                  <ChatThread messages={props.messages} />
                )}
              </div>
            </div>
            <div className="bclaude__dock">
              <div className="bclaude__dock-inner">
                <Composer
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
                  onJudge={props.onJudge}
                  onSend={props.onSend}
                  onMaxRounds={props.onMaxRounds}
                  onStop={props.onStop}
                  onSetContext={props.onSetContext}
                  onCommand={props.onCommand}
                />
              </div>
            </div>
          </>
        ) : (
          <div
            className={`bclaude__panel-wrap${props.activeNav === "editor" ? " bclaude__panel-wrap--full" : props.activeNav === "projects" ? " bclaude__panel-wrap--wide" : ""}`}
          >
            {props.legacyPanel}
          </div>
        )}
      </div>

      {systemOpen && (
        <aside className="bclaude__sys">
          <div className="bclaude__sys-sec">
            <div className="bclaude__sys-h">
              <span>Workspace</span>
              <StatusDot ok={props.wsConnected} />
            </div>
            <div className="bclaude__ring-wrap">
              <Ring pct={health.ratio} />
              <div>
                <div className="bclaude__ring-num">
                  {Math.round(health.ratio * 100)}
                  <span
                    style={{ fontSize: 18, color: "var(--fg-subtle)" }}
                  >
                    %
                  </span>
                </div>
                <div className="bclaude__stat-k">des IA sondées</div>
              </div>
            </div>
            <dl style={{ marginTop: 16 }}>
              <div className="bclaude__kv">
                <dt>IA visibles</dt><dd>{health.visible}</dd>
              </div>
              <div className="bclaude__kv">
                <dt>Prêtes</dt><dd>{health.healthy}</dd>
              </div>
              <div className="bclaude__kv">
                <dt>À vérifier</dt><dd>{health.pending}</dd>
              </div>
              <div className="bclaude__kv">
                <dt>Indisponibles</dt><dd>{health.unavailable}</dd>
              </div>
              <div className="bclaude__kv">
                <dt>Transport</dt>
                <dd
                  style={{
                    color: props.wsConnected
                      ? "var(--success)"
                      : "var(--danger)",
                  }}
                >
                  {props.wsConnected ? "connecté" : "hors ligne"}
                </dd>
              </div>
              <div className="bclaude__kv">
                <dt>Fournisseurs API payants</dt><dd>non chargés</dd>
              </div>
            </dl>
          </div>

          <div className="bclaude__sys-sec">
            <div className="bclaude__sys-h">
              <span>Activité</span>
              <span
                className="mono"
                style={{ fontSize: 11, color: "var(--fg-subtle)" }}
              >
                {props.activityEvents.length}
              </span>
            </div>
            {recentActivity.length === 0 && (
              <div className="bclaude__act bclaude__act--empty">
                Aucune activité — lance une mission.
              </div>
            )}
            {recentActivity.map((event) => (
              <div key={event.id} className="bclaude__act">
                <span style={{ color: "var(--fg-subtle)" }}>·</span>
                <span>
                  {event.actor ? `${event.actor} — ` : ""}
                  {event.text}
                </span>
              </div>
            ))}
          </div>

          <div
            className="bclaude__sys-sec"
            style={{ borderBottom: 0 }}
          >
            <div className="bclaude__sys-h">
              <span>Context OS</span><Brain size={15} />
            </div>
            <dl>
              <div className="bclaude__kv">
                <dt>Messages chargés</dt><dd>{props.messages.length}</dd>
              </div>
              <div className="bclaude__kv">
                <dt>Historique envoyé</dt><dd>borné</dd>
              </div>
              <div className="bclaude__kv">
                <dt>Sources brutes</dt><dd>conservées</dd>
              </div>
              <div className="bclaude__kv">
                <dt>Mémoire projet</dt><dd>disponible</dd>
              </div>
            </dl>
          </div>
        </aside>
      )}

      {props.overlaySlot}
      {props.alertsSlot}
    </div>
  );
}

function Ring({ pct }: { pct: number }): React.ReactElement {
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg
      viewBox="0 0 64 64"
      width="56"
      height="56"
      style={{ transform: "rotate(-90deg)", flex: "none" }}
    >
      <circle
        cx="32"
        cy="32"
        r={radius}
        fill="none"
        stroke="var(--surface-3)"
        strokeWidth="5"
      />
      <circle
        cx="32"
        cy="32"
        r={radius}
        fill="none"
        stroke="var(--primary)"
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray={`${pct * circumference} ${circumference}`}
        style={{ transition: "stroke-dasharray 600ms var(--ease)" }}
      />
    </svg>
  );
}

function HeroHome(props: ClaudeShellProps): React.ReactElement {
  const agents = visibleWorkspaceConnectors(props.connectors);
  return (
    <div>
      <div className="stagger d1" style={{ marginBottom: 8 }}>
        <h1 className="bclaude__hero-h">
          Boby Workspace<span className="dot">.</span>
        </h1>
        <p className="bclaude__hero-sub">atelier multi-IA privé</p>
        <p className="bclaude__hero-p">
          Un seul espace pour discuter, planifier, coder, vérifier, apprendre
          et conserver les décisions du projet.
        </p>
      </div>

      <section className="bclaude__section stagger d2">
        <h2 className="bclaude__section-h">Type de mission</h2>
        <div className="bclaude__cards bclaude__cards--modes">
          {WORKSPACE_MODES.map((mode) => {
            const info = MODE_INFO[mode];
            const Icon = MODE_ICON[mode];
            const active = props.mode === mode;
            return (
              <button
                key={mode}
                className={`bclaude__card ${active ? "bclaude__card--active" : ""}`}
                onClick={() => props.onSwitchMode(mode)}
              >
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
          IA du workspace
          <span
            className="mono"
            style={{ fontSize: 10, color: "var(--fg-subtle)" }}
          >
            {props.selected.filter((id) => agents.some((agent) => agent.id === id)).length}
            /{agents.length}
          </span>
        </h2>
        <div className="bclaude__cards bclaude__cards--agents">
          {agents.map((agent) => {
            const active = props.selected.includes(agent.id);
            const available = agent.health?.ok !== false;
            return (
              <button
                key={agent.id}
                className={`bclaude__card ${active ? "bclaude__card--active" : ""}`}
                onClick={() => props.onToggle(agent.id)}
                disabled={!available}
                style={{ opacity: available ? 1 : 0.55 }}
                title={agent.health?.detail ?? `${agent.kind} · état non vérifié`}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    marginBottom: 8,
                  }}
                >
                  <span
                    className="bclaude__chip-emoji mono"
                    style={{ fontSize: 11, fontWeight: 600 }}
                  >
                    {agent.displayName.slice(0, 2).toUpperCase()}
                  </span>
                  <span
                    className="bclaude__card-t"
                    style={{ fontSize: 15 }}
                  >
                    {agent.displayName}
                  </span>
                  <span style={{ marginLeft: "auto" }}>
                    <StatusDot ok={agent.health ? agent.health.ok : null} />
                  </span>
                </div>
                <div className="bclaude__card-d" style={{ marginTop: 0 }}>
                  {agent.health?.detail ?? `${agent.kind} · état non vérifié`}
                </div>
              </button>
            );
          })}
          {agents.length === 0 && (
            <div className="bclaude__empty-list">
              Aucun agent visible. Vérifie les CLI dans Réglages.
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
