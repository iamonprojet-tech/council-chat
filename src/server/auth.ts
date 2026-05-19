// Authentification applicative locale.
// Le token maître vit dans le Keychain macOS ; les sessions actives sont des
// cookies HttpOnly + SameSite=Strict avec expiration glissante.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { getSecret, setSecret } from "./keychain.ts";

const AUTH_ACCOUNT = "auth-token";

/**
 * Garantit qu'un token d'authentification existe dans le Keychain.
 * Renvoie `created: true` si on vient d'en générer un — l'appelant l'imprime
 * une fois pour permettre à l'utilisateur de le copier dans l'UI.
 */
export function ensureAuthToken(): { token: string; created: boolean } {
  const existing = getSecret(AUTH_ACCOUNT);
  if (existing) return { token: existing, created: false };
  const token = randomBytes(32).toString("base64url");
  setSecret(AUTH_ACCOUNT, token);
  return { token, created: true };
}

/** Comparaison à temps constant pour éviter une side-channel de timing. */
export function verifyAuthToken(provided: string): boolean {
  const stored = getSecret(AUTH_ACCOUNT);
  if (!stored) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(stored);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function rotateAuthToken(): string {
  const token = randomBytes(32).toString("base64url");
  setSecret(AUTH_ACCOUNT, token);
  return token;
}
