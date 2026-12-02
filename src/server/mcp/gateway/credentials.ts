// PR-OMEGA PR-1 v0.86.0 — Credentials store AES-256-GCM.
//
// Stockage chiffré des credentials tools (api_key, oauth_token, …).
// Key derivation :
//   1. BOBY_GATEWAY_KEY env (32 bytes hex) → utilisée telle quelle
//   2. Sinon, dérivée au premier boot et rangée dans le coffre de secrets de Boby (Trousseau macOS, ou
//      fichier BOBY_KEYCHAIN_FILE). Une clé trouvée dans settings (key="gateway.master_key") y est déplacée
//      puis retirée de la base après relecture. Une migration en attente conserve la copie existante.
//      Une clé neuve exige un coffre accessible en écriture et en lecture.
//
// Algo : AES-256-GCM via node:crypto. IV 12 bytes random, auth tag 16 bytes.
// Format DB : ciphertext_b64 || iv_b64 || auth_tag_b64 séparés.
// JAMAIS de plaintext en log, jamais dans audit, jamais en mémoire au-delà
// du strict nécessaire (caller responsable de zeroize).

import { createCipheriv, createDecipheriv, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "../../db.ts";
import { log } from "../../logger.ts";
import { getSecretStrict, setSecret } from "../../keychain.ts";

const ALGO = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
// Longueur d'auth tag GCM explicite (semgrep gcm-no-tag-length) : rejette
// tout tag tronqué, qui affaiblirait l'authentification du chiffré.
const TAG_BYTES = 16;

let cachedKey: Buffer | null = null;

const VAULT_ACCOUNT = "gateway-master-key";
const KEY_HEX = /^[0-9a-fA-F]{64}$/;

type VaultFailure = "vault_read_failed" | "vault_write_failed" | "vault_verification_failed" | "vault_conflict" | "database_cleanup_failed";
let lastMigrationWarning: VaultFailure | null = null;

function sameKey(first: string, second: string): boolean {
  return KEY_HEX.test(first) && KEY_HEX.test(second)
    && timingSafeEqual(Buffer.from(first, "hex"), Buffer.from(second, "hex"));
}

/** Seuls des codes constants quittent cette frontière, jamais le diagnostic du sous-processus. */
function putKeyInVault(hex: string): VaultFailure | null {
  try {
    setSecret(VAULT_ACCOUNT, hex);
  } catch {
    return "vault_write_failed";
  }
  try {
    const stored = getSecretStrict(VAULT_ACCOUNT);
    return stored !== null && sameKey(stored, hex) ? null : "vault_verification_failed";
  } catch {
    return "vault_verification_failed";
  }
}

/** Une clé maître valide existe-t-elle déjà (env, coffre ou base) ? Ne crée rien. */
export function hasGatewayMasterKey(): boolean {
  if (KEY_HEX.test(process.env.BOBY_GATEWAY_KEY ?? "")) return true;
  try {
    if (KEY_HEX.test(getSecretStrict(VAULT_ACCOUNT) ?? "")) return true;
  } catch { /* coffre illisible : la base reste à regarder */ }
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("gateway.master_key") as { value?: string } | undefined;
  return KEY_HEX.test(row?.value ?? "");
}

function loadOrCreateMasterKey(): Buffer {
  if (cachedKey) return cachedKey;

  const envKey = process.env.BOBY_GATEWAY_KEY;
  if (envKey && KEY_HEX.test(envKey)) {
    cachedKey = Buffer.from(envKey, "hex");
    return cachedKey;
  }

  // Brief 1 v0.89.4 / Codex MAJOR fix — en prod, refuser le fallback DB.
  // Stocker la master key dans la même DB que les ciphertexts annule la
  // protection en cas de vol de DB. En prod, BOBY_GATEWAY_KEY (env) est
  // OBLIGATOIRE (cf docs/runbooks/secrets-setup.md).
  if (process.env.NODE_ENV === "production") {
    // eslint-disable-next-line no-console
    console.error(
      "FATAL: BOBY_GATEWAY_KEY required in production. " +
        "Generate one with: openssl rand -hex 32 — then add to Doppler / .env. " +
        "Cf docs/runbooks/secrets-setup.md.",
    );
    process.exit(1);
  }

  // Ancienne copie SQLite : la garder tant qu'une copie identique n'a pas été relue.
  let vaultKey: string | null = null;
  let issue: VaultFailure | null = null;
  try {
    vaultKey = getSecretStrict(VAULT_ACCOUNT);
  } catch {
    issue = "vault_read_failed";
  }
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get("gateway.master_key") as { value?: string } | undefined;
  const dbKey = row?.value && KEY_HEX.test(row.value) ? row.value : null;

  if (dbKey) {
    if (!issue && vaultKey !== null && !sameKey(dbKey, vaultKey)) issue = "vault_conflict";
    if (!issue && vaultKey === null) issue = putKeyInVault(dbKey);
    if (!issue) {
      let changed = false;
      try {
        const removed = db.prepare("DELETE FROM settings WHERE key = ? AND value = ?").run("gateway.master_key", dbKey);
        changed = !removed.changes && Boolean(db.prepare("SELECT 1 FROM settings WHERE key = ?").get("gateway.master_key"));
      } catch {
        issue = "database_cleanup_failed";
      }
      if (changed) throw new Error("Clé maître modifiée pendant la migration : relire le coffre et la base.");
    }
    if (issue) {
      if (lastMigrationWarning !== issue) {
        log("security", { event: "gateway.master_key.storage", state: "migration_pending", code: issue });
        lastMigrationWarning = issue;
      }
      // Aucune mise en cache du repli : réessayer après le déverrouillage du coffre.
      return Buffer.from(dbKey, "hex");
    }
    lastMigrationWarning = null;
    log("security", { event: "gateway.master_key.storage", state: "migrated", code: "vault_verified" });
    cachedKey = Buffer.from(dbKey, "hex");
    return cachedKey;
  }

  if (issue || (vaultKey !== null && !KEY_HEX.test(vaultKey))) {
    throw new Error("coffre de secrets illisible, clé maître non créée (vault_read_failed)");
  }
  if (vaultKey !== null) {
    cachedKey = Buffer.from(vaultKey, "hex");
    return cachedKey;
  }
  const fresh = randomBytes(KEY_BYTES);
  const failure = putKeyInVault(fresh.toString("hex"));
  if (failure) {
    fresh.fill(0);
    throw new Error(`coffre de secrets indisponible, clé maître non créée (${failure})`);
  }
  cachedKey = fresh;
  return cachedKey;
}

/**
 * Résolveur CANONIQUE de la master key gateway (env-first → prod refuse le
 * repli DB → hors production, migration des clés historiques). SOURCE UNIQUE partagée par le
 * chiffrement des credentials ET la signature HMAC des human_confirm
 * (`human_confirm.ts`) : les deux DOIVENT dériver la MÊME clé, sinon un
 * ciphertext et une signature seraient incohérents. Avant ce partage,
 * `human_confirm` lisait `settings("gateway.master_key")` AVANT l'env (audit
 * Codex HIGH-2) — une clé écrite en DB (ex. pollution de test) primait sur
 * l'env, et en prod le fallback DB n'était jamais refusé. Déléguer ici corrige
 * l'ordre et applique le verrou prod en un seul endroit.
 */
export function getGatewayMasterKey(): Buffer {
  return loadOrCreateMasterKey();
}

export interface EncryptedField {
  ciphertext_b64: string;
  iv_b64: string;
  auth_tag_b64: string;
}

export function encryptValue(plaintext: string): EncryptedField {
  if (typeof plaintext !== "string") {
    throw new TypeError("encryptValue: plaintext must be a string");
  }
  const key = loadOrCreateMasterKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGO, key, iv, { authTagLength: TAG_BYTES });
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext_b64: ct.toString("base64"),
    iv_b64: iv.toString("base64"),
    auth_tag_b64: tag.toString("base64"),
  };
}

