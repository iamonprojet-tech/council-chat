// PR-OMEGA PR-1 v0.86.0 — Credentials store AES-256-GCM.
//
// Stockage chiffré des credentials tools (api_key, oauth_token, …).
// Key derivation :
//   1. BOBY_GATEWAY_KEY env (32 bytes hex) → utilisée telle quelle
//   2. Sinon, dérivée au premier boot et rangée dans le coffre de secrets de Boby (Trousseau macOS, ou
//      fichier BOBY_KEYCHAIN_FILE). Une clé trouvée dans settings (key="gateway.master_key") y est déplacée
//      puis retirée de la base ; si le coffre est indisponible, l'ancien rangement en base est gardé.
//
// Algo : AES-256-GCM via node:crypto. IV 12 bytes random, auth tag 16 bytes.
// Format DB : ciphertext_b64 || iv_b64 || auth_tag_b64 séparés.
// JAMAIS de plaintext en log, jamais dans audit, jamais en mémoire au-delà
// du strict nécessaire (caller responsable de zeroize).

import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { db } from "../../db.ts";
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

/** Range la clé dans le coffre et relit pour vérifier. `false` si le coffre est indisponible : rien n'est perdu. */
function putKeyInVault(hex: string): boolean {
  try {
    setSecret(VAULT_ACCOUNT, hex);
    return getSecretStrict(VAULT_ACCOUNT) === hex;
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn(`[gateway/credentials] coffre de secrets indisponible, clé maître gardée en base : ${(e as Error).message}`);
    return false;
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

  // Hors production : le coffre de secrets d'abord, la base (ancien rangement) en repli.
  let vaultKey: string | null = null;
  let vaultError: Error | null = null;
  try {
    vaultKey = getSecretStrict(VAULT_ACCOUNT);
  } catch (e) {
    vaultError = e as Error; // coffre illisible (verrouillé, fichier tronqué) : ce n'est PAS « pas de clé »
  }
  const row = db
    .prepare("SELECT value FROM settings WHERE key = ?")
    .get("gateway.master_key") as { value?: string } | undefined;
  const dbKey = row?.value && KEY_HEX.test(row.value) ? row.value : null;

  if (vaultKey && KEY_HEX.test(vaultKey) && (dbKey === null || dbKey === vaultKey)) {
    // Une copie identique restée en base ne sert plus à rien : la retirer, sinon elle annule le coffre.
    if (dbKey !== null) db.prepare("DELETE FROM settings WHERE key = ?").run("gateway.master_key");
    cachedKey = Buffer.from(vaultKey, "hex");
    return cachedKey;
  }

  if (dbKey && vaultKey && KEY_HEX.test(vaultKey)) {
    // Le coffre porte la clé d'une autre base (même Mac, autre dossier de données) : la clé de CETTE base
    // reste en base, c'est elle qui déchiffre ses secrets. Ne rien écraser, ne rien perdre.
    cachedKey = Buffer.from(dbKey, "hex");
    // eslint-disable-next-line no-console
    console.warn("[gateway/credentials] le coffre porte une autre clé maître : clé de cette base gardée en base (non migrée).");
    return cachedKey;
  }

  if (dbKey) {
    // Migration sans perte : copier dans le coffre, relire, et seulement alors retirer la base.
    cachedKey = Buffer.from(dbKey, "hex");
    if (putKeyInVault(dbKey)) db.prepare("DELETE FROM settings WHERE key = ?").run("gateway.master_key");
    else {
      // eslint-disable-next-line no-console
      console.warn("[gateway/credentials] BOBY_GATEWAY_KEY absente, master key chargée depuis DB (dev only).");
    }
    return cachedKey;
  }

  if (vaultError) {
    // La clé a pu être rangée là, seule : en générer une neuve l'écraserait et rendrait tous les secrets illisibles.
    throw new Error(`coffre de secrets illisible, clé maître non créée pour ne rien écraser : ${vaultError.message}`);
  }

  const fresh = randomBytes(KEY_BYTES);
  const hex = fresh.toString("hex");
  if (!putKeyInVault(hex)) {
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run("gateway.master_key", hex);
    // eslint-disable-next-line no-console
    console.warn("[gateway/credentials] BOBY_GATEWAY_KEY absente, master key fraîche générée et stockée en DB (dev only).");
  }
  cachedKey = fresh;
  return cachedKey;
}

/**
 * Résolveur CANONIQUE de la master key gateway (env-first → prod refuse le
 * fallback DB → dev/test seulement DB). SOURCE UNIQUE partagée par le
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
  cachedKey = null;
}
