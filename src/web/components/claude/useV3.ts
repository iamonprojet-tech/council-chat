// Interface v3 active : la classe `v3` posée sur <html> par ClaudeShell
// (réglage `ui.v3.enabled`). Lue sans passer par App, suivie si elle change.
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
