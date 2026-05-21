// Accès aux secrets, avec deux backends selon la plateforme :
//   - macOS : Keychain via /usr/bin/security (legacy, comportement v0.x)
//   - Linux : fichier ~/.config/council-chat/secrets.json (mode 0600, dossier 0700)
//
// Aucun secret n'est jamais écrit en clair ailleurs. Sur macOS, `security
// add-generic-password -w <valeur>` expose brièvement la valeur dans argv
// (visible via `ps`) ; acceptable pour un outil strictement local et personnel,
// à ne pas réutiliser tel quel dans un contexte multi-utilisateur.
// Sur Linux la même prudence s'applique : sécurité = permissions FS strictes.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

const SECURITY = "/usr/bin/security";
const SERVICE = "council-chat";

const IS_DARWIN = platform() === "darwin";
const FILE_BACKEND_DIR = join(homedir(), ".config", "council-chat");
const FILE_BACKEND_PATH = join(FILE_BACKEND_DIR, "secrets.json");

function readStore(): Record<string, string> {
  try {
    const raw = readFileSync(FILE_BACKEND_PATH, "utf8");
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
  if (!existsSync(FILE_BACKEND_DIR)) {
    mkdirSync(FILE_BACKEND_DIR, { recursive: true, mode: 0o700 });
  }
  writeFileSync(FILE_BACKEND_PATH, JSON.stringify(store, null, 2), { mode: 0o600 });
  // Re-chmod : writeFileSync `mode` est ignoré si le fichier existe déjà.
  chmodSync(FILE_BACKEND_PATH, 0o600);
}

function storeKey(service: string, account: string): string {
  return `${service}:${account}`;
}

export function setSecret(account: string, value: string): void {
  if (IS_DARWIN) {
    execFileSync(SECURITY, [
      "add-generic-password",
      "-a", account,
      "-s", SERVICE,
      "-w", value,
      "-U", // met à jour si l'entrée existe déjà
    ]);
    return;
  }
  const store = readStore();
  store[storeKey(SERVICE, account)] = value;
  writeStore(store);
}

export function getSecret(account: string): string | null {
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

export function deleteSecret(account: string): void {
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
