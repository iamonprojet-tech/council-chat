// Interface v2 (réglage `ui.v2.enabled`) : barre latérale à espaces, barre
// d'outils fine, barre d'état en bas. Rendue par ClaudeShell à la place de sa
// sidebar et de son header ; le contenu (discussion, panneaux) est le même.

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { BarChart3, Briefcase, CircleAlert, CircleCheck, Command, House, Inbox, Library, Menu, MessageSquare, Moon, Search, Settings, SquarePen, Sun, UserRound, Users, Wallet, type LucideProps } from "lucide-react";
import type { NavId } from "../NavDock.tsx";
import { AutonomyHaltButton } from "../AutonomyHaltButton.tsx";
import { Money } from "../Money.tsx";
import { api } from "../../lib/api.ts";
import { coalesce, liveTopic } from "../../lib/live_refresh.ts";
import { onServerEvent, onServerReconnect } from "../../lib/ws.ts";
import { SPACES, aiAvailability, dayStatus, inboxBadge, keepKnown, screenHeading, settingsButton, spaceEntries, spaceOf, statusLine, type HeadingContext, type ShellHealth, type SpaceId } from "../../lib/shell_v2.ts";

const SPACE_ICON: Record<SpaceId, ComponentType<LucideProps>> = {
  accueil: House,
  "a-valider": Inbox,
  discuter: MessageSquare,
  travaux: Briefcase,
  bibliotheque: Library,
};

export interface ShellStatus {
  inboxTotal: number | null;
  inboxOldestAt: string | null;
  budget: { spent_usd: number; limit_usd: number } | null;
  halted: boolean | null;
  degraded: boolean | null;
}

/** Émis après une décision : le shell relit `/api/day`. */
export const DAY_CHANGED = "boby:day-changed";

/**
 * Compteur « À valider », dépense du jour, arrêt d'urgence et santé : relus à
 * l'allumage, toutes les 30 s et au retour sur l'onglet ; le compteur l'est
 * aussi à chaque changement d'écran (une demande traitée ailleurs). Éteint :
 * aucune requête. Un échec garde la dernière valeur connue.
 */
export function useShellStatus(enabled: boolean, activeNav: NavId): ShellStatus & { setHalted: (halted: boolean) => void } {
  const [s, setS] = useState<ShellStatus>({ inboxTotal: null, inboxOldestAt: null, budget: null, halted: null, degraded: null });
  // Un arrêt confirmé par le serveur pendant une lecture d'état : la lecture, plus ancienne, ne l'écrase pas.
  const haltGen = useRef(0);
  const loadDay = async (): Promise<void> => {
    const day = dayStatus(await api.day().catch(() => null));
    if (day) setS((prev) => ({ ...prev, ...day }));
  };
  useEffect(() => {
    if (!enabled) return;
    const unknown: { halted?: unknown; degraded?: unknown } = {};
    const load = async (): Promise<void> => {
      const gen = haltGen.current;
      const [auto, health] = await Promise.all([api.autonomyStatus().catch(() => unknown), api.health().catch(() => unknown)]);
      setS((prev) => ({ ...prev, halted: gen === haltGen.current ? keepKnown(auto.halted, prev.halted) : prev.halted, degraded: keepKnown(health.degraded, prev.degraded) }));
    };
    const refresh = (): void => {
      void load();
      void loadDay();
    };
    void load();
    const timer = setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    void loadDay();
    // Une demande tranchée dans « À valider », ou arrivée / sortie côté serveur : le compteur suit sans attendre.
    const onChanged = coalesce(loadDay);
    window.addEventListener(DAY_CHANGED, onChanged);
    const offEvent = onServerEvent((e) => {
      if (liveTopic(e) === "to_validate") onChanged();
    });
    const offReconnect = onServerReconnect(onChanged);
    return () => {
      window.removeEventListener(DAY_CHANGED, onChanged);
      offEvent();
      offReconnect();
      onChanged.stop();
    };
  }, [enabled, activeNav]);
  const setHalted = (halted: boolean): void => {
    haltGen.current += 1;
    setS((prev) => ({ ...prev, halted }));
  };
  return { ...s, setHalted };
}

