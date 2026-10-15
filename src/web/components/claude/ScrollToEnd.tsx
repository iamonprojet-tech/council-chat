// Adapté de LibreChat (MIT, © 2026 LibreChat), client/src/components/Chat/Messages/ScrollButton.tsx @ e1dfc10 — voir THIRD_PARTY_NOTICES.md.
// « Aller en bas » : n'apparaît que lorsque la fin du fil sort de la vue. Un
// IntersectionObserver suit la fin du fil (seuil 0,85) ; l'affichage attend
// 150 ms pour ne pas clignoter pendant un défilement. L'entrée (300 ms) et la
// sortie (180 ms) passent par des transitions CSS au lieu de react-transition-group.

import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowDown } from "lucide-react";

const THRESHOLD = 0.85;
const DEBOUNCE_MS = 150;

export function ScrollToEnd({ end }: { end: RefObject<HTMLDivElement | null> }): React.ReactElement {
  const [shown, setShown] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const target = end.current!;
    const box = target.closest(".bclaude__scroll") as HTMLElement;
    const observer = new IntersectionObserver(([entry]) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setShown(!entry.isIntersecting), DEBOUNCE_MS);
    }, { root: box, threshold: THRESHOLD });
    observer.observe(target);
    return () => {
      observer.disconnect();
      clearTimeout(timer.current);
    };
  }, [end]);
  const go = (): void => {
    const box = end.current!.closest(".bclaude__scroll") as HTMLElement;
    const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    box.scrollTo({ top: box.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  };
  return (
    <div className="v2-toend" data-shown={shown}>
      <button type="button" className="v2-toend__btn" aria-label="Aller en bas" tabIndex={shown ? 0 : -1} aria-hidden={!shown} onClick={go}>
        <ArrowDown aria-hidden="true" />
      </button>
    </div>
  );
}
