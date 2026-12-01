// Session perdue (expirée, révoquée, cookie supprimé, jeton changé) : toute réponse 401 de
// l'API de Boby ramène à l'écran de connexion, au lieu de laisser un cockpit vide qui
// affiche « Non authentifié ». Un seul point : fetch est enveloppé une fois pour tous
// les appels (api.ts et les composants qui appellent fetch directement), la WebSocket
// notifie de même quand le serveur la ferme pour ce motif.

export const SESSION_LOST_MESSAGE = "Votre session a expiré : reconnectez-vous. Vos discussions sont conservées.";

const subscribers = new Set<() => void>();

export function onSessionLost(fn: () => void): () => void {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
}

export function notifySessionLost(): void {
  subscribers.forEach((fn) => fn());
}

/** 401 d'une route de l'API hors /api/auth/* (connexion refusée, vérification de session : traitées par leurs écrans). */
export function isSessionLostResponse(url: string, status: number): boolean {
  if (status !== 401) return false;
  let path: string;
  try {
    path = new URL(url, "http://local").pathname;
  } catch {
    return false;
  }
  return path.startsWith("/api/") && !path.startsWith("/api/auth/");
}

/**
 * fetch enveloppé : (1) 401 = session perdue ; (2) la même lecture « /api/... » demandée au même
 * instant par plusieurs écrans ne part qu'une fois (chacun reçoit sa copie de la réponse), ce qui
 * garde un écran à quelques requêtes au lieu de dizaines.
 */
export function guardedFetch(original: typeof fetch): typeof fetch {
  const reads = new Map<string, Promise<Response>>();
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const shareable =
      typeof input === "string" && input.startsWith("/api/") && (init?.method ?? "GET") === "GET" && !init?.signal;
    let res: Response;
    if (shareable) {
      let p = reads.get(url);
      if (!p) {
        const q: Promise<Response> = original(input, init).finally(() => { if (reads.get(url) === q) reads.delete(url); });
        p = q;
        reads.set(url, p);
      }
      res = (await p).clone();
    } else {
      // Une écriture ferme la fusion : une lecture partie avant elle ne répond pas à une lecture demandée après.
      reads.clear();
      try { res = await original(input, init); } finally { reads.clear(); }
    }
    if (isSessionLostResponse(url, res.status)) notifySessionLost();
    return res;
  };
}

let installed = false;
export function installSessionGuard(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.fetch = guardedFetch(window.fetch.bind(window));
}
