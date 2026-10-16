// Carte de décision v3 (SYSTEME v3 §5.12), la même dans le fil, l'Accueil et À valider. Idée de `tool-approval-card`
// de Hermes Desktop (MIT), refaite : la décision (routes, fiches, empreintes) reste chez l'appelant.
import { Check, Undo2, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type Ref, useState } from "react";

import { cn } from "../../lib/cn.ts";
import { cardKey } from "../../lib/decision_card.ts";
import { Button } from "./button.tsx";
import { Kbd } from "./kbd.tsx";

/** Surface de la carte, reprise par la tranche arrière de la pile (`CardStack`). */
export const DECISION_SURFACE = "rounded-lg border border-accent-line bg-surface";

interface DecisionCardProps {
  title: ReactNode; // phrase métier : ce qui sera fait
  titleId?: string;
  ref?: Ref<HTMLElement>; // focalisée par l'appelant : `Entrée` décide
  meta?: ReactNode;
  children?: ReactNode; // détail : texte qui partira, faits, champ de réponse
  folded?: boolean; // détail replié au départ, « Voir le détail » (Accueil)
  options?: readonly string[]; // réponses proposées, `1` `2` `3`
  chosen?: string;
  onOption?: (option: string) => void;
  primary: string | null; // `null` : rien ne se décide ici
  primaryDisabled?: boolean;
  /** Repliée : on ne décide qu'après avoir vu le détail (ce qui partira réellement). */
  mustSee?: boolean;
  onPrimary: () => void;
  onDeny?: () => void;
  busy?: boolean;
  note?: string; // pourquoi on ne peut pas décider, ou jusqu'à quand
  error?: string | null;
  extra?: ReactNode; // actions secondaires
  footer?: ReactNode; // remplace les actions (confirmation courte)
}

export function DecisionCard(p: DecisionCardProps) {
  const options = p.options ?? [];
  const [open, setOpen] = useState(!p.folded);
  // Une action ne s'approuve pas sans que ses arguments, son plan ou son texte soient à l'écran.
  const locked = p.mustSee === true && !open;
  const primaryDisabled = p.primaryDisabled || locked;
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const k = cardKey(event.key, (event.target as HTMLElement).tagName, event.metaKey || event.ctrlKey, p.onOption ? options.length : 0);
    if (!k || p.busy) return;
    event.preventDefault();
    if (k.kind === "option") p.onOption?.(options[k.index]);
    else if (p.primary && !primaryDisabled && !p.footer) p.onPrimary(); // confirmation affichée : Entrée ne décide pas
  };
  return (
    <section
      aria-label="Décision"
      className={cn(DECISION_SURFACE, "flex min-w-0 flex-col gap-3 px-3.5! py-3! text-ui text-ink-1 outline-none focus-visible:shadow-(--focus)")}
      data-slot="decision-card"
      onKeyDown={onKeyDown}
      ref={p.ref}
      tabIndex={0}
    >
      <header className="mb-0! flex min-w-0 flex-col gap-0.5">
        {p.meta && <div className="text-meta text-ink-3">{p.meta}</div>}
        <h3 className="m-0! text-section font-semibold text-ink-1 [overflow-wrap:anywhere]" id={p.titleId}>{p.title}</h3>
      </header>
      {p.children && open && <div className="min-w-0 text-ui text-ink-2">{p.children}</div>}
      {p.children && p.folded && (
        <Button aria-expanded={open} className="self-start" onClick={() => setOpen(!open)} type="button" variant="text">{open ? "Masquer le détail" : "Voir le détail"}</Button>
      )}
      {options.length > 0 && (
        <div aria-label="Réponses proposées" className="flex flex-wrap gap-2" role="group">
          {options.map((o, i) => (
            <Button aria-pressed={p.chosen === o} className={cn(p.chosen === o && "border-accent bg-accent-tint")} disabled={p.busy}
              key={`${i}-${o}`} onClick={() => p.onOption?.(o)} size="sm" type="button">
              {i < 3 && <Kbd>{i + 1}</Kbd>}
              <span className="truncate">{o}</span>
            </Button>
          ))}
        </div>
      )}
      {p.error && <p className="m-0! text-meta text-danger" role="alert">{p.error}</p>}
      {/* Téléphone : les actions restent collées en bas de la zone qui défile (§1.2, 1 geste). */}
      <div className="max-[900px]:sticky max-[900px]:bottom-0 max-[900px]:z-10 max-[900px]:-mx-3.5! max-[900px]:border-t max-[900px]:border-line max-[900px]:bg-surface max-[900px]:px-3.5! max-[900px]:py-2!" data-slot="decision-actions">
      {p.footer ?? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {p.extra}
          {(locked || p.note) && <span className="mr-auto text-meta text-ink-3 order-first">{locked ? "Voyez le détail avant de décider." : p.note}</span>}
          {p.onDeny && <Button disabled={p.busy} onClick={p.onDeny} type="button" variant="quiet">Refuser</Button>}
          {p.primary && (
            <Button disabled={primaryDisabled} loading={p.busy} onClick={p.onPrimary} type="button" variant="primary">
              {p.primary}<Kbd className="border-on-accent/40 text-on-accent">↵</Kbd>
            </Button>
          )}
        </div>
      )}
      </div>
    </section>
  );
}

/** Carte repliée après décision, à sa place (SYSTEME v3 §1.5) : « Approuvé à 16 h 20 ». */
export function DecidedLine({ title, line, onUndo, refused, undoing, id }: {
  title: string; line: string; onUndo?: () => void; refused?: boolean; undoing?: boolean; id?: string;
}) {
  return (
    <p className="m-0! flex h-8 min-w-0 items-center gap-2 px-3.5! text-ui text-ink-2 outline-none focus-visible:shadow-(--focus)" data-slot="decided-line" id={id} role="status" tabIndex={-1}>
      {refused ? <X aria-hidden className="size-4 shrink-0 text-ink-3" /> : <Check aria-hidden className="size-4 shrink-0 text-ok" />}
      <span className="min-w-0 truncate text-ink-1">{title}</span>
      <span className="shrink-0 text-ink-3">{line}</span>
      {onUndo && (
        <Button className="ml-auto" loading={undoing} onClick={onUndo} size="sm" type="button" variant="quiet">
          <Undo2 aria-hidden />Annuler
        </Button>
      )}
    </p>
  );
}
