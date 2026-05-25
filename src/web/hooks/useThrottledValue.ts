import { useEffect, useRef, useState } from "react";

/**
 * P2.2 — Throttle d'une valeur changeante (typiquement le `content` d'un
 * message en cours de streaming) à une fréquence max de `interval` ms.
 *
 * Fix cross-audit Kimi : la 1re version avait 2 bugs imbriqués :
 *  - le setTimeout capturait `value` via closure → chunks perdus si value
 *    changeait pendant l'attente ;
 *  - useEffect dépendait de [value] → le cleanup clearTimeout à chaque
 *    changement, donc le timer était constamment annulé/replanifié et le
 *    throttle ne firait jamais quand value changeait plus vite que interval.
 *
 * Pattern correct : ref + setInterval indépendant de value. À chaque
 * render on stocke value dans latestRef ; un seul setInterval fire toutes
 * les `interval` ms et applique la valeur courante de la ref. Pas de
 * dépendance value dans le useEffect → pas de cleanup intempestif.
 */
export function useThrottledValue<T>(value: T, interval = 50): T {
  const [throttledValue, setThrottledValue] = useState<T>(value);
  const latestRef = useRef<T>(value);
  // Capture la dernière valeur à CHAQUE render (pas de closure piégée).
  latestRef.current = value;

  useEffect(() => {
    const id = setInterval(() => {
      // Compare via setState callback pour éviter re-render quand identique.
      setThrottledValue((prev) => (prev === latestRef.current ? prev : latestRef.current));
    }, interval);
    return () => clearInterval(id);
  }, [interval]);

  return throttledValue;
}
