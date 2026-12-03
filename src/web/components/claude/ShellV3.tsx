// Interface v3 (réglage `ui.v3.enabled`) : coquille. Cinq espaces sans
// sous-listes qui poussent, liste des discussions toujours là avec recherche
// filtrante, onglets en tête des espaces à plusieurs écrans, bascule Simple /
// Expert dans le pied ; arrêt d'urgence dans la palette et le menu du pied,
// bandeau seulement quand il est actif (SYSTEME v3 §1.1, §4). Les écrans pas encore refaits
// s'affichent dans cette coquille sans changer.

import { useEffect, useRef, useState, type ComponentType } from "react";
import { Briefcase, ChevronRight, Ellipsis, House, Inbox, Library, MessageSquare, OctagonX, Search, SquarePen, type LucideProps } from "lucide-react";
import type { NavId } from "../NavDock.tsx";
import { Button, IconButton } from "../ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx";
import { SegmentedControl } from "../ui/segmented-control.tsx";
import { ConfierDialog } from "./ConfierDialog.tsx";
import { api } from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { confirm } from "../../lib/confirm.ts";
import { useUIStore } from "../../store/uiStore.ts";
import { SPACES, inboxBadge, spaceOf, type SpaceId } from "../../lib/shell_v2.ts";
import { commaCodeOf, isStopShortcut, spaceLabel, spaceTabs, v3Entries } from "../../lib/shell_v3.ts";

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
  showDay: boolean;
  expert: boolean;
  inboxTotal: number | null;
  onSelectNav: (id: NavId) => void;
  onNew: () => void;
  onSearch: () => void;
}

export function V3SideNav(props: SideNavProps): React.ReactElement {
  useEffect(() => {
    // La virgule n'est pas à la même place sur tous les claviers : on demande au navigateur où elle est.
    let commaCode = "Comma";
    const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<Iterable<[string, string]>> } }).keyboard;
    void keyboard?.getLayoutMap?.().then((layout) => { commaCode = commaCodeOf(layout); }).catch(() => {});
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.metaKey || e.ctrlKey) || !e.altKey || e.shiftKey || e.isComposing) return;
      const index = /^Digit[1-5]$/.test(e.code) ? Number(e.code.slice(-1)) - 1 : -1;
      const space = SPACES[index];
      if (!space && e.code !== commaCode) return;
      e.preventDefault();
      props.onSelectNav(space ? v3Entries(space, props.showPacks, props.expert, props.activeNav, props.showDay)[0].nav : "settings");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props.activeNav, props.showPacks, props.showDay, props.expert, props.onSelectNav]);
  const here = spaceOf(props.activeNav);
  const badge = inboxBadge(props.inboxTotal);
  return (
    <>
      {/* v3-side__top : repère de la fenêtre Mac, qui y réserve la place de ses trois boutons (desktop/src/main.ts). */}
      <div className="v3-side__top flex h-12 flex-none items-center gap-1.5">
        <img src="/favicon.svg" alt="" width={20} height={20} className="rounded-sm" />
        <b className="font-serif text-[18px] leading-none font-medium">boby</b>
      </div>
      <div className="flex flex-none flex-col gap-px">
        <button type="button" className={ROW} onClick={props.onNew}>
          <SquarePen aria-hidden="true" /><span className="flex-1">Nouvelle demande</span>
          <kbd aria-hidden="true" className="font-ui text-meta text-ink-3">⌘⇧↵</kbd>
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
              onClick={() => props.onSelectNav(v3Entries(space, props.showPacks, props.expert, props.activeNav, props.showDay)[0].nav)}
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
      <details className="group mt-3 font-ui text-meta text-ink-3 [&>p]:px-2!">
        <summary className="flex h-6 cursor-pointer list-none items-center gap-2.5 px-2! [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 group-open:rotate-90" />Raccourcis web
        </summary>
        <p>⌘ / Ctrl + ⇧ + Entrée : nouvelle demande</p>
        <p>⌘ / Ctrl + Alt + 1…5 : espaces</p>
        <p>⌘ / Ctrl + Alt + virgule : réglages</p>
        <p>⌘ / Ctrl + K : rechercher ; ⇧F : filtrer</p>
        <p>⌘ / Ctrl + F : recherche du navigateur</p>
      </details>
    </>
  );
}

