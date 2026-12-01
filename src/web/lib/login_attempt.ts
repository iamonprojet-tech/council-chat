// Résultat d'une tentative de login côté UI.
// Isolé pour rester testable sans React (node:test, pas de jsdom).

export interface LoginAttemptResult {
  ok: boolean;
  /** Message à afficher à l'utilisateur en cas d'échec. */
  error?: string;
}

export interface LoginResponse {
  ok?: boolean;
  error?: string;
  /** Message humain renvoyé par le serveur (ex. token expiré + procédure). */
  message?: string;
}

/**
 * Exécute le callback de login et normalise l'échec.
 *
 * - Ne jette jamais : un réseau coupé ne doit pas laisser le bouton bloqué.
 * - Préfère `message` (humain) à `error` (code machine, ex. `token_expired`).
 */
export async function runLoginAttempt(
  onLogin: (token: string) => Promise<LoginResponse>,
  token: string,
): Promise<LoginAttemptResult> {
  try {
    const r = await onLogin(token);
    if (r.ok) return { ok: true };
    return {
      ok: false,
      error: r.message ?? r.error ?? "Clé d'accès refusée",
    };
  } catch {
    return {
      ok: false,
      error: "Connexion impossible (réseau ou serveur)",
    };
  }
}
