// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/card-stack.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
// Repris : une silhouette, départ et promotion. Retirés : le glissé au doigt, la carte de devant retenue ici.
import { AnimatePresence, motion, useIsPresent, useReducedMotion } from "motion/react";
import { type ReactNode, type Ref, useLayoutEffect, useRef, useState } from "react";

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
const PROMOTION = { duration: 0.25, ease: EASE }; // SYSTEME v3 §6 : --dur-4
const DEPARTURE = { duration: 0.18, ease: EASE };

export function CardStack<T>({ items, getKey, children, surfaceClassName }: CardStackProps<T>) {
  const [height, setHeight] = useState(0);
  const front = items[0]; // l'appelant le garde stable (la demande lue) quand d'autres arrivent
  const currentKey = front ? getKey(front) : undefined;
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
            <Present ref={content}>{children(front)}</Present>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Carte qui part : ni focus ni clic, cachée aux lecteurs d'écran (Hermes : `inert`). */
function Present({ children, ref }: { children: ReactNode; ref: Ref<HTMLDivElement> }) {
  const present = useIsPresent();
  return <div aria-hidden={!present || undefined} inert={!present} ref={ref}>{children}</div>;
}
