// Adapté de LibreChat (MIT, © 2026 LibreChat), client/src/components/Chat/Messages/Elapsed.tsx @ e1dfc10 — voir THIRD_PARTY_NOTICES.md.
// Temps écoulé sous la réponse en cours. La minuterie (une seconde) vit dans ce
// composant : le fil, redessiné à chaque morceau de texte, ne l'est pas pour
// elle. Lecture compacte masquée aux lecteurs d'écran au profit d'une phrase ;
// ni l'une ni l'autre n'est une région `aria-live` : le décompte ne s'annonce pas.

import { memo, useEffect, useState } from "react";
import { formatElapsed } from "../../lib/discuter_v2.ts";

const elapsedSeconds = (start: number): number => Math.max(0, Math.floor((Date.now() - start) / 1000));

/** Compte depuis `start`, ou depuis l'affichage quand le début n'est pas connu. */
export const Elapsed = memo(function Elapsed({ start: startAt }: { start?: number }) {
  const [mountTime] = useState(() => Date.now());
  const start = startAt ?? mountTime;
  const [seconds, setSeconds] = useState(() => elapsedSeconds(start));
  useEffect(() => {
    setSeconds(elapsedSeconds(start));
    const id = setInterval(() => setSeconds(elapsedSeconds(start)), 1000);
    return () => clearInterval(id);
  }, [start]);
  const text = formatElapsed(seconds);
  return (
    <span className="v2-elapsed">
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">depuis {text.replace(/ s$/, " secondes").replace(" min ", " minutes ")}</span>
    </span>
  );
});
