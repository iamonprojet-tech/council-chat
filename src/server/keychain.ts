// Accès aux secrets, avec deux backends selon la plateforme :
//   - macOS : Keychain via /usr/bin/security (legacy, comportement v0.x)
//   - Linux : fichier ~/.config/council-chat/secrets.json (mode 0600, dossier 0700)
//     Sauf si BOBY_KEYCHAIN_FILE (chemin absolu) est défini hors production :
//     le backend ne lit/écrit alors que ce fichier. Interdit si NODE_ENV=production.
//
// Aucun secret n'est jamais écrit en clair ailleurs. Sur macOS, `security
// add-generic-password -w <valeur>` expose brièvement la valeur dans argv
// (visible via `ps`) ; acceptable pour un outil strictement local et personnel,
// à ne pas réutiliser tel quel dans un contexte multi-utilisateur.
// Sur Linux la même prudence s'applique : sécurité = permissions FS strictes.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const SECURITY = "/usr/bin/security";
const SERVICE = "council-chat";

const IS_DARWIN = platform() === "darwin";
const FILE_BACKEND_DIR = join(homedir(), ".config", "council-chat");
const FILE_BACKEND_PATH = join(FILE_BACKEND_DIR, "secrets.json");

export function keychainUsesFileBackend(): boolean {
  const override = process.env.BOBY_KEYCHAIN_FILE;
  if (override !== undefined) {
    assertKeychainOverrideAllowed();
    return true;
  }
  if (process.env.NODE_ENV === "test") {
    throw new Error("tests : BOBY_KEYCHAIN_FILE requis, coffre réel interdit");
  }
  return false;
}

function assertKeychainOverrideAllowed(): void {
  const override = process.env.BOBY_KEYCHAIN_FILE;
  if (override === undefined) return;
  if (process.env.NODE_ENV === "production") {
    throw new Error("BOBY_KEYCHAIN_FILE interdit en NODE_ENV=production");
  }
  if (override === "" || !isAbsolute(override)) {
    throw new Error("BOBY_KEYCHAIN_FILE doit être un chemin de fichier absolu");
  }
}

function fileBackendPaths(): { dir: string; file: string } {
  assertKeychainOverrideAllowed();
  const override = process.env.BOBY_KEYCHAIN_FILE;
  if (override !== undefined) {
    return { dir: dirname(override), file: override };
  }
  return { dir: FILE_BACKEND_DIR, file: FILE_BACKEND_PATH };
}

function readStore(): Record<string, string> {
  try {
    const raw = readFileSync(fileBackendPaths().file, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
    return {};
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, string>): void {
  const { dir, file } = fileBackendPaths();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  writeFileSync(file, JSON.stringify(store, null, 2), { mode: 0o600 });
  // Re-chmod : writeFileSync `mode` est ignoré si le fichier existe déjà.
  chmodSync(file, 0o600);
}

function storeKey(service: string, account: string): string {
  return `${service}:${account}`;
}

export function setSecret(account: string, value: string): void {
  if (keychainUsesFileBackend()) {
    const store = readStore();
    store[storeKey(SERVICE, account)] = value;
    writeStore(store);
    return;
  }
  assertKeychainOverrideAllowed();
  if (IS_DARWIN) {
    try {
      execFileSync(SECURITY, [
        "add-generic-password", "-a", account, "-s", SERVICE, "-w", value, "-U",
      ], { stdio: "ignore" });
    } catch {
      // Le message natif peut inclure tous les arguments de la commande.
      throw new Error("KEYCHAIN_WRITE_FAILED");
    }
    return;
  }
  const store = readStore();
  store[storeKey(SERVICE, account)] = value;
  writeStore(store);
}

export function getSecret(account: string): string | null {
  if (keychainUsesFileBackend()) {
    const store = readStore();
    return store[storeKey(SERVICE, account)] ?? null;
  }
  assertKeychainOverrideAllowed();
  if (IS_DARWIN) {
    try {
      const out = execFileSync(
        SECURITY,
        ["find-generic-password", "-a", account, "-s", SERVICE, "-w"],
        { encoding: "utf8" },
      );
      return out.trim();
    } catch {
      return null;
    }
  }
  const store = readStore();
  return store[storeKey(SERVICE, account)] ?? null;
}

/** Comme `getSecret`, mais un coffre illisible lève au lieu de passer pour une absence. */
export function getSecretStrict(account: string): string | null {
  if (keychainUsesFileBackend() || !IS_DARWIN) {
    const { file } = fileBackendPaths();
    let store: unknown;
    try {
      store = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw new Error("KEYCHAIN_READ_FAILED");
    }
    if (store === null || typeof store !== "object" || Array.isArray(store)) throw new Error("coffre illisible");
    const value = (store as Record<string, unknown>)[storeKey(SERVICE, account)];
    if (value !== undefined && typeof value !== "string") throw new Error("coffre illisible");
    return value ?? null;
  }
  try {
    return execFileSync(SECURITY, ["find-generic-password", "-a", account, "-s", SERVICE, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (error) {
    if ((error as { status?: number }).status === 44) return null; // errSecItemNotFound
    throw new Error("KEYCHAIN_READ_FAILED");
  }
}

export function deleteSecret(account: string): void {
  if (keychainUsesFileBackend()) {
    const store = readStore();
    delete store[storeKey(SERVICE, account)];
    writeStore(store);
    return;
  }
  assertKeychainOverrideAllowed();
  if (IS_DARWIN) {
    try {
      execFileSync(SECURITY, [
        "delete-generic-password", "-a", account, "-s", SERVICE,
      ]);
    } catch {
      // déjà absent : rien à faire
    }
    return;
  }
  const store = readStore();
  delete store[storeKey(SERVICE, account)];
  writeStore(store);
}

export function keychainAvailable(): boolean {
  if (keychainUsesFileBackend()) return true;
  assertKeychainOverrideAllowed();
  if (IS_DARWIN) {
    try {
      execFileSync(SECURITY, ["help"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  }
  // Linux : backend fichier toujours disponible
  return true;
}

/**
 * Lit un secret depuis un service Keychain quelconque (pas seulement
 * "council-chat"). Pratique pour les clés tierces stockées par
 * l'utilisateur avec leur propre convention de service.
 *
 * Usage typique :
 *   getSecretFromService(process.env.USER, "perplexity-api")
 *
 * Sur Linux, lit dans le même store JSON sous la clé `${service}:${account}`.
 */
export function getSecretFromService(account: string, service: string): string | null {
  if (keychainUsesFileBackend()) {
    const store = readStore();
    return store[storeKey(service, account)] ?? null;
  }
  assertKeychainOverrideAllowed();
  if (IS_DARWIN) {
    try {
      const out = execFileSync(
        SECURITY,
        ["find-generic-password", "-a", account, "-s", service, "-w"],
        { encoding: "utf8" },
      );
      return out.trim();
    } catch {
      return null;
    }
  }
  const store = readStore();
  return store[storeKey(service, account)] ?? null;
}
