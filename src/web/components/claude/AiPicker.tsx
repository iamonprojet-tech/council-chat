// Interface v3 : choisir les IA de la prochaine réponse (SYSTEME v3 §5.15).
// Panneau flottant à recherche, ouvert par le récapitulatif du composer ou
// par ⌘⇧M : vos équipes enregistrées en tête (un clic les applique), puis les
// IA disponibles (un clic les ajoute ou les retire), puis celles à connecter.
// Flèches pour se déplacer, Entrée pour choisir, Échap pour fermer.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { Check, Users } from "lucide-react";
import type { ConnectorInfo } from "../../lib/types.ts";
import { isConnectorSelectable } from "../../lib/connector_selection.ts";
import { parseTeams, pickerGroups, saveTeam, type Team } from "../../lib/ai_picker.ts";
import { AIAvatar } from "../PixelAvatar.tsx";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { cn } from "../../lib/cn.ts";
import { ModelChoices } from "./ModelChoices.tsx";
import { useUIStore } from "../../store/uiStore.ts";

const TEAMS_KEY = "boby.teams";
const readTeams = (): Team[] => { try { return parseTeams(localStorage.getItem(TEAMS_KEY)); } catch { return []; } };

interface AiPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectors: ConnectorInfo[];
  selected: string[];
  onToggle: (id: string) => void;
  onSetTeam: (ids: string[]) => void;
  /** Ouvre les réglages du mode (débat, discussion…), rangés à part. */
  onSettings: () => void;
  /** Faux quand le mode choisi n'applique pas le choix du modèle. */
  showModels?: boolean;
  /** Le récapitulatif cliquable, ancre du panneau. */
  children: ReactElement;
}

type Item = { kind: "team"; team: Team } | { kind: "ai"; id: string };

const ROW = "flex h-9 w-full items-center gap-2 rounded-md px-2! text-left font-ui! text-ui! text-ink-2 outline-none";

