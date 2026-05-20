import { useEffect, useMemo, useRef, useState } from "react";
import type { ConversationPreview } from "../lib/api.ts";
import type { Project } from "./ProjectSelector.tsx";

export type CommandAction =
  | { kind: "conversation"; id: string; title: string }
  | { kind: "project"; project: Project }
  | { kind: "mode"; mode: "direct" | "group" | "debate" | "discussion" }
  | { kind: "command"; id: string; run: () => void };

interface Item {
  id: string;
  group: string;
  label: string;
  hint?: string;
  action: CommandAction;
}

interface Props {
  open: boolean;
  onClose: () => void;
  conversations: ConversationPreview[];
  projects: Project[];
  currentProject: Project | null;
  currentMode: string;
  onSelectConversation: (id: string) => void;
  onSwitchProject: (p: Project) => void;
  onSwitchMode: (m: "direct" | "group" | "debate" | "discussion") => void;
  onNewConversation: () => void;
  onShowDashboard: () => void;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onOpenWorkOrder: () => void;
  onLogout: () => void;
}

const MODE_LABELS: Record<string, string> = {
  direct: "Mode direct (1 IA)",
  group: "Mode groupe (plusieurs IA en parallèle)",
  debate: "Mode débat (3 rounds + juge)",
  discussion: "Mode discussion (salon dynamique)",
};

function matches(item: Item, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const hay = (item.label + " " + (item.hint ?? "") + " " + item.group).toLowerCase();
  if (hay.includes(needle)) return true;
  // Subsequence match: chaque char de needle apparaît dans hay dans l'ordre.
  let i = 0;
  for (const c of hay) {
    if (c === needle[i]) i++;
    if (i === needle.length) return true;
  }
  return false;
}

export function CommandPalette(props: Props): React.ReactElement | null {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const items: Item[] = useMemo(() => {
    if (!props.open) return [];
    const out: Item[] = [];

    // 1. Commandes (toujours en premier sans query)
    const cmds: { id: string; label: string; hint?: string; run: () => void }[] = [
      { id: "new", label: "Nouvelle conversation", hint: "⌘⇧O", run: props.onNewConversation },
      { id: "dashboard", label: "Tableau de bord", hint: "⌘J", run: props.onShowDashboard },
      { id: "sidebar", label: "Replier / déplier la sidebar", hint: "⌘B", run: props.onToggleSidebar },
      { id: "workorder", label: "Ouvrir le panneau Work Order", run: props.onOpenWorkOrder },
      { id: "settings", label: "Ouvrir les paramètres", run: props.onOpenSettings },
      { id: "logout", label: "Se déconnecter", run: props.onLogout },
    ];
    for (const c of cmds) {
      out.push({
        id: "cmd:" + c.id, group: "Commandes",
        label: c.label, hint: c.hint,
        action: { kind: "command", id: c.id, run: c.run },
      });
    }

    // 2. Modes
    for (const m of ["direct", "group", "debate", "discussion"] as const) {
      if (m === props.currentMode) continue;
      out.push({
        id: "mode:" + m, group: "Modes",
        label: MODE_LABELS[m],
        action: { kind: "mode", mode: m },
      });
    }

    // 3. Projets (hors courant)
    for (const p of props.projects) {
      if (p.id === props.currentProject?.id) continue;
      out.push({
        id: "proj:" + p.id, group: "Projets",
        label: `Basculer vers ${p.name}`,
        hint: p.root_path ?? undefined,
        action: { kind: "project", project: p },
      });
    }

    // 4. Conversations (limit 30 sans query, illimité avec query)
    const convs = props.conversations.slice(0, query ? 200 : 30);
    for (const c of convs) {
      const preview = c.last_message_preview?.replace(/\s+/g, " ").slice(0, 60);
      out.push({
        id: "conv:" + c.id, group: "Conversations",
        label: c.title,
        hint: preview ?? undefined,
        action: { kind: "conversation", id: c.id, title: c.title },
      });
    }

    return out;
  }, [
    props.open,
    props.conversations,
    props.projects,
    props.currentProject,
    props.currentMode,
    query,
    // callbacks intentionnellement omises : les valeurs ne changent
    // pas la liste, juste leur exécution
  ]);

  const filtered = useMemo(() => items.filter((it) => matches(it, query)), [items, query]);

  // Regroupement pour rendu (préserve l'ordre items)
  const grouped = useMemo(() => {
    const map = new Map<string, Item[]>();
    for (const it of filtered) {
      const arr = map.get(it.group) ?? [];
      arr.push(it);
      map.set(it.group, arr);
    }
    return Array.from(map.entries());
  }, [filtered]);

  // Reset cursor quand la liste change
  useEffect(() => { setCursor(0); }, [query, props.open]);

  // Focus input à l'ouverture
  useEffect(() => {
    if (props.open) {
      // Petit délai pour laisser le DOM se monter
      setTimeout(() => inputRef.current?.focus(), 0);
      setQuery("");
    }
  }, [props.open]);

  // Scroll cursor en vue
  useEffect(() => {
    const node = listRef.current?.querySelector(`[data-cursor="${cursor}"]`);
    if (node && node instanceof HTMLElement) {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [cursor]);

  if (!props.open) return null;

  const runItem = (it: Item): void => {
    props.onClose();
    // Décalage pour laisser onClose fermer la modale avant les actions
    // (évite un flash si l'action déclenche un nouveau focus).
    setTimeout(() => {
      switch (it.action.kind) {
        case "conversation": props.onSelectConversation(it.action.id); break;
        case "project": props.onSwitchProject(it.action.project); break;
        case "mode": props.onSwitchMode(it.action.mode); break;
        case "command": it.action.run(); break;
      }
    }, 0);
  };

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault(); props.onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault(); setCursor((c) => Math.min(c + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault(); setCursor((c) => Math.max(c - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const it = filtered[cursor];
      if (it) runItem(it);
    }
  };

  return (
    <div className="cmdk__backdrop" onClick={props.onClose}>
      <div className="cmdk" onClick={(e) => e.stopPropagation()}>
        <div className="cmdk__head">
          <span className="cmdk__icon">⌘K</span>
          <input
            ref={inputRef}
            className="cmdk__input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
            placeholder="Cherche une conv, un projet, une commande…"
            autoFocus
            spellCheck={false}
          />
          <span className="cmdk__hint">↑↓ naviguer · ⏎ exécuter · esc fermer</span>
        </div>
        <div className="cmdk__list" ref={listRef}>
          {filtered.length === 0 && (
            <div className="cmdk__empty">Aucun résultat pour « {query} ».</div>
          )}
          {grouped.map(([group, gItems]) => (
            <div className="cmdk__group" key={group}>
              <div className="cmdk__group-label">{group}</div>
              {gItems.map((it) => {
                const idx = filtered.indexOf(it);
                return (
                  <button
                    key={it.id}
                    data-cursor={idx}
                    className={`cmdk__item ${idx === cursor ? "cmdk__item--active" : ""}`}
                    onMouseEnter={() => setCursor(idx)}
                    onClick={() => runItem(it)}
                  >
                    <span className="cmdk__item-label">{it.label}</span>
                    {it.hint && <span className="cmdk__item-hint">{it.hint}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
