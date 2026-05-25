import { useEffect, useRef, useState } from "react";

/**
 * P2.2 — Hook pour limiter la fréquence de mise à jour d'une valeur.
 * Utile pour ReactMarkdown pendant le streaming : re-render toutes les X ms
 * au lieu de chaque micro-chunk, économisant énormément de CPU/DOM.
 */
export function useThrottledValue<T>(value: T, interval = 50): T {
  const [throttledValue, setThrottledValue] = useState<T>(value);
  const lastUpdated = useRef<number>(Date.now());
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const now = Date.now();
    const delta = now - lastUpdated.current;

    if (delta >= interval) {
      setThrottledValue(value);
      lastUpdated.current = now;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    } else if (!timeoutRef.current) {
      timeoutRef.current = setTimeout(() => {
        setThrottledValue(value);
        lastUpdated.current = Date.now();
        timeoutRef.current = null;
      }, interval - delta);
    }
  }, [value, interval]);

  return throttledValue;
}