export function AiPicker(p: AiPickerProps): ReactElement {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [teams, setTeams] = useState<Team[]>(readTeams);
  const [naming, setNaming] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { if (p.open) { setQuery(""); setActive(0); setNaming(null); setTeams(readTeams()); } }, [p.open]);
  // L'option active reste visible quand on la déplace aux flèches.
  useEffect(() => { list.current?.querySelector('[data-active]')?.scrollIntoView({ block: "nearest" }); }, [active]);
  const g = useMemo(() => pickerGroups(p.connectors, p.selected, teams, query, (c) => isConnectorSelectable(c)), [p.connectors, p.selected, teams, query]);
  const items: Item[] = [...g.teams.map((team): Item => ({ kind: "team", team })), ...g.available.map((r): Item => ({ kind: "ai", id: r.id }))];
  const choose = (it: Item | undefined): void => {
    if (!it) return;
    if (it.kind === "ai") p.onToggle(it.id);
    else { p.onSetTeam(it.team.ids); p.onOpenChange(false); }
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length > 0) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(items[active]);
    }
  };
  const save = (): void => {
    const next = saveTeam(teams, naming ?? "", p.selected);
    try { localStorage.setItem(TEAMS_KEY, JSON.stringify(next)); } catch { /* quota */ }
    setTeams(next);
    setNaming(null);
  };
  const row = (it: Item, i: number, body: ReactElement, on: boolean): ReactElement => (
    <button
      key={it.kind === "team" ? `t:${it.team.name}` : it.id}
      id={`v3-aipick-${i}`}
      type="button"
      role="option"
      aria-selected={on}
      data-active={i === active || undefined}
      className={cn(ROW, "hover:bg-fill-hover data-[active]:bg-fill-active data-[active]:text-ink-1")}
      onMouseEnter={() => setActive(i)}
      onClick={() => choose(it)}
    >
      {body}
      {on && <Check aria-hidden="true" className="ml-auto! size-4 shrink-0 text-ink-1" />}
    </button>
  );
  const nameOf = (id: string): string => p.connectors.find((c) => c.id === id)?.displayName ?? id;
  return (
    <Popover open={p.open} onOpenChange={p.onOpenChange}>
      {/* Déclencheur Radix : à la fermeture (Échap, choix), le focus revient au récapitulatif. */}
      <PopoverTrigger asChild>{p.children}</PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-[30rem] max-w-[calc(100vw-2rem)] flex max-h-(--radix-popover-content-available-height) flex-col p-1!" aria-label="Choisir les IA">
        <input
          autoFocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={onKey}
          placeholder="Chercher une IA ou une équipe"
          aria-label="Chercher une IA ou une équipe"
          aria-controls="v3-aipick-list"
          role="combobox"
          aria-expanded="true"
          aria-activedescendant={items.length > 0 ? `v3-aipick-${active}` : undefined}
          className="mb-1 h-9 w-full border-0 border-b border-line bg-transparent px-2! font-ui! text-ui! text-ink-1 outline-none placeholder:text-ink-3"
        />
        {/* Seule cette zone défile : la fenêtre borne le panneau, le pied (Mode et réglages) reste atteignable. */}
        <div className="min-h-0 flex-1 overflow-y-auto">
        <div ref={list} id="v3-aipick-list" role="listbox" aria-multiselectable="true" aria-label="IA de la prochaine réponse">
          {g.teams.length > 0 && <p className="px-2! pt-1.5! pb-1! text-meta font-medium text-ink-3">vos équipes</p>}
          {g.teams.map((team, i) => row({ kind: "team", team }, i, (
            <><Users aria-hidden="true" className="size-4 shrink-0 text-ink-3" /><span className="truncate">{team.name}</span>
              <span className="ml-auto shrink-0 truncate text-meta text-ink-3">{team.ids.map(nameOf).join(", ")}</span></>
          ), false))}
          {g.available.length > 0 && <p className="px-2! pt-1.5! pb-1! text-meta font-medium text-ink-3">disponibles</p>}
          {g.available.map((r, j) => row({ kind: "ai", id: r.id }, g.teams.length + j, (
            <><span className="v2-avatar v2-avatar--20"><AIAvatar id={r.id} /></span><span className="truncate">{r.name}</span>
              <span className="text-meta text-ink-3">{r.state}</span></>
          ), r.on))}
          {g.toConnect.length > 0 && <p className="px-2! pt-1.5! pb-1! text-meta font-medium text-ink-3">à connecter</p>}
          {g.toConnect.map((r) => (
            <div key={r.id} role="option" aria-selected={false} aria-disabled="true" className={cn(ROW, "text-ink-3")}>
              <span className="v2-avatar v2-avatar--20"><AIAvatar id={r.id} /></span><span className="truncate">{r.name}</span>
              <span className="text-meta">{r.state}</span>
            </div>
          ))}
          {items.length === 0 && g.toConnect.length === 0 && <p className="px-2! py-2! text-ui text-ink-3">Aucune IA ni équipe pour « {query.trim()} ».</p>}
        </div>
        {p.showModels !== false && <div className="px-2! pb-1!"><ModelChoices connectors={p.connectors} selected={p.selected} /></div>}
        </div>
        <div className="mt-1 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-line pt-1!">
          {naming === null ? (
            <>
              <Button variant="quiet" size="sm" disabled={p.selected.length === 0} onClick={() => setNaming("")}>Enregistrer cette équipe</Button>
              <Button variant="quiet" size="sm" onClick={() => { p.onOpenChange(false); useUIStore.getState().setAddAiOpen(true); }}>Ajouter une IA</Button>
              <Button variant="quiet" size="sm" className="ml-auto" onClick={p.onSettings}>Mode et réglages</Button>
            </>
          ) : (
            <>
              <Input
                autoFocus
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
                placeholder="Nom de l'équipe"
                aria-label="Nom de l'équipe"
                className="min-w-0 flex-1"
              />
              <Button size="sm" disabled={!naming.trim()} onClick={save}>Enregistrer</Button>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
