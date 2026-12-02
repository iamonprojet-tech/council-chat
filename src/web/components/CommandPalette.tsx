// CommandPalette — ⌘K palette, design ChatGPT/Linear/Raycast.
// Recherche fuzzy (substring) sur conversations, projets, modes, commandes.

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Conversation, Mode, Project } from "../lib/types.ts";
import { api } from "../lib/api.ts";
import { messageSearchHits } from "../lib/message_search.ts";
import type { SearchHit } from "../../server/message_search.ts";
import type { NavId } from "./NavDock.tsx";
import { SPACES } from "../lib/shell_v2.ts";
import { paletteActions, spaceLabel, v3Entries } from "../lib/shell_v3.ts";
import { useUIStore } from "../store/uiStore.ts";
import { MODE_INFO, MODES as SELECTOR_MODES } from "../lib/modes.ts";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  projects: Project[];
  conversations: Conversation[];
  currentProject: Project | null;
  mode: Mode;
  onSwitchProject: (p: Project) => Promise<void> | void;
  onSelectConversation: (id: string) => Promise<void> | void;
  onSwitchMode: (m: Mode) => void;
  onExecuteCommand: (cmd: string, args?: string) => Promise<void> | void;
  onToggleRightPanel: () => void;
  onToggleSettings: () => void;
  /** Interface v3 : « Tout arrêter » (arrêt d'urgence, avec confirmation). */
  onHaltAll?: () => void;
  navigation?: { here: NavId; expert: boolean; showPacks: boolean; showDay: boolean; select: (id: NavId) => void; newRequest: () => void; setExpert: (expert: boolean) => void };
}

type ItemKind = "conversation" | "project" | "mode" | "command";

interface PaletteItem {
  id: string;
  kind: ItemKind;
  icon: string;
  label: string;
  hint?: string;
  run: () => void | Promise<void>;
}

interface Section {
  title: string;
  items: PaletteItem[];
}

// Mêmes modes que le sélecteur (lib/modes.ts) : un mode retiré du sélecteur
// (Groupe, Boss) ne doit pas rester atteignable par la palette.
const MODES: { value: Mode; label: string; hint: string }[] = SELECTOR_MODES.map((m) => ({
  value: m,
  label: `Mode ${MODE_INFO[m].label}`,
  hint: MODE_INFO[m].desc,
}));

// Catalogue statique des actions de la palette. Le tag `action` est résolu
// au runtime par invokeCommand() ci-dessous avec les callbacks props.
// Évite de reconstruire un objet à chaque render (audit B #14).
type PaletteAction =
  | { kind: "exec"; cmd: string }
  | { kind: "settings" };

const COMMAND_DEFS: ReadonlyArray<{
  label: string;
  hint: string;
  action: PaletteAction;
}> = [
  { label: "Ordre de travail",      hint: "Générer un brief d'exécution",   action: { kind: "exec", cmd: "wo" } },
  { label: "Nouvelle conversation", hint: "Vider le fil actuel",            action: { kind: "exec", cmd: "clear" } },
  { label: "Auto-vérification",     hint: "Lance l'auto-vérification IA",   action: { kind: "exec", cmd: "verify" } },
  { label: "Estimer coût",          hint: "Coût en tokens du fil",          action: { kind: "exec", cmd: "cost" } },
  { label: "Test notification",     hint: "Push de test",                   action: { kind: "exec", cmd: "test-push" } },
  { label: "Ouvrir les réglages",   hint: "Panneau Réglages",               action: { kind: "settings" } },
];

function matches(query: string, label: string): boolean {
  if (!query) return true;
  return label.toLowerCase().includes(query.toLowerCase());
}

function highlight(label: string, query: string): ReactNode {
  if (!query) return label;
  const lower = label.toLowerCase();
  const q = query.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx < 0) return label;
  return (
    <>
      {label.slice(0, idx)}
      <span className="cc-palette-hl">{label.slice(idx, idx + query.length)}</span>
      {label.slice(idx + query.length)}
    </>
  );
}

