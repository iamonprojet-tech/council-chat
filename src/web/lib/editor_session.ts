import { useCallback, useSyncExternalStore, type SetStateAction } from "react";

interface EditorSession {
  revision: Record<string, unknown>;
  conflict: { original: string; current: string | null } | null;
  openPath: string | null;
  code: string;
  language: string;
  status: string;
  dirty: boolean;
  saving: boolean;
}

// Browser memory only: changing surfaces must not discard a pending edit or save.
// Each entry owns its subscriptions; a late response cannot write another project.
const sessions = new Map<string, ReturnType<typeof createSession>>();
function createSession() {
  return {
    value: { revision: {}, conflict: null, openPath: null,
      code: "// Ouvre un fichier à gauche, ou demande une modif à l'IA à droite.",
      language: "javascript", status: "Prêt", dirty: false, saving: false } as EditorSession,
    listeners: new Set<() => void>(),
    active: true,
  };
}

export function hasUnsavedEditorSessions(): boolean {
  return [...sessions.values()].some(({ value }) => value.dirty || value.saving);
}

export function clearEditorSessions(): void {
  // Responses started before logout may settle later, but cannot revive the cache.
  for (const session of sessions.values()) session.active = false;
  sessions.clear();
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (event) => {
    if (hasUnsavedEditorSessions()) { event.preventDefault(); event.returnValue = ""; }
  });
}

export function useEditorSession(key: string) {
  // Server renders are independent; only browser sessions survive remounts.
  let session = typeof window === "undefined" ? createSession() : sessions.get(key);
  if (!session) { session = createSession(); sessions.set(key, session); }
  const entry = session;
  const subscribe = useCallback((listener: () => void) => {
    entry.listeners.add(listener);
    return () => { entry.listeners.delete(listener); };
  }, [entry]);
  const snapshot = useCallback(() => entry.value, [entry]);
  const value = useSyncExternalStore(subscribe, snapshot, snapshot);
  const update = useCallback(<K extends keyof EditorSession>(field: K, next: SetStateAction<EditorSession[K]>) => {
    if (!entry.active) return;
    const updated = typeof next === "function" ? next(entry.value[field]) : next;
    entry.value = { ...entry.value, [field]: updated };
    for (const listener of entry.listeners) listener();
  }, [entry]);
  return { value, update };
}
