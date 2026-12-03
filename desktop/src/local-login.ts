// Connexion automatique à boby : le processus principal ouvre la session lui-même avec le jeton
// d'accès (Trousseau pour le serveur local lancé par l'app, jeton chiffré par safeStorage pour
// myboby.org), la rouvre quand elle expire et fait tourner le jeton avant ses 30 jours. Le jeton
// ne sort jamais du processus principal : ni page de boby, ni URL, ni preload boby, ni journal
// (seuls les motifs d'échec, jamais le jeton, sont journalisés).

export type LoginOutcome = { ok: true; already: boolean } | { ok: false; reason: string; refused: boolean };
export interface Who {
  authenticated: boolean;
  /** Âge du jeton en jours (whoami), `null` si inconnu. */
  ageDays: number | null;
}

export interface LoginDeps {
  /** Jeton disponible, ou `null` (Trousseau vide, rien d'enregistré). */
  readToken(): Promise<string | null>;
  whoami(): Promise<Who | null>;
  /** POST /api/auth/login : code HTTP, ou 0 si le serveur ne répond pas. */
  login(token: string): Promise<number>;
  sleep(ms: number): Promise<void>;
}

export function reasonOf(status: number): string {
  return status === 0 ? "serveur injoignable" : status === 401 ? "jeton refusé ou expiré" : status === 429 ? "trop de tentatives" : `réponse ${status}`;
}

/** Un serveur tout juste lancé crée son jeton un instant après avoir ouvert son port : on réessaie brièvement. */
export async function autoLogin(deps: LoginDeps, tries = 6, waitMs = 500): Promise<LoginOutcome> {
  let reason = "jeton absent";
  let refused = false;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await deps.sleep(waitMs);
    if ((await deps.whoami())?.authenticated) return { ok: true, already: true };
    const token = await deps.readToken();
    if (!token) continue;
    const status = await deps.login(token);
    if (status === 200) return { ok: true, already: false };
    reason = reasonOf(status);
    if (status === 401 || status === 429) {
      refused = status === 401;
      break; // retenter ne servirait qu'à déclencher le verrouillage anti force brute
    }
  }
  return { ok: false, reason, refused };
}

/** Le jeton expire à 30 jours côté serveur : on le renouvelle bien avant. */
export const ROTATE_AFTER_DAYS = 20;

export type RotateOutcome = { kind: "non" } | { kind: "fait" } | { kind: "echec"; reason: string };

export interface RotateDeps {
  whoami(): Promise<Who | null>;
  /** POST /api/auth/rotate avec la session ouverte : nouveau jeton, ou `null`. */
  rotate(): Promise<string | null>;
  /** Garde le nouveau jeton (chiffré, ou déjà rangé par le serveur dans le Trousseau) ; faux si impossible. */
  save(token: string): Promise<boolean>;
}

export async function rotateIfDue(deps: RotateDeps, afterDays = ROTATE_AFTER_DAYS): Promise<RotateOutcome> {
  const who = await deps.whoami();
  if (!who?.authenticated || who.ageDays === null || who.ageDays < afterDays) return { kind: "non" };
  const token = await deps.rotate();
  if (!token) return { kind: "echec", reason: "rotation refusée par le serveur" };
  return (await deps.save(token)) ? { kind: "fait" } : { kind: "echec", reason: "le nouveau jeton n'a pas pu être enregistré" };
}

export const FALLBACK_NOTICE = {
  title: "Connexion automatique impossible",
  body: "La session n'a pas pu s'ouvrir toute seule. Utilise l'écran de connexion de boby avec ton jeton d'accès.",
};
export const ROTATE_NOTICE = {
  title: "Renouvellement du jeton impossible",
  body: "Le jeton d'accès arrive à expiration et n'a pas pu être renouvelé automatiquement. Sur le serveur : npm run rotate-token, puis saisis le nouveau jeton dans boby.",
};

export interface SubmitDeps {
  /** Origine de la cible courante, ou `null` si la fenêtre de saisie ne correspond plus à rien. */
  origin(): string | null;
  login(origin: string, token: string): Promise<number>;
  save(origin: string, token: string): boolean;
}

/** Saisie du jeton : l'origine est figée avant la première attente ; si la cible change entre-temps, rien n'est enregistré. */
export async function submitToken(deps: SubmitDeps, token: string): Promise<{ kind: "ok"; stored: boolean } | { kind: "refus"; status: number } | { kind: "abandon" }> {
  const origin = deps.origin();
  if (!origin) return { kind: "abandon" };
  const status = await deps.login(origin, token);
  if (status !== 200) return { kind: "refus", status };
  if (deps.origin() !== origin) return { kind: "abandon" };
  return { kind: "ok", stored: deps.save(origin, token) };
}

/** Origine d'une déconnexion volontaire réussie (POST /api/auth/logout → 200), sinon `null`. */
export function logoutOrigin(method: string, url: string, status: number): string | null {
  try {
    const u = new URL(url);
    return method === "POST" && status === 200 && u.pathname === "/api/auth/logout" ? u.origin : null;
  } catch {
    return null;
  }
}

/** Une seule exécution à la fois par clé : les appels concurrents partagent la même promesse. */
export function singleFlight<K>(): (key: K, fn: () => Promise<void>) => Promise<void> {
  const running = new Map<K, Promise<void>>();
  return (key, fn) => {
    const p = running.get(key) ?? fn().finally(() => running.delete(key));
    running.set(key, p);
    return p;
  };
}

/** Échec passager (serveur injoignable ou en erreur 5xx) : on réessaie au prochain contrôle ; le reste (refus, verrouillage) arrête les reprises. */
/** L'ouverture de session n'a pas répondu à temps (fenêtre du Trousseau en attente, réseau d'Electron suspendu) : passager. */
export const DELAI_SESSION = "délai dépassé";
export const isTransient = (reason: string): boolean => reason === reasonOf(0) || reason === DELAI_SESSION || /^réponse 5\d\d$/.test(reason);

/** Attend `p` au plus `ms`, puis rend `sinon` : une attente qui ne répond jamais ne fige plus la fenêtre ni les reconnexions. */
export function auPlus<T>(p: Promise<T>, ms: number, sinon: T): Promise<T> {
  let minuterie: ReturnType<typeof setTimeout> | undefined;
  const delai = new Promise<T>((resolve) => { minuterie = setTimeout(() => resolve(sinon), ms); });
  return Promise.race([p, delai]).finally(() => clearTimeout(minuterie));
}
