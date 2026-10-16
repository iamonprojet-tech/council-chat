// Connexion automatique à « boby sur ce Mac » : le serveur local lancé par l'app
// a son jeton d'accès dans le Trousseau ; le processus principal l'y lit et ouvre
// la session lui-même. Le jeton ne sort jamais d'ici : ni page, ni URL, ni
// preload, ni journal (seul le motif d'échec est journalisé).

export type LoginOutcome = { ok: true; already: boolean } | { ok: false; reason: string };

export interface LoginDeps {
  /** Jeton du Trousseau, ou `null` s'il n'y est pas (encore). */
  readToken(): Promise<string | null>;
  /** Vrai si la session de l'app est déjà ouverte sur le serveur. */
  signedIn(): Promise<boolean>;
  /** POST /api/auth/login : code HTTP, ou 0 si le serveur ne répond pas. */
  login(token: string): Promise<number>;
  sleep(ms: number): Promise<void>;
}

/** Un serveur tout juste lancé crée son jeton un instant après avoir ouvert son port : on réessaie brièvement. */
export async function autoLogin(deps: LoginDeps, tries = 6, waitMs = 500): Promise<LoginOutcome> {
  let reason = "jeton absent du Trousseau";
  for (let i = 0; i < tries; i++) {
    if (i > 0) await deps.sleep(waitMs);
    if (await deps.signedIn()) return { ok: true, already: true };
    const token = await deps.readToken();
    if (!token) continue;
    const status = await deps.login(token);
    if (status === 200) return { ok: true, already: false };
    reason = status === 0 ? "serveur injoignable" : status === 401 ? "jeton refusé ou expiré" : status === 429 ? "trop de tentatives" : `réponse ${status}`;
    if (status === 401 || status === 429) break; // retenter ne servirait qu'à déclencher le verrouillage anti force brute
  }
  return { ok: false, reason };
}

export const FALLBACK_NOTICE = {
  title: "Connexion automatique impossible",
  body: "Boby démarre, mais la session n'a pas pu s'ouvrir toute seule. Utilise l'écran de connexion de boby avec ton jeton d'accès.",
};