export function CommandPalette(props: Props): ReactElement | null {
  const {
    isOpen,
    onClose,
    projects,
    conversations,
    mode,
    onSwitchProject,
    onSelectConversation,
    onSwitchMode,
    onExecuteCommand,
    onToggleSettings,
    onHaltAll,
    navigation,
  } = props;

  const dark = useUIStore((s) => s.theme === "dark");
  const toggleTheme = useUIStore((s) => s.toggleTheme);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [search, setSearch] = useState<{ query: string; hits: SearchHit[]; status: string }>({ query: "", hits: [], status: "" });
  useEffect(() => {
    if (!isOpen || !query.trim()) { setSearch({ query: "", hits: [], status: "" }); return; }
    let cancelled = false;
    setSearch({ query, hits: [], status: "Recherche dans les messages…" });
    const timer = setTimeout(() => {
      void api.searchMessages(query).then(response => {
        const hits = messageSearchHits(response);
        if (!cancelled) setSearch({ query, hits, status: hits.length ? "" : "Aucun message trouvé" });
      }).catch(() => {
        if (!cancelled) setSearch({ query, hits: [], status: "Recherche des messages indisponible. Réessaie." });
      });
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [isOpen, query]);
  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Restaure le focus à l'élément qui l'avait avant ouverture du palette
  // (document.body.focus() est no-op sauf si tabindex="-1"). Audit B.
  const previousActiveRef = useRef<HTMLElement | null>(null);

  // Reset state + capture / restore focus à l'ouverture / fermeture.
  useEffect(() => {
    if (isOpen) {
      const active =
        typeof document !== "undefined"
          ? (document.activeElement as HTMLElement | null)
          : null;
      // Ne JAMAIS mémoriser un nœud du palette lui-même : au moment où cet
      // effet tourne, l'autofocus React a déjà pu déplacer le focus sur
      // l'input. On restaurerait alors le focus sur un nœud démonté.
      previousActiveRef.current = active && active !== inputRef.current ? active : null;
      setQuery("");
      setActiveIndex(0);
      // Focus EXPLICITE. `autoFocus` seul ne suffisait pas : les premiers
      // caractères tapés juste après ⌘K étaient perdus (audit UI
      // 2026-08-10, P1 #9). Le rAF passe après la peinture, donc après tout
      // focus concurrent posé dans le même tick.
      const raf = requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
        inputRef.current?.select();
      });
      return () => cancelAnimationFrame(raf);
    }
    if (previousActiveRef.current) {
      try {
        previousActiveRef.current.focus({ preventScroll: true });
      } catch {
        /* élément démonté entre temps */
      }
      previousActiveRef.current = null;
    }
    return undefined;
  }, [isOpen]);

  const sections: Section[] = useMemo(() => {
    // Interface v3 : de vraies actions d'abord, avant les destinations.
    const actions: PaletteItem[] = navigation ? paletteActions(navigation.expert, dark)
      .filter((a) => matches(query, a.label) || matches(query, a.hint))
      .map((a) => ({
        id: `action:${a.id}`, kind: "command" as const, icon: "▶", label: a.label, hint: a.hint,
        run: () => {
          if (a.id === "new") navigation.newRequest();
          else if (a.id === "mode") navigation.setExpert(!navigation.expert);
          else if (a.id === "theme") toggleTheme();
          else navigation.select("settings");
        },
      })) : [];
    // « Tout arrêter » rejoint les actions ; les commandes de développeur (ci-dessous) restent à l'Expert.
    if (navigation && onHaltAll && matches(query, "Tout arrêter")) {
      actions.push({ id: "action:halt", kind: "command", icon: "■", label: "Tout arrêter", hint: "⌘⇧. · avec confirmation", run: () => { onHaltAll(); } });
    }
    const destinations: PaletteItem[] = navigation ? [
      ...SPACES.flatMap(space => v3Entries(space, navigation.showPacks, navigation.expert, navigation.here, navigation.showDay)
        .map(entry => ({ ...entry, group: spaceLabel(space) }))),
      { nav: "settings" as const, label: "Réglages", group: "Compte et préférences" },
    ].map(entry => ({
      id: `nav:${entry.nav}`, kind: "command" as const, icon: "↗",
      label: entry.nav === "home" ? "Accueil" : entry.label, hint: entry.group,
      run: () => navigation.select(entry.nav),
    })).filter(entry => matches(query, entry.label) || matches(query, entry.hint)) : [];
    const convoItems: PaletteItem[] = conversations
      .filter((c) => matches(query, c.title || "Conversation"))
      .slice(0, 8)
      .map((c) => ({
        id: `conv:${c.id}`,
        kind: "conversation",
        icon: "\u{1F4AC}",
        label: c.title || "Conversation sans titre",
        hint: c.mode,
        run: async () => {
          await onSelectConversation(c.id);
        },
      }));

    const projItems: PaletteItem[] = projects
      .filter((p) => matches(query, p.name))
      .slice(0, 8)
      .map((p) => ({
        id: `proj:${p.id}`,
        kind: "project",
        icon: "\u{1F4C1}",
        label: p.name,
        hint: p.root_path ?? undefined,
        run: async () => {
          await onSwitchProject(p);
        },
      }));

    const modeItems: PaletteItem[] = MODES.filter((m) =>
      matches(query, m.label),
    ).map((m) => ({
      id: `mode:${m.value}`,
      kind: "mode",
      icon: "⚙",
      label: m.label,
      hint: m.value === mode ? `actif · ${m.hint}` : m.hint,
      run: () => {
        onSwitchMode(m.value);
      },
    }));

    const cmdItems: PaletteItem[] = COMMAND_DEFS
      .filter((c) => (!navigation || (navigation.expert && c.action.kind !== "settings")) && matches(query, c.label))
      .map((c, i) => ({
        id: `cmd:${i}`,
        kind: "command",
        icon: "▶",
        label: c.label,
        hint: c.hint,
        run: async () => {
          switch (c.action.kind) {
            case "exec":
              await onExecuteCommand(c.action.cmd);
              break;
            case "settings":
              onToggleSettings();
              break;
          }
        },
      }));

    // Pas attendu : la palette se ferme, la confirmation reste ouverte au-dessus de l'écran.
    if (!navigation && onHaltAll && matches(query, "Tout arrêter")) {
      cmdItems.push({ id: "cmd:halt", kind: "command", icon: "■", label: "Tout arrêter", hint: "⌘⇧. · avec confirmation", run: () => { onHaltAll(); } });
    }

    const messageItems: PaletteItem[] = search.query === query ? search.hits.map(hit => ({
      id: `message:${hit.messageId}`, kind: "conversation", icon: "↳", label: hit.conversationTitle || "Conversation sans titre",
      hint: hit.excerpt.map(segment => segment.text).join(""),
      run: () => onSelectConversation(hit.conversationId),
    })) : [];
    const out: Section[] = [];
    if (actions.length > 0) out.push({ title: "Actions", items: actions });
    if (messageItems.length) out.push({ title: "Messages", items: messageItems });
    if (destinations.length > 0) out.push({ title: "Destinations", items: destinations });
    if (convoItems.length > 0) out.push({ title: "Conversations", items: convoItems });
    if (projItems.length > 0) out.push({ title: "Projets", items: projItems });
    if (modeItems.length > 0) out.push({ title: "Modes", items: modeItems });
    if (cmdItems.length > 0) out.push({ title: "Commandes", items: cmdItems });
    return out;
  }, [
    conversations,
    projects,
    mode,
    query,
    onSelectConversation,
    onSwitchProject,
    onSwitchMode,
    onExecuteCommand,
    onToggleSettings,
    onHaltAll,
    navigation,
    search,
    dark,
    toggleTheme,
  ]);

  // Liste plate des items pour navigation clavier.
  const flatItems: PaletteItem[] = useMemo(
    () => sections.flatMap((s) => s.items),
    [sections],
  );

  // Reset highlight quand la query change.
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // Clamp activeIndex si la liste rétrécit.
  useEffect(() => {
    if (activeIndex >= flatItems.length) {
      setActiveIndex(Math.max(0, flatItems.length - 1));
    }
  }, [flatItems.length, activeIndex]);

  const runItem = useCallback(
    async (item: PaletteItem | undefined): Promise<void> => {
      if (!item) return;
      try {
        await item.run();
      } finally {
        onClose();
      }
    },
    [onClose],
  );

  // Keyboard handler global pendant l'ouverture. CAPTURE phase + stopPropagation
  // pour passer avant les handlers React du Composer (sinon Enter validerait
  // à la fois la palette ET le textarea). Audit B #7.
  useEffect(() => {
    if (!isOpen) return;
    const handler = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setActiveIndex((i) => (flatItems.length === 0 ? 0 : (i + 1) % flatItems.length));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setActiveIndex((i) =>
          flatItems.length === 0 ? 0 : (i - 1 + flatItems.length) % flatItems.length,
        );
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        void runItem(flatItems[activeIndex]);
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [isOpen, flatItems, activeIndex, onClose, runItem]);

  // Scroll auto vers l'item actif.
  useEffect(() => {
    if (!listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(
      `[data-palette-index="${activeIndex}"]`,
    );
    if (el) {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex]);

  if (!isOpen) return null;

  // On compute un index global au fur et à mesure du rendu.
  let runningIndex = -1;

  return (
    <div
      className="cc-palette-backdrop"
      onMouseDown={(e) => {
        // Ferme sur clic backdrop (pas sur le modal).
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Palette de commandes"
    >
      <div className="cc-palette">
        <div className="cc-palette-input-wrap">
          <span className="cc-palette-input-icon">⌘K</span>
          <input
            ref={inputRef}
            className="cc-palette-input"
            type="text"
            maxLength={200}
            autoFocus
            value={query}
            placeholder={navigation ? "Une action, un écran, une discussion…" : "Rechercher projets, conversations, agents, commandes…"}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </div>

        {isOpen && query.trim() && search.query === query && search.status && <div role="status" className="cc-palette-empty">{search.status}</div>}
        <div className="cc-palette-list" ref={listRef}>
          {flatItems.length === 0 ? (
            <div className="cc-palette-empty">
              Aucun résultat pour «&nbsp;{query}&nbsp;»
            </div>
          ) : (
            sections.map((section) => (
              <div className="cc-palette-section" key={section.title}>
                <div className="cc-palette-section-title">{section.title}</div>
                {section.items.map((item) => {
                  runningIndex += 1;
                  const idx = runningIndex;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      type="button"
                      key={item.id}
                      data-palette-index={idx}
                      className={`cc-palette-item${isActive ? " cc-palette-item--active" : ""}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        void runItem(item);
                      }}
                    >
                      <span className="cc-palette-item-icon">{item.icon}</span>
                      <span className="cc-palette-item-label">
                        {highlight(item.label, query)}
                      </span>
                      {item.hint ? (
                        <span className="cc-palette-item-hint">{item.hint}</span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="cc-palette-footer">
          <span><kbd>↑↓</kbd> naviguer</span>
          <span><kbd>⏎</kbd> ouvrir</span>
          <span><kbd>Esc</kbd> fermer</span>
        </div>
      </div>
    </div>
  );
}
