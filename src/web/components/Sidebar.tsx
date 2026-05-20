import { useMemo, useState, useEffect, useRef } from "react";
import type { ConversationPreview } from "../lib/api.ts";
import type { Project } from "./ProjectSelector.tsx";

interface Props {
  collapsed: boolean;
  onToggleCollapsed: () => void;
  conversations: ConversationPreview[];
  currentConversationId: string | null;
  currentProject: Project | null;
  loading: boolean;
  dashboardActive: boolean;
  onShowDashboard: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

interface Group {
  label: string;
  items: ConversationPreview[];
}

function relativeTime(iso: string | null): string {
  if (!iso) return "";
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "";
  const diff = Date.now() - ts;
  const m = Math.round(diff / 60_000);
  if (m < 1) return "à l'instant";
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  if (d < 7) return `il y a ${d} j`;
  return new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "short" });
}

function groupByDate(convs: ConversationPreview[]): Group[] {
  // Regroupe par fraîcheur d'`updated_at` : aujourd'hui / hier / 7 jours /
  // 30 jours / plus ancien. Conserve l'ordre tri d'entrée (updated_at desc).
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dayMs = 24 * 60 * 60 * 1000;
  const buckets: Record<string, ConversationPreview[]> = {
    today: [], yesterday: [], week: [], month: [], older: [],
  };
  for (const c of convs) {
    const t = new Date(c.updated_at).getTime();
    if (t >= startOfDay) buckets.today.push(c);
    else if (t >= startOfDay - dayMs) buckets.yesterday.push(c);
    else if (t >= startOfDay - 7 * dayMs) buckets.week.push(c);
    else if (t >= startOfDay - 30 * dayMs) buckets.month.push(c);
    else buckets.older.push(c);
  }
  const out: Group[] = [];
  if (buckets.today.length) out.push({ label: "Aujourd'hui", items: buckets.today });
  if (buckets.yesterday.length) out.push({ label: "Hier", items: buckets.yesterday });
  if (buckets.week.length) out.push({ label: "7 derniers jours", items: buckets.week });
  if (buckets.month.length) out.push({ label: "30 derniers jours", items: buckets.month });
  if (buckets.older.length) out.push({ label: "Plus ancien", items: buckets.older });
  return out;
}

function ConvRow({
  conv,
  active,
  onSelect,
  onRename,
  onDelete,
}: {
  conv: ConversationPreview;
  active: boolean;
  onSelect: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
}): React.ReactElement {
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(conv.title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const commit = (): void => {
    const t = draft.trim();
    if (t && t !== conv.title) onRename(t);
    setEditing(false);
  };

  const preview = conv.last_message_preview?.replace(/\s+/g, " ").trim() || "";
  const subtitle = preview ? preview.slice(0, 80) : "Conversation vide";

  return (
    <div
      className={`conv-row ${active ? "conv-row--active" : ""}`}
      onClick={() => !editing && onSelect()}
    >
      <div className="conv-row__main">
        {editing ? (
          <input
            ref={inputRef}
            className="conv-row__input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); commit(); }
              else if (e.key === "Escape") { setDraft(conv.title); setEditing(false); }
            }}
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div className="conv-row__title" title={conv.title}>{conv.title}</div>
        )}
        <div className="conv-row__sub">
          <span className="conv-row__preview">{subtitle}</span>
          <span className="conv-row__time">{relativeTime(conv.updated_at)}</span>
        </div>
      </div>
      <button
        className="conv-row__menu-btn"
        title="Actions"
        onClick={(e) => { e.stopPropagation(); setMenuOpen((o) => !o); }}
      >
        ⋯
      </button>
      {menuOpen && (
        <>
          {/* Backdrop pour fermer le menu en cliquant ailleurs */}
          <div className="conv-row__menu-backdrop" onClick={(e) => { e.stopPropagation(); setMenuOpen(false); }} />
          <div className="conv-row__menu" onClick={(e) => e.stopPropagation()}>
            <button
              className="conv-row__menu-item"
              onClick={() => { setMenuOpen(false); setDraft(conv.title); setEditing(true); }}
            >
              ✎ Renommer
            </button>
            <button
              className="conv-row__menu-item conv-row__menu-item--danger"
              onClick={() => {
                setMenuOpen(false);
                if (confirm(`Supprimer définitivement « ${conv.title} » ?\nLes messages seront perdus.`)) {
                  onDelete();
                }
              }}
            >
              🗑 Supprimer
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export function Sidebar(props: Props): React.ReactElement {
  const groups = useMemo(() => groupByDate(props.conversations), [props.conversations]);

  if (props.collapsed) {
    return (
      <aside className="sidebar sidebar--collapsed">
        <button
          className="sidebar__toggle"
          onClick={props.onToggleCollapsed}
          title="Déplier la sidebar (⌘B)"
        >
          ☰
        </button>
        <button
          className={`sidebar__icon-btn ${props.dashboardActive ? "sidebar__icon-btn--active" : ""}`}
          onClick={props.onShowDashboard}
          title="Tableau de bord"
        >
          ▦
        </button>
        <button
          className="sidebar__new sidebar__new--collapsed"
          onClick={props.onNew}
          title="Nouvelle conversation (⌘⇧O)"
        >
          ＋
        </button>
      </aside>
    );
  }

  return (
    <aside className="sidebar">
      <header className="sidebar__head">
        <div className="sidebar__head-title">
          {props.currentProject ? (
            <>
              <span
                className="sidebar__proj-dot"
                style={{ background: props.currentProject.color || "#7c9cff" }}
              />
              <span className="sidebar__proj-name" title={props.currentProject.name}>
                {props.currentProject.name}
              </span>
            </>
          ) : (
            <span className="sidebar__proj-name sidebar__proj-name--muted">
              Toutes conversations
            </span>
          )}
        </div>
        <button
          className="sidebar__toggle"
          onClick={props.onToggleCollapsed}
          title="Replier la sidebar (⌘B)"
        >
          ⤺
        </button>
      </header>

      <button
        className={`sidebar__dash ${props.dashboardActive ? "sidebar__dash--active" : ""}`}
        onClick={props.onShowDashboard}
        title="Tableau de bord"
      >
        <span className="sidebar__dash-icon">▦</span>
        <span>Tableau de bord</span>
      </button>

      <button className="sidebar__new" onClick={props.onNew} title="⌘⇧O">
        <span className="sidebar__new-icon">＋</span>
        <span>Nouvelle conversation</span>
        <span className="sidebar__kbd">⌘⇧O</span>
      </button>

      <div className="sidebar__list">
        {props.loading && (
          <div className="sidebar__empty">Chargement…</div>
        )}
        {!props.loading && props.conversations.length === 0 && (
          <div className="sidebar__empty">
            {props.currentProject
              ? "Aucune conversation dans ce projet."
              : "Aucune conversation."}
            <br />
            <span className="sidebar__empty-hint">Clique « Nouvelle conversation » pour démarrer.</span>
          </div>
        )}
        {groups.map((g) => (
          <div className="conv-group" key={g.label}>
            <div className="conv-group__label">{g.label}</div>
            {g.items.map((c) => (
              <ConvRow
                key={c.id}
                conv={c}
                active={c.id === props.currentConversationId}
                onSelect={() => props.onSelect(c.id)}
                onRename={(t) => props.onRename(c.id, t)}
                onDelete={() => props.onDelete(c.id)}
              />
            ))}
          </div>
        ))}
      </div>
    </aside>
  );
}
