// Interface v3 active : classe `v3` posée sur <html> par ClaudeShell (`ui.v3.enabled`), suivie si elle change.
import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

const isV3 = (): boolean => document.documentElement.classList.contains("v3");

export function useV3(): boolean {
  return useSyncExternalStore(subscribe, isV3, () => false);
}
