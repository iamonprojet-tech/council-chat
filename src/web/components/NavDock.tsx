interface Props {
  activeId: NavId;
  onSelect: (id: NavId) => void;
  /** Nombre d'alertes système non vues (toast récents). Affiché sur Paramètres. */
  alertCount?: number;
}

export type NavId =
  | "projects"
  | "chats"
  | "proposals"
  | "agentic-runs"
  | "engine-runs"
  | "editor"
  | "marketplace"
  | "connectors"
  | "workorders"
  | "classroom"
  | "memory"
  | "routines"
  | "assistants"
  | "day"
  | "packs"
  /** Interface v2 : « À valider », le bloc homonyme de « Ma journée ». */
  | "inbox"
  /** Interface v2 : « Accueil », le tableau de bord. */
  | "home"
  /** Interface v2 : « Le bureau », vue de Travaux (spec 023). */
  | "bureau"
  | "settings";

const ITEMS: Array<{ id: NavId; icon: string; label: string }> = [
  { id: "chats", icon: "💬", label: "Chats" },
  { id: "editor", icon: "◫", label: "Studio" },
  { id: "projects", icon: "📁", label: "Projets" },
  { id: "proposals", icon: "🛎️", label: "Propositions" },
  { id: "agentic-runs", icon: "🤖", label: "Agentic Runs" },
  { id: "engine-runs", icon: "🏗️", label: "Missions" },
  { id: "marketplace", icon: "🛒", label: "Marketplace" },
  { id: "connectors", icon: "🔌", label: "Connecteurs" },
  { id: "workorders", icon: "📋", label: "Work Orders" },
  { id: "classroom", icon: "🎓", label: "Classroom" },
  { id: "memory", icon: "🧠", label: "Mémoire" },
  { id: "routines", icon: "⏰", label: "Routines" },
  { id: "settings", icon: "⚙️", label: "Paramètres" },
];

export function NavDock({
  activeId,
  onSelect,
  alertCount,
}: Props): React.ReactElement {
  return (
    <aside className="cc-navdock" aria-label="Navigation principale">
      <div className="cc-navdock__items">
        {ITEMS.map((it) => {
          const isActive = activeId === it.id;
          return (
            <button
              key={it.id}
              className={`cc-navdock__item ${isActive ? "cc-navdock__item--active" : ""}`}
              onClick={() => onSelect(it.id)}
              title={it.label}
              aria-label={it.label}
              aria-current={isActive ? "page" : undefined}
            >
              <span className="cc-navdock__icon">{it.icon}</span>
              {it.id === "settings" && alertCount && alertCount > 0 ? (
                <span className="cc-navdock__badge" title={`${alertCount} alerte(s) récente(s)`}>
                  {alertCount > 9 ? "9+" : alertCount}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </aside>
  );
}
