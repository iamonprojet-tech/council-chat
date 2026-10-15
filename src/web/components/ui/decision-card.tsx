// Carte de décision v3 (SYSTEME v3 §5.12), la même dans le fil, l'Accueil et
// À valider. Idée de `tool-approval-card` de Hermes Desktop (MIT), contenu refait
// pour boby : la logique de décision reste chez l'appelant (routes, fiches,
// empreintes) ; la carte ne porte que la mise en page et les touches.
import { Check, Undo2 } from "lucide-react";
import type { KeyboardEvent, ReactNode, Ref } from "react";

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
  options?: readonly string[]; // réponses proposées, `1` `2` `3`
  chosen?: string;
  onOption?: (option: string) => void;
  primary: string | null; // `null` : rien ne se décide ici
  primaryDisabled?: boolean;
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
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const k = cardKey(event.key, (event.target as HTMLElement).tagName, event.metaKey || event.ctrlKey, p.onOption ? options.length : 0);
    if (!k || p.busy) return;
    event.preventDefault();
    if (k.kind === "option") p.onOption?.(options[k.index]);
    else if (p.primary && !p.primaryDisabled) p.onPrimary();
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
      <header className="flex min-w-0 flex-col gap-0.5">
        {p.meta && <div className="text-meta text-ink-3">{p.meta}</div>}
        <h3 className="m-0! text-section font-semibold text-ink-1 [overflow-wrap:anywhere]" id={p.titleId}>{p.title}</h3>
      </header>
      {p.children && <div className="min-w-0 text-ui text-ink-2">{p.children}</div>}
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
      {p.footer ?? (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {p.extra}
          {p.note && <span className="mr-auto text-meta text-ink-3 order-first">{p.note}</span>}
          {p.onDeny && <Button disabled={p.busy} onClick={p.onDeny} type="button" variant="quiet">Refuser</Button>}
          {p.primary && (
            <Button disabled={p.primaryDisabled} loading={p.busy} onClick={p.onPrimary} type="button" variant="primary">
              {p.primary}<Kbd className="border-on-accent/40 text-on-accent">↵</Kbd>
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

/** Carte repliée après décision, à sa place (SYSTEME v3 §1.5) : « Approuvé à 16 h 20 ». */
export function DecidedLine({ title, line, onUndo }: { title: string; line: string; onUndo?: () => void }) {
  return (
    <p className="m-0! flex h-8 min-w-0 items-center gap-2 px-3.5! text-ui text-ink-2" data-slot="decided-line" role="status">
      <Check aria-hidden className="size-4 shrink-0 text-ok" />
      <span className="min-w-0 truncate text-ink-1">{title}</span>
      <span className="shrink-0 text-ink-3">{line}</span>
      {onUndo && (
        <Button className="ml-auto" onClick={onUndo} size="sm" type="button" variant="quiet">
          <Undo2 aria-hidden />Annuler
        </Button>
      )}
    </p>
  );
}