export function decryptValue(field: EncryptedField): string {
  const key = loadOrCreateMasterKey();
  const iv = Buffer.from(field.iv_b64, "base64");
  const tag = Buffer.from(field.auth_tag_b64, "base64");
  const ct = Buffer.from(field.ciphertext_b64, "base64");
  const decipher = createDecipheriv(ALGO, key, iv, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString("utf8");
}

export interface CredentialRow {
  id: string;
  user_id: string;
  service_name: string;
  field_name: string;
  scopes: string[];
  created_at: string;
  updated_at: string;
  expires_at: string | null;
}

export interface StoreCredentialInput {
  user_id: string;
  service_name: string;
  field_name: string;
  value: string;
  scopes?: string[];
  expires_at?: string | null;
}

export function storeCredential(input: StoreCredentialInput): CredentialRow {
  const enc = encryptValue(input.value);
  const now = new Date().toISOString();
  const existing = db
    .prepare(
      "SELECT id, created_at FROM tools_credentials WHERE user_id=? AND service_name=? AND field_name=?",
    )
    .get(input.user_id, input.service_name, input.field_name) as
      | { id: string; created_at: string }
      | undefined;

  if (existing) {
    db.prepare(
      `UPDATE tools_credentials
       SET ciphertext_b64=?, iv_b64=?, auth_tag_b64=?, scopes=?, updated_at=?, expires_at=?, version=version+1
       WHERE id=?`,
    ).run(
      enc.ciphertext_b64,
      enc.iv_b64,
      enc.auth_tag_b64,
      JSON.stringify(input.scopes ?? []),
      now,
      input.expires_at ?? null,
      existing.id,
    );
    return {
      id: existing.id,
      user_id: input.user_id,
      service_name: input.service_name,
      field_name: input.field_name,
      scopes: input.scopes ?? [],
      created_at: existing.created_at,
      updated_at: now,
      expires_at: input.expires_at ?? null,
    };
  }

  const id = randomUUID();
  db.prepare(
    `INSERT INTO tools_credentials
       (id, user_id, service_name, field_name, ciphertext_b64, iv_b64, auth_tag_b64, scopes, created_at, updated_at, expires_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    input.user_id,
    input.service_name,
    input.field_name,
    enc.ciphertext_b64,
    enc.iv_b64,
    enc.auth_tag_b64,
    JSON.stringify(input.scopes ?? []),
    now,
    now,
    input.expires_at ?? null,
  );
  return {
    id,
    user_id: input.user_id,
    service_name: input.service_name,
    field_name: input.field_name,
    scopes: input.scopes ?? [],
    created_at: now,
    updated_at: now,
    expires_at: input.expires_at ?? null,
  };
}

export function getCredentialValue(
  user_id: string,
  service_name: string,
  field_name: string,
): string | null {
  const row = db
    .prepare(
      `SELECT ciphertext_b64, iv_b64, auth_tag_b64, scopes
       FROM tools_credentials
       WHERE user_id=? AND service_name=? AND field_name=?`,
    )
    .get(user_id, service_name, field_name) as
      | { ciphertext_b64: string; iv_b64: string; auth_tag_b64: string; scopes: string }
      | undefined;
  if (!row || isBrokerScoped(row.scopes)) return null;
  try {
    return decryptValue(row);
  } catch {
    return null;
  }
}

// Spec 025 §6.1 : une portée `broker:*` ne sort que par la capacité privée du courtier (patron WeakSet de
// human_confirm.ts), émise une seule fois à `broker/secrets.ts`. Ce contrôle évite une erreur de code ; il ne
// protège pas d'un code qui tourne dans le processus avec la clé maître (§6.3).
const brokerCapabilities = new WeakSet<object>();
let brokerCapabilityIssued = false;

function isBrokerScoped(scopesJson: string): boolean {
  try {
    const scopes = JSON.parse(scopesJson) as unknown;
    return !Array.isArray(scopes) || scopes.some((s) => typeof s !== "string" || s.startsWith("broker:"));
  } catch {
    return true; // portées illisibles : refus
  }
}

export function claimBrokerCredentialCapability(): object {
  if (brokerCapabilityIssued) throw new Error("capacité du courtier déjà émise");
  brokerCapabilityIssued = true;
  const capability = Object.freeze({});
  brokerCapabilities.add(capability);
  return capability;
}

export interface BrokerCredential { value: string; credential_id: string; version: number }

function brokerCredentialRow(capability: object, user_id: string, service_name: string, field_name: string, scope: string) {
  if (!brokerCapabilities.has(capability)) throw new Error("capacité du courtier invalide");
  const row = db.prepare(
    `SELECT id, version, scopes, ciphertext_b64, iv_b64, auth_tag_b64 FROM tools_credentials
     WHERE user_id=? AND service_name=? AND field_name=?`,
  ).get(user_id, service_name, field_name) as
    | { id: string; version: number; scopes: string; ciphertext_b64: string; iv_b64: string; auth_tag_b64: string }
    | undefined;
  return !row || !(JSON.parse(row.scopes) as unknown[]).includes(scope) ? null : row;
}

/** Identifiant et version seulement, sans déchiffrer le jeton (compte d'une proposition, spec 025 §2.1). */
export function getBrokerCredentialVersion(capability: object, user_id: string, service_name: string, field_name: string,
  scope: string): Omit<BrokerCredential, "value"> | null {
  const row = brokerCredentialRow(capability, user_id, service_name, field_name, scope);
  return row === null ? null : { credential_id: row.id, version: Number(row.version) };
}

export function getBrokerCredential(capability: object, user_id: string, service_name: string, field_name: string,
  scope: string): BrokerCredential | null {
  const row = brokerCredentialRow(capability, user_id, service_name, field_name, scope);
  if (row === null) return null;
  try {
    return { value: decryptValue(row), credential_id: row.id, version: Number(row.version) };
  } catch {
    return null;
  }
}

export function listCredentialsForUser(user_id: string): CredentialRow[] {
  const rows = db
    .prepare(
      `SELECT id, user_id, service_name, field_name, scopes, created_at, updated_at, expires_at
       FROM tools_credentials WHERE user_id=? ORDER BY service_name, field_name`,
    )
    .all(user_id) as {
      id: string;
      user_id: string;
      service_name: string;
      field_name: string;
      scopes: string;
      created_at: string;
      updated_at: string;
      expires_at: string | null;
    }[];
  return rows.map((r) => ({
    id: r.id,
    user_id: r.user_id,
    service_name: r.service_name,
    field_name: r.field_name,
    scopes: safeParseArr(r.scopes),
    created_at: r.created_at,
    updated_at: r.updated_at,
    expires_at: r.expires_at,
  }));
}

export function deleteCredential(
  user_id: string,
  service_name: string,
  field_name: string,
): boolean {
  const r = db
    .prepare(
      "DELETE FROM tools_credentials WHERE user_id=? AND service_name=? AND field_name=?",
    )
    .run(user_id, service_name, field_name);
  return r.changes > 0;
}

function safeParseArr(s: string): string[] {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function _resetKeyCacheForTest(): void {
  lastMigrationWarning = null;
  cachedKey = null;
}
