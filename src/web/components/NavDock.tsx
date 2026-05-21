interface Props {
  activeId: NavId;
  onSelect: (id: NavId) => void;
  unreadAlerts?: number;
}

export type NavId =
  | "projects"
  | "chats"
  | "analytics"
  | "workorders"
  | "settings";

const ITEMS: Array<{ id: NavId; icon: string; label: string }> = [
  { id: "projects", icon: "📁", label: "Projets" },
  { id: "chats", icon: "💬", label: "Chats" },
  { id: "analytics", icon: "📊", label: "Analytics" },
  { id: "workorders", icon: "📋", label: "Work Orders" },
  { id: "settings", icon: "⚙️", label: "Paramètres" },
];

export function NavDock({
  activeId,
  onSelect,
  unreadAlerts,
}: Props): React.ReactElement {
  return (
    <aside className="cc-navdock">
      <div className="cc-navdock__items">
        {ITEMS.map((it) => {
          const isActive = activeId === it.id;
          return (
            <button
              key={it.id}
              className={`cc-navdock__item ${isActive ? "cc-navdock__item--active" : ""}`}
              onClick={() => onSelect(it.id)}
              title={it.label}
            >
              <span className="cc-navdock__icon">{it.icon}</span>
              {it.id === "chats" && unreadAlerts && unreadAlerts > 0 ? (
                <span className="cc-navdock__badge">{unreadAlerts}</span>
              ) : null}
            </button>
          );
        })}
      </div>
    </aside>
  );
}
