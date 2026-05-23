// Authentification applicative locale.
// Le token maître vit dans le Keychain macOS ; les sessions actives sont des
// cookies HttpOnly + SameSite=Strict avec expiration glissante.
//
// AH2 (audit auth v0.4) : le token a aussi une date de création stockée à
// part dans le Keychain (`auth-token-created-at`). Au-delà de 30 jours, on
// demande à Bibi de rotater via POST /api/auth/rotate.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { getSecret, setSecret } from "./keychain.ts";

const AUTH_ACCOUNT = "auth-token";
const AUTH_CREATED_AT_ACCOUNT = "auth-token-created-at";

/** Durée max de vie d'un token avant rotation forcée (AH2). */
export const TOKEN_MAX_AGE_DAYS = 30;
const MS_PER_DAY = 24 * 3600 * 1000;

/**
 * Garantit qu'un token d'authentification existe dans le Keychain.
 * Renvoie `created: true` si on vient d'en générer un — l'appelant l'imprime
 * une fois pour permettre à l'utilisateur de le copier dans l'UI.
 *
 * Si un token existe sans date associée (migration depuis v<AH2), on
 * écrit la date courante : on ne va pas casser une install existante,
 * mais à partir de maintenant l'expiration commence à courir.
 */
export function ensureAuthToken(): { token: string; created: boolean } {
  const existing = getSecret(AUTH_ACCOUNT);
  if (existing) {
    if (!getSecret(AUTH_CREATED_AT_ACCOUNT)) {
      setSecret(AUTH_CREATED_AT_ACCOUNT, new Date().toISOString());
    }
    return { token: existing, created: false };
  }
  const token = randomBytes(32).toString("base64url");
  setSecret(AUTH_ACCOUNT, token);
  setSecret(AUTH_CREATED_AT_ACCOUNT, new Date().toISOString());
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

/** Régénère le token et met à jour la date de création (AH2). */
export function rotateAuthToken(): string {
  const token = randomBytes(32).toString("base64url");
  setSecret(AUTH_ACCOUNT, token);
  setSecret(AUTH_CREATED_AT_ACCOUNT, new Date().toISOString());
  return token;
}

/**
 * Âge du token courant, en jours. `null` si aucun token n'existe ou si la
 * date de création n'a jamais été enregistrée (cas pathologique très court
 * couvert par `ensureAuthToken`).
 */
export function getAuthTokenAgeDays(): number | null {
  const createdAtRaw = getSecret(AUTH_CREATED_AT_ACCOUNT);
  if (!createdAtRaw) return null;
  const createdAt = Date.parse(createdAtRaw);
  if (!Number.isFinite(createdAt)) return null;
  return (Date.now() - createdAt) / MS_PER_DAY;
}

/** True si le token a dépassé `TOKEN_MAX_AGE_DAYS`. */
export function isAuthTokenExpired(): boolean {
  const ageDays = getAuthTokenAgeDays();
  if (ageDays === null) return false; // pas de date → on ne bloque pas (cas migration ultra-corner)
  return ageDays > TOKEN_MAX_AGE_DAYS;
}
