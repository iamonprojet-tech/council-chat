// Spec 025 §2.3 : signature des autorisations. K_broker[v] = HKDF-SHA256 (RFC 5869) sur la clé maître de la
// gateway, sel "boby-broker", info "authz-v<v>", 32 octets. Clé, version ou instance absentes = refus.
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { canonicalJson, type JsonValue } from "../continuity/canonical.ts";
import { AUTHORIZATION_TYPES, type AuthorizationType } from "./types.ts";

export const hkdfSha256 = (ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer =>
  Buffer.from(hkdfSync("sha256", ikm, salt, info, length));

export function deriveBrokerKey(masterKey: Buffer, keyVersion: number): Buffer {
  if (!Buffer.isBuffer(masterKey) || masterKey.length < 32) throw new Error("courtier: clé maître absente");
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("courtier: version de clé invalide");
  return hkdfSha256(masterKey, Buffer.from("boby-broker"), Buffer.from(`authz-v${keyVersion}`), 32);
}

export interface AuthorizationClaims {
  authorization_id: string; effect_id: string; envelope_hash: string; type: AuthorizationType;
  not_before: string; not_after: string; approver: Record<string, JsonValue>; instance_id: string;
  key_version: number; restore_epoch: number; revocation_epoch: number;
}

function message(c: AuthorizationClaims): string {
  for (const f of ["authorization_id", "effect_id", "not_before", "not_after"] as const) {
    if (typeof c[f] !== "string" || c[f] === "") throw new Error(`courtier: ${f} absent`);
  }
  if (!/^[0-9a-f]{64}$/.test(c.envelope_hash)) throw new Error("courtier: envelope_hash invalide");
  if (!/^[0-9a-f]{32}$/.test(c.instance_id)) throw new Error("courtier: instance absente");
  if (!AUTHORIZATION_TYPES.includes(c.type)) throw new Error("courtier: type d'autorisation invalide");
  for (const f of ["restore_epoch", "revocation_epoch"] as const) {
    if (!Number.isSafeInteger(c[f]) || c[f] < 0) throw new Error(`courtier: ${f} invalide`);
  }
  const { authorization_id, effect_id, envelope_hash, type, not_before, not_after, approver, instance_id } = c;
  return canonicalJson({ authorization_id, effect_id, envelope_hash, type, not_before, not_after, approver,
    instance_id, key_version: c.key_version, restore_epoch: c.restore_epoch, revocation_epoch: c.revocation_epoch });
}

export function signAuthorization(claims: AuthorizationClaims, masterKey: Buffer): string {
  const key = deriveBrokerKey(masterKey, claims.key_version);
  return createHmac("sha256", key).update(message(claims), "utf8").digest("hex");
}

/** Vérification à temps constant ; toute anomalie (clé, champ, format) = refus. */
export function verifyAuthorization(claims: AuthorizationClaims, signature: string, masterKey: Buffer): boolean {
  try {
    if (typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return false;
    return timingSafeEqual(Buffer.from(signAuthorization(claims, masterKey), "hex"), Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}
