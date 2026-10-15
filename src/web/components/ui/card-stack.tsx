// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/card-stack.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
// Repris : pile à une seule silhouette, carte de devant gardée quand d'autres
// arrivent, départ vers le haut et promotion de la suivante. Retiré : le
// glissé au doigt (aucune décision ne se prend d'un geste ici).
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { cn } from "../../lib/cn.ts";

interface CardStackProps<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  children: (item: T) => ReactNode; // carte de devant ; les suivantes : une tranche derrière
  surfaceClassName: string; // surface seulement, reprise par la tranche arrière
}

const GAP = 7;
const SCALE = 0.96;
const EASE = [0.23, 1, 0.32, 1] as const;
// SYSTEME v3 §6 : 250 ms pour la pile (--dur-4).
const PROMOTION = { duration: 0.25, ease: EASE };
const DEPARTURE = { duration: 0.18, ease: EASE };

export function CardStack<T>({ items, getKey, children, surfaceClassName }: CardStackProps<T>) {
  const [height, setHeight] = useState(0);
  const [frontKey, setFrontKey] = useState<string | undefined>(() => (items[0] ? getKey(items[0]) : undefined));
  // La carte lue reste devant quand une demande plus récente arrive.
  const front = items.find((item) => getKey(item) === frontKey) ?? items[0];
  const currentKey = front ? getKey(front) : undefined;
  useLayoutEffect(() => setFrontKey(currentKey), [currentKey]);
  const reduced = useReducedMotion();
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = content.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [currentKey]);

  return (
    <div
      className="relative isolate min-w-0"
      data-slot="card-stack"
      data-stack-count={items.length}
      style={{ paddingTop: items.length > 1 ? 8 : 0, minHeight: items.length ? height + (items.length > 1 ? 8 : 0) : 0 }}
    >
      {items.length > 1 && (
        <motion.div
          animate={{ opacity: 0.6 }}
          aria-hidden="true"
          className={cn("pointer-events-none absolute inset-x-0", surfaceClassName)}
          data-slot="card-stack-edge"
          initial={{ opacity: 0 }}
          style={{ top: 8, height, transform: `translateY(-${GAP}px) scale(${SCALE})`, transformOrigin: "top center", zIndex: 0 }}
          transition={reduced ? { duration: 0 } : PROMOTION}
        />
      )}
      <AnimatePresence initial={false}>
        {front && (
          <motion.div
            animate={{ opacity: 1, y: 0, scale: 1 }}
            className={cn("absolute inset-x-0 min-w-0", items.length > 1 ? "top-2" : "top-0")}
            data-slot="card-stack-front"
            data-stack-key={currentKey}
            exit={{ opacity: 0, y: reduced ? 0 : -14, transition: reduced ? { duration: 0 } : DEPARTURE }}
            initial={reduced ? { opacity: 1 } : { opacity: 0.6, y: -GAP, scale: SCALE }}
            key={currentKey}
            style={{ zIndex: 1, transformOrigin: "top center" }}
            transition={reduced ? { duration: 0 } : PROMOTION}
          >
            <div ref={content}>{children(front)}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
