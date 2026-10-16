// Clés API saisies depuis « Ajouter une IA » : chiffrées (AES-256-GCM) dans le coffre
// existant de boby (mcp/gateway/credentials.ts), jamais en clair ni dans les journaux.
// Une variable d'environnement du serveur garde la priorité sur la clé saisie.
import { deleteCredential, getCredentialValue, storeCredential } from "../mcp/gateway/credentials.ts";

const OWNER = "instance";
const FIELD = "api_key";
const service = (iaId: string): string => `ia:${iaId}`;

export function storedApiKey(iaId: string): string {
  try { return getCredentialValue(OWNER, service(iaId), FIELD) ?? ""; } catch { return ""; }
}
export function saveApiKey(iaId: string, key: string): void {
  storeCredential({ user_id: OWNER, service_name: service(iaId), field_name: FIELD, value: key });
}
export function removeApiKey(iaId: string): boolean {
  return deleteCredential(OWNER, service(iaId), FIELD);
}

/** Forme acceptable d'une clé collée : une seule ligne, sans espace, de 8 à 400 caractères. */
export function isPlausibleApiKey(key: unknown): key is string {
  return typeof key === "string" && /^[\x21-\x7e]{8,400}$/u.test(key);
}
