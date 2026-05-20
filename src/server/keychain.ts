// Accès aux secrets via le Keychain macOS (/usr/bin/security).
// Aucun secret n'est jamais écrit en clair sur disque ni dans le repo.
// Note honnêteté : `security add-generic-password -w <valeur>` expose
// brièvement la valeur dans argv (visible via `ps`). Acceptable pour un
// outil strictement local et personnel ; à ne pas réutiliser tel quel
// dans un contexte multi-utilisateur.
import { execFileSync } from "node:child_process";

const SECURITY = "/usr/bin/security";
const SERVICE = "council-chat";

export function setSecret(account: string, value: string): void {
  execFileSync(SECURITY, [
    "add-generic-password",
    "-a", account,
    "-s", SERVICE,
    "-w", value,
    "-U", // met à jour si l'entrée existe déjà
  ]);
}

export function getSecret(account: string): string | null {
  try {
    const out = execFileSync(
      SECURITY,
      ["find-generic-password", "-a", account, "-s", SERVICE, "-w"],
      { encoding: "utf8" },
    );
    return out.trim();
  } catch {
    return null; // entrée absente
  }
}

export function deleteSecret(account: string): void {
  try {
    execFileSync(SECURITY, [
      "delete-generic-password", "-a", account, "-s", SERVICE,
    ]);
  } catch {
    // déjà absent : rien à faire
  }
}

export function keychainAvailable(): boolean {
  try {
    execFileSync(SECURITY, ["help"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Lit un secret depuis un service Keychain quelconque (pas seulement
 * "council-chat"). Pratique pour les clés tierces stockées par
 * l'utilisateur avec leur propre convention de service.
 *
 * Usage typique :
 *   getSecretFromService(process.env.USER, "perplexity-api")
 */
export function getSecretFromService(account: string, service: string): string | null {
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
