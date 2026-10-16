// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/segmented-control.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import type { KeyboardEvent } from "react";

import { cn } from "../../lib/cn.ts";

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
}

type Options<T extends string> =
  | readonly [SegmentedOption<T>, SegmentedOption<T>]
  | readonly [SegmentedOption<T>, SegmentedOption<T>, SegmentedOption<T>]
  | readonly [SegmentedOption<T>, SegmentedOption<T>, SegmentedOption<T>, SegmentedOption<T>];

interface SegmentedControlProps<T extends string> {
  /** Nom du groupe pour les lecteurs d'écran (« Affichage »). */
  "aria-label": string;
  options: Options<T>;
  value: T;
  onChange: (id: T) => void;
  className?: string;
}

/** Choix exclusif de 2 à 4 options : un groupe de boutons radio (une seule
 *  tabulation, quatre flèches pour changer, comme des radios natives). */
export function SegmentedControl<T extends string>({ className, onChange, options, value, ...props }: SegmentedControlProps<T>) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key] ?? 0;
    // Alt+flèche (page précédente) et les autres combinaisons restent au navigateur.
    if (!step || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    const at = options.findIndex((o) => o.id === value);
    const next = (at + step + options.length) % options.length;
    onChange(options[next].id);
    (event.currentTarget.children[next] as HTMLElement).focus();
  };
  return (
    <div
      aria-label={props["aria-label"]}
      className={cn("inline-grid w-fit auto-cols-fr grid-flow-col gap-0.5 rounded-lg bg-surface-sunk p-0.5!", className)}
      data-slot="segmented-control"
      onKeyDown={onKeyDown}
      role="radiogroup"
    >
      {options.map(({ id, label }) => {
        const active = value === id;
        return (
          <button
            aria-checked={active}
            className={cn(
              "h-[26px] min-w-0 truncate rounded-md px-2.5! font-ui! text-ui! font-medium! outline-none transition-[background-color,color,box-shadow] duration-(--dur-1) focus-visible:shadow-(--focus)",
              active ? "bg-surface text-ink-1 shadow-(--shadow-pop)" : "text-ink-3 hover:text-ink-1",
            )}
            key={id}
            onClick={() => onChange(id)}
            role="radio"
            tabIndex={active ? 0 : -1}
            type="button"
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