/** ⌘⇧Entrée / Ctrl+Maj+Entrée : nouvelle demande sur le web. */
export function useNewRequestShortcut(enabled: boolean, onNew: () => void): void {
  const latest = useRef(onNew);
  latest.current = onNew;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key === "Enter") {
        e.preventDefault();
        latest.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, [enabled]);
}

interface SideNavProps {
  activeNav: NavId;
  showPacks: boolean;
  showDay: boolean;
  inboxTotal: number | null;
  onSelectNav: (id: NavId) => void;
  onNew: () => void;
  onSearch: () => void;
}

export function V2SideNav(props: SideNavProps): React.ReactElement {
  const here = spaceOf(props.activeNav);
  const badge = inboxBadge(props.inboxTotal);
  return (
    <>
      <div className="v2-side__top">
        <img src="/favicon.svg" alt="" width={20} height={20} />
        <b>boby</b>
      </div>
      <div className="v2-nav">
        <button type="button" className="v2-nrow" onClick={props.onNew}>
          <SquarePen aria-hidden="true" /><span>Nouvelle demande</span><kbd aria-hidden="true">⌘⇧↵</kbd>
        </button>
        <button type="button" className="v2-nrow" onClick={props.onSearch}>
          <Search aria-hidden="true" /><span>Rechercher</span><kbd aria-hidden="true">⌘K</kbd>
        </button>
      </div>
      <nav className="v2-nav" aria-label="Espaces">
        {SPACES.map((space) => {
          const Icon = SPACE_ICON[space.id];
          const entries = spaceEntries(space, props.showPacks, props.showDay);
          const open = here === space;
          const single = entries.length === 1;
          const count = space.id === "a-valider" ? badge : null;
          return (
            <div key={space.id} className="v2-space">
              <button
                type="button"
                className={`v2-nrow${open ? " v2-nrow--here" : ""}`}
                aria-current={single && open ? "page" : undefined}
                aria-expanded={single ? undefined : open}
                aria-label={count ? `${space.label}, ${count.label}` : undefined}
                onClick={() => props.onSelectNav(entries[0].nav)}
              >
                <Icon aria-hidden="true" />
                <span>{space.label}</span>
                {count && <span className="v2-count" aria-hidden="true">{count.text}</span>}
              </button>
              {!single && open && (
                <div role="group" aria-label={space.label}>
                  {entries.map((e) => (
                    <button
                      key={e.nav}
                      type="button"
                      className="v2-nrow v2-nrow--sub"
                      aria-current={props.activeNav === e.nav ? "page" : undefined}
                      onClick={() => props.onSelectNav(e.nav)}
                    >
                      <span>{e.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    </>
  );
}

/** Contenu du bouton projet du pied : vous, et le projet courant. */
export function V2Me({ project }: { project: string }): React.ReactElement {
  return (
    <>
      <span className="v2-me__av" aria-hidden="true"><UserRound size={16} /></span>
      <span className="v2-me__txt"><b>Vous</b><span>{project}</span></span>
    </>
  );
}

export function V2SettingsButton({ alerts, active, onClick }: { alerts: number; active: boolean; onClick: () => void }): React.ReactElement {
  const { label, badge } = settingsButton(alerts);
  return (
    <button type="button" className="bclaude__icon-btn v2-foot__gear" aria-label={label} aria-current={active ? "page" : undefined} onClick={onClick}>
      <Settings size={16} aria-hidden="true" />
      {badge && <span className="bclaude__nav-badge">{badge}</span>}
    </button>
  );
}

interface ToolbarProps {
  nav: NavId;
  heading: HeadingContext;
  meta: ReactNode;
  metaWarn: boolean;
  sideOpen: boolean;
  sysOpen: boolean;
  dark: boolean;
  onMenu: () => void;
  onToggleSys: () => void;
  onToggleTheme: () => void;
  onHaltChange: (halted: boolean) => void;
  /** v3 : titre et sous-titre aux noms de la v3. */
  relabel?: (h: { title: string; sub: string }) => { title: string; sub: string };
  /** v3 : arrêt d'urgence rangé (palette, menu du pied) ; panneau système en mode Expert seulement. */
  v3?: { expert: boolean };
}

export const TOOLBAR_SLOT = "v2-tbar-slot";

export function V2Toolbar(props: ToolbarProps): React.ReactElement {
  const { title, sub } = (props.relabel ?? ((h) => h))(screenHeading(props.nav, props.heading));
  return (
    <header className="bclaude__top v2-tbar">
      <button className="bclaude__icon-btn bclaude__menu-btn" onClick={props.onMenu} aria-label="Ouvrir le menu" aria-expanded={props.sideOpen}>
        <Menu size={18} />
      </button>
      <div className="v2-tbar__title">
        <span className="v2-tbar__h">{title}</span>
        {sub && <span className="v2-tbar__sub">{sub}</span>}
      </div>
      <div className="v2-tbar__end">
        {/* Commandes propres à l'écran (onglets de « À valider », actions du bureau), rendues par portail. */}
        <div id={TOOLBAR_SLOT} className="v2-tbar__slot" />
        {props.meta && <span className="v2-tbar__meta" data-warn={props.metaWarn}>{props.meta}</span>}
        {!props.v3 && <AutonomyHaltButton onChange={props.onHaltChange} />}
        {(!props.v3 || props.v3.expert) && <button
          className="bclaude__icon-btn"
          onClick={props.onToggleSys}
          aria-label={props.sysOpen ? "Masquer le panneau système" : "Afficher le panneau système"}
          aria-pressed={props.sysOpen}
        >
          <BarChart3 size={17} />
        </button>}
        {/* Mobile seulement : la barre d'état n'y garde que l'information. */}
        <button className="bclaude__icon-btn v2-tbar__theme" onClick={props.onToggleTheme} aria-label={props.dark ? "Passer en thème clair" : "Passer en thème sombre"}>
          {props.dark ? <Sun size={17} /> : <Moon size={17} />}
        </button>
      </div>
    </header>
  );
}

interface StatusBarProps {
  health: ShellHealth;
  /** Un tour tourne : « boby répond… » plutôt que « prêt ». */
  busy: boolean;
  ready: number;
  total: number;
  budget: ShellStatus["budget"];
  dark: boolean;
  onToggleTheme: () => void;
  onCommands: () => void;
}

export function V2StatusBar(props: StatusBarProps): React.ReactElement {
  const state = statusLine(props.health, props.busy);
  const [aiStrong, aiRest] = aiAvailability(props.ready, props.total);
  const StateIcon = state.ok ? CircleCheck : CircleAlert;
  return (
    <footer className="v2-sbar" role="group" aria-label="État de boby">
      <span className={`v2-sbar__item ${state.ok ? "v2-sbar__ok" : "v2-sbar__warn"}`} role="status">
        {state.live ? <span className="v2-live" aria-hidden="true" /> : <StateIcon aria-hidden="true" />}
        <span className="v2-sbar__text">{state.text}</span>
      </span>
      <span className="v2-sbar__item">
        <Users aria-hidden="true" /><span><b>{aiStrong}</b><span className="v2-sbar__long">{aiRest}</span></span>
      </span>
      <span className="v2-sbar__end">
        {props.budget && (
          <span className="v2-sbar__item">
            <Wallet aria-hidden="true" />
            <span>
              <span className="v2-sbar__long">Aujourd’hui </span><b className="num"><Money amount={props.budget.spent_usd} /></b>
              <span className="v2-sbar__long">{props.budget.limit_usd > 0 ? <> sur <Money amount={props.budget.limit_usd} /></> : " · sans plafond"}</span>
            </span>
          </span>
        )}
        <button type="button" className="v2-sbar__btn" onClick={props.onToggleTheme} aria-label={props.dark ? "Passer en thème clair" : "Passer en thème sombre"}>
          {props.dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </button>
        <button type="button" className="v2-sbar__btn v2-sbar__cmd" onClick={props.onCommands} aria-label="Commandes (⌘K)">
          <Command aria-hidden="true" /><span aria-hidden="true">K Commandes</span>
        </button>
      </span>
    </footer>
  );
}