/** Onglets texte en tête des espaces à plusieurs écrans (36 px, soulignés d'encre, §5.6). */
export function V3SpaceTabs({ activeNav, showPacks, showDay, expert, onSelectNav }: { activeNav: NavId; showPacks: boolean; showDay: boolean; expert: boolean; onSelectNav: (id: NavId) => void }): React.ReactElement | null {
  const tabs = spaceTabs(activeNav, showPacks, expert, showDay);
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
    <label className="mt-4 flex h-8 flex-none items-center gap-2 rounded-md border border-line-strong bg-surface px-2! text-ink-3 focus-within:border-accent focus-within:shadow-(--focus)">
      <Search aria-hidden="true" className="size-4 shrink-0" />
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

/** Événement émis par le bouton « Confier un projet » de l'Accueil : il ouvre la fenêtre de ConfierDialog. */
export const CONFIER = "boby:confier";

/** Écoute `boby:confier` ; après création, `onOpen` reçoit le projet pour ouvrir sa page. */
export function V3ConfierHost({ onOpen }: { onOpen: (id: string) => void }): React.ReactElement {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = (): void => setOpen(true);
    window.addEventListener(CONFIER, show);
    return () => window.removeEventListener(CONFIER, show);
  }, []);
  return <ConfierDialog open={open} onClose={() => setOpen(false)} onCreated={(m) => { setOpen(false); onOpen(m.id); }} />;
}

/** Demandé depuis la palette (rendue par App) : la coquille confirme puis arrête. */
export const HALT_ALL = "boby:halt-all";

/**
 * Arrêt d'urgence (§1.1) : toujours confirmé ; l'écran ne suit que l'état
 * renvoyé par le serveur. Un refus s'écrit dans le dialogue, qui reste ouvert.
 */
export function haltAll(halt: boolean, onHalted: (halted: boolean) => void): Promise<boolean> {
  // La palette écoute Entrée et Échap : fermée d'abord, elle ne répond pas à la place du dialogue.
  useUIStore.getState().setCommandPaletteOpen(false);
  return confirm({
    title: halt ? "Tout arrêter ?" : "Lever l’arrêt d’urgence ?",
    description: halt
      ? "Toute l’autonomie de boby est suspendue : aucune tâche autonome ne démarre et celles en cours s’arrêtent à leur prochaine étape."
      : "Les tâches autonomes, procédures et routines de boby pourront de nouveau démarrer.",
    confirmLabel: halt ? "Tout arrêter" : "Lever l’arrêt",
    doneLabel: halt ? "Arrêté" : "Arrêt levé",
    destructive: halt,
    onConfirm: async () => {
      const r = await api.setAutonomyHalt(halt);
      onHalted(r.halted);
    },
  });
}

/** `⌘⇧.` : tout arrêter, avec confirmation (touche physique : `>` sur certains claviers). */
export function useHaltShortcut(enabled: boolean, run: () => void): void {
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent): void => {
      if (isStopShortcut(e)) {
        e.preventDefault();
        latest.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}

/** Bandeau seulement quand un arrêt d'urgence est actif. */
export function V3HaltBanner({ onResume }: { onResume: () => void }): React.ReactElement {
  return (
    <div role="alert" className="flex flex-none items-center gap-3 bg-danger-tint px-[clamp(24px,3vw,48px)]! py-2! font-ui text-ui text-ink-1">
      <OctagonX aria-hidden="true" className="size-4 shrink-0 text-danger" />
      <span className="flex-1">Arrêt d’urgence actif : aucune tâche autonome ne démarre.</span>
      <Button size="sm" onClick={onResume}>Lever l’arrêt</Button>
    </div>
  );
}

/** Menu du pied : les actions rares, dont « Tout arrêter ». */
export function V3FootMenu({ halted, onHalt, onHaltedKnown }: { halted: boolean | null; onHalt: (halt: boolean) => void; onHaltedKnown: (halted: boolean) => void }): React.ReactElement {
  // L'arrêt a pu changer ailleurs (Telegram, autre onglet) : relu à l'ouverture du menu.
  const reread = (open: boolean): void => {
    if (open) void api.autonomyStatus().then((r) => { if (typeof r.halted === "boolean") onHaltedKnown(r.halted); }, () => undefined);
  };
  return (
    <DropdownMenu onOpenChange={reread}>
      <DropdownMenuTrigger asChild>
        <IconButton aria-label="Plus d’actions" icon={<Ellipsis aria-hidden="true" />} size="sm" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end">
        {halted ? (
          <DropdownMenuItem onSelect={() => onHalt(false)}>
            <OctagonX aria-hidden="true" />Lever l’arrêt d’urgence
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem tone="danger" onSelect={() => onHalt(true)}>
            <OctagonX aria-hidden="true" />Tout arrêter<DropdownMenuShortcut>⌘⇧.</DropdownMenuShortcut>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
