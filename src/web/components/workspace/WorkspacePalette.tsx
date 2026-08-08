import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  FolderKanban,
  Hammer,
  MessageSquare,
  Plus,
  Search,
  Settings,
} from "lucide-react";

import { MODE_LABEL } from "../../lib/modes.ts";
import type { Conversation, Mode, Project } from "../../lib/types.ts";

const WORKSPACE_MODES: readonly Mode[] = [
  "direct",
  "discussion",
  "projet",
  "boby",
];

type ItemKind = "conversation" | "project" | "mode" | "action";

interface PaletteItem {
  id: string;
  kind: ItemKind;
  label: string;
  hint?: string;
  icon: ReactNode;
  run: () => void | Promise<void>;
}

interface WorkspacePaletteProps {
  open: boolean;
  projects: Project[];
  conversations: Conversation[];
  mode: Mode;
  onClose: () => void;
  onSelectConversation: (id: string) => void | Promise<void>;
  onSwitchProject: (project: Project) => void | Promise<void>;
  onSwitchMode: (mode: Mode) => void;
  onNewConversation: () => void | Promise<void>;
  onOpenExecutions: () => void;
  onOpenSettings: () => void;
}

function matches(query: string, value: string): boolean {
  return value.toLocaleLowerCase("fr-FR").includes(query.toLocaleLowerCase("fr-FR"));
}

export function WorkspacePalette(
  props: WorkspacePaletteProps,
): React.ReactElement | null {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!props.open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActiveIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      try {
        previousFocusRef.current?.focus({ preventScroll: true });
      } catch {
        // L'élément d'origine a pu être démonté.
      }
    };
  }, [props.open]);

  const items = useMemo<PaletteItem[]>(() => {
    const normalized = query.trim();
    const result: PaletteItem[] = [];

    for (const conversation of props.conversations.slice(0, 30)) {
      if (normalized && !matches(normalized, conversation.title)) continue;
      result.push({
        id: `conversation:${conversation.id}`,
        kind: "conversation",
        label: conversation.title,
        hint: MODE_LABEL[conversation.mode] ?? conversation.mode,
        icon: <MessageSquare size={15} aria-hidden="true" />,
        run: () => props.onSelectConversation(conversation.id),
      });
    }

    for (const project of props.projects.slice(0, 20)) {
      if (normalized && !matches(normalized, project.name)) continue;
      result.push({
        id: `project:${project.id}`,
        kind: "project",
        label: project.name,
        hint: project.root_path ?? "Projet sans dossier associé",
        icon: <FolderKanban size={15} aria-hidden="true" />,
        run: () => props.onSwitchProject(project),
      });
    }

    for (const mode of WORKSPACE_MODES) {
      const label = `Mode ${MODE_LABEL[mode] ?? mode}`;
      if (normalized && !matches(normalized, label)) continue;
      result.push({
        id: `mode:${mode}`,
        kind: "mode",
        label,
        hint: props.mode === mode ? "actif" : "changer le type de mission",
        icon: <Search size={15} aria-hidden="true" />,
        run: () => props.onSwitchMode(mode),
      });
    }

    const actions: PaletteItem[] = [
      {
        id: "action:new",
        kind: "action",
        label: "Nouvelle mission",
        hint: "Créer une conversation dans le projet actif",
        icon: <Plus size={15} aria-hidden="true" />,
        run: props.onNewConversation,
      },
      {
        id: "action:executions",
        kind: "action",
        label: "Ouvrir les exécutions",
        hint: "Plans, approbations et livraisons",
        icon: <Hammer size={15} aria-hidden="true" />,
        run: props.onOpenExecutions,
      },
      {
        id: "action:settings",
        kind: "action",
        label: "Ouvrir les réglages",
        hint: "CLI, modèles locaux et dossiers autorisés",
        icon: <Settings size={15} aria-hidden="true" />,
        run: props.onOpenSettings,
      },
    ];

    for (const action of actions) {
      if (!normalized || matches(normalized, action.label) || matches(normalized, action.hint ?? "")) {
        result.push(action);
      }
    }

    return result;
  }, [
    props.conversations,
    props.mode,
    props.onNewConversation,
    props.onOpenExecutions,
    props.onOpenSettings,
    props.onSelectConversation,
    props.onSwitchMode,
    props.onSwitchProject,
    props.projects,
    query,
  ]);

  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    if (!props.open) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        props.onClose();
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((current) => items.length === 0 ? 0 : (current + 1) % items.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((current) => items.length === 0 ? 0 : (current - 1 + items.length) % items.length);
      } else if (event.key === "Enter") {
        const item = items[activeIndex];
        if (!item) return;
        event.preventDefault();
        void Promise.resolve(item.run()).finally(props.onClose);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [activeIndex, items, props.onClose, props.open]);

  if (!props.open) return null;

  return (
    <div
      className="cc-palette-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Rechercher dans Boby Workspace"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div className="cc-palette">
        <div className="cc-palette-input-wrap">
          <Search className="cc-palette-input-icon" size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            className="cc-palette-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="Mission, projet, mode ou action…"
            spellCheck={false}
          />
          <kbd>Esc</kbd>
        </div>

        <div className="cc-palette-list" role="listbox">
          {items.map((item, index) => (
            <button
              key={item.id}
              type="button"
              className={`cc-palette-item ${index === activeIndex ? "cc-palette-item--active" : ""}`}
              role="option"
              aria-selected={index === activeIndex}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => void Promise.resolve(item.run()).finally(props.onClose)}
            >
              <span className="cc-palette-item-icon">{item.icon}</span>
              <span className="cc-palette-item-label">{item.label}</span>
              {item.hint && <span className="cc-palette-item-hint">{item.hint}</span>}
            </button>
          ))}
          {items.length === 0 && (
            <div className="cc-palette-empty">Aucun résultat.</div>
          )}
        </div>
      </div>
    </div>
  );
}
