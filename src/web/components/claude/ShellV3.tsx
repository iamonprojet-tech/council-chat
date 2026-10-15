// Interface v3 (réglage `ui.v3.enabled`) : coquille. Cinq espaces sans
// sous-listes qui poussent, liste des discussions toujours là avec recherche
// filtrante, onglets en tête des espaces à plusieurs écrans, bascule Simple /
// Expert dans le pied (SYSTEME v3 §1.1, §4). Les écrans pas encore refaits
// s'affichent dans cette coquille sans changer.

import { useEffect, useRef, type ComponentType } from "react";
import { Briefcase, House, Inbox, Library, MessageSquare, Search, SquarePen, type LucideProps } from "lucide-react";
import type { NavId } from "../NavDock.tsx";
import { SegmentedControl } from "../ui/segmented-control.tsx";
import { cn } from "../../lib/cn.ts";
import { SPACES, inboxBadge, spaceOf, type SpaceId } from "../../lib/shell_v2.ts";
import { spaceLabel, spaceTabs, v3Entries } from "../../lib/shell_v3.ts";

const SPACE_ICON: Record<SpaceId, ComponentType<LucideProps>> = {
  accueil: House,
  "a-valider": Inbox,
  discuter: MessageSquare,
  travaux: Briefcase,
  bibliotheque: Library,
};

// Ligne de navigation : 32 px, rayon 6, icône 16 (§4). `!` : la remise à zéro
// de styles.css (`* { padding: 0 }`, `button { font: inherit }`) est hors couche.
const ROW = "flex h-8 w-full items-center gap-2.5 rounded-md px-2! text-left font-ui! text-ui! font-medium! text-ink-2 outline-none hover:bg-fill-hover focus-visible:shadow-(--focus) [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink-3";
const HERE = "bg-fill-active text-ink-1 [&_svg]:text-ink-1";

interface SideNavProps {
  activeNav: NavId;
  showPacks: boolean;
  expert: boolean;
  inboxTotal: number | null;
  onSelectNav: (id: NavId) => void;
  onNew: () => void;
  onSearch: () => void;
}

export function V3SideNav(props: SideNavProps): React.ReactElement {
  const here = spaceOf(props.activeNav);
  const badge = inboxBadge(props.inboxTotal);
  return (
    <>
      <div className="flex h-12 flex-none items-center gap-2 px-1!">
        <img src="/favicon.svg" alt="" width={20} height={20} className="rounded-sm" />
        <b className="font-serif text-[18px] leading-none font-medium">boby</b>
      </div>
      <div className="flex flex-none flex-col gap-px">
        <button type="button" className={ROW} onClick={props.onNew}>
          <SquarePen aria-hidden="true" /><span className="flex-1">Nouvelle demande</span>
          <kbd aria-hidden="true" className="font-ui text-meta text-ink-3">⌘N</kbd>
        </button>
        <button type="button" className={ROW} onClick={props.onSearch}>
          <Search aria-hidden="true" /><span className="flex-1">Rechercher</span>
          <kbd aria-hidden="true" className="font-ui text-meta text-ink-3">⌘K</kbd>
        </button>
      </div>
      <nav className="mt-3 flex flex-none flex-col gap-px" aria-label="Espaces">
        {SPACES.map((space) => {
          const Icon = SPACE_ICON[space.id];
          const open = here === space;
          const count = space.id === "a-valider" ? badge : null;
          const label = spaceLabel(space);
          return (
            <button
              key={space.id}
              type="button"
              className={cn(ROW, open && HERE)}
              aria-current={open ? "page" : undefined}
              aria-label={count ? `${label}, ${count.label}` : undefined}
              onClick={() => props.onSelectNav(v3Entries(space, props.showPacks, props.expert, props.activeNav)[0].nav)}
            >
              <Icon aria-hidden="true" />
              <span className="flex-1 truncate">{label}</span>
              {count && (
                <span aria-hidden="true" className="h-5 min-w-5 rounded-sm bg-accent px-1.5! text-center text-meta leading-5 font-semibold text-on-accent tabular-nums">
                  {count.text}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </>
  );
}

/** Onglets texte en tête des espaces à plusieurs écrans (36 px, soulignés d'encre, §5.6). */
export function V3SpaceTabs({ activeNav, showPacks, expert, onSelectNav }: { activeNav: NavId; showPacks: boolean; expert: boolean; onSelectNav: (id: NavId) => void }): React.ReactElement | null {
  const tabs = spaceTabs(activeNav, showPacks, expert);
  if (tabs.length === 0) return null;
  return (
    <nav aria-label="Écrans de l'espace" className="flex flex-none gap-5 overflow-x-auto border-b border-line px-[clamp(24px,3vw,48px)]!">
      {tabs.map((t) => {
        const on = t.nav === activeNav;
        return (
          <button
            key={t.nav}
            type="button"
            aria-current={on ? "page" : undefined}
            onClick={() => onSelectNav(t.nav)}
            className={cn(
              "-mb-px h-9 flex-none border-b-2 font-ui! text-ui! font-medium! whitespace-nowrap outline-none focus-visible:shadow-(--focus)",
              on ? "border-ink-1 text-ink-1" : "border-transparent text-ink-3 hover:text-ink-1",
            )}
          >
            {t.label}
          </button>
        );
      })}
    </nav>
  );
}

/** Champ de recherche de la liste des discussions ; `⌘⇧F` y place le curseur. */
export function V3ConvSearch({ value, onChange }: { value: string; onChange: (q: string) => void }): React.ReactElement {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className={cn("mt-4 flex h-8 flex-none items-center gap-2 border-b border-transparent px-2! text-ink-3 focus-within:border-accent", !value && "opacity-50 focus-within:opacity-100")}>
      <Search aria-hidden="true" className="size-3.5 shrink-0" />
      <input
        ref={input}
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && value) { e.stopPropagation(); onChange(""); } }}
        placeholder="Filtrer les discussions"
        aria-label="Filtrer les discussions (⌘⇧F)"
        className="min-w-0 flex-1 border-0 bg-transparent font-ui! text-ui! text-ink-1 outline-none placeholder:text-ink-3"
      />
    </label>
  );
}

const MODES = [{ id: "simple", label: "Simple" }, { id: "expert", label: "Expert" }] as const;

/** Bascule Simple / Expert du pied, retenue par le réglage `ui.expert.enabled`. */
export function V3ModeSwitch({ expert, onChange }: { expert: boolean; onChange: (expert: boolean) => void }): React.ReactElement {
  return (
    <SegmentedControl
      aria-label="Affichage"
      options={MODES}
      value={expert ? "expert" : "simple"}
      onChange={(id) => onChange(id === "expert")}
      className="w-full"
    />
  );
}
