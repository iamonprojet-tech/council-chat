interface Props {
  activeId: NavId;
  onSelect: (id: NavId) => void;
  alertCount?: number;
}

// Le type conserve les anciennes destinations pour les liens enregistrés et la
// palette de commandes. La barre principale n'affiche que le parcours fiable.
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
  | "settings";

const ITEMS: Array<{ id: NavId; icon: string; label: string }> = [
  { id: "chats", icon: "💬", label: "Travail" },
  { id: "projects", icon: "📁", label: "Projet" },
  { id: "engine-runs", icon: "🏗️", label: "Missions" },
  { id: "editor", icon: "⌨️", label: "Code" },
  { id: "classroom", icon: "🎓", label: "Classe" },
  { id: "memory", icon: "🧠", label: "Mémoire" },
  { id: "settings", icon: "⚙️", label: "Réglages" },
];

export function NavDock({ activeId, onSelect, alertCount }: Props): React.ReactElement {
  return (
    <aside className="cc-navdock" aria-label="Navigation principale">
      <div className="cc-navdock__items">
        {ITEMS.map((item) => {
          const active = activeId === item.id;
          return (
            <button
              key={item.id}
              className={`cc-navdock__item ${active ? "cc-navdock__item--active" : ""}`}
              onClick={() => onSelect(item.id)}
              title={item.label}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
            >
              <span className="cc-navdock__icon">{item.icon}</span>
              {item.id === "settings" && alertCount && alertCount > 0 ? (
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
