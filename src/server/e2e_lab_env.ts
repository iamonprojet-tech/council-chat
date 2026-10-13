// Allowlist d'environnement pour le serveur E2E laboratoire.
// Jamais de copie de process.env : uniquement les clés listées ici.

import { dirname, isAbsolute, join } from "node:path";

export type LabSpawnEnvInput = {
  port: number;
  dbPath: string;
  keychainFile: string;
  editorRoot: string;
  logDir: string;
  auditPath: string;
  workflowsDir: string;
  mediaDir: string;
  projectsRoot: string;
  webDistDir: string;
  nodeV8Coverage?: string;
};

function requireAbsolute(name: string, value: string): string {
  if (typeof value !== "string" || value.length === 0 || !isAbsolute(value)) {
    throw new Error(`${name} doit être un chemin de fichier absolu`);
  }
  return value;
}

export function labSpawnEnv(input: LabSpawnEnvInput): Record<string, string> {
  const portNum = Number(input.port);
  if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) {
    throw new Error("port e2e invalide");
  }
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin",
    NODE_ENV: "test",
    // Omettre HOME ferait revenir homedir() au compte OS réel après le spawn.
    HOME: join(dirname(requireAbsolute("BOBY_DB_PATH", input.dbPath)), "home"),
    COUNCIL_PORT: String(portNum),
    COUNCIL_COOKIE_SECURE: "false",
    BOBY_DB_PATH: requireAbsolute("BOBY_DB_PATH", input.dbPath),
    // BOBY-AUDIT-0009 : sans racine de données, le serveur de laboratoire
    // créait `<cwd>/data` (council.sqlite, logs, media, sandboxes, workflows)
    // dans le DÉPÔT — donc dans le répertoire de données de production quand la
    // campagne tourne depuis le checkout live. On la dérive du répertoire de la
    // base jetable, qui est déjà isolé par construction.
    BOBY_DATA_ROOT: dirname(requireAbsolute("BOBY_DB_PATH", input.dbPath)),
    BOBY_KEYCHAIN_FILE: requireAbsolute("BOBY_KEYCHAIN_FILE", input.keychainFile),
    BOBY_EDITOR_ROOT: requireAbsolute("BOBY_EDITOR_ROOT", input.editorRoot),
    BOBY_LOG_DIR: requireAbsolute("BOBY_LOG_DIR", input.logDir),
    BOBY_AUDIT_JSONL_PATH: requireAbsolute("BOBY_AUDIT_JSONL_PATH", input.auditPath),
    BOBY_WORKFLOWS_DIR: requireAbsolute("BOBY_WORKFLOWS_DIR", input.workflowsDir),
    BOBY_MEDIA_DIR: requireAbsolute("BOBY_MEDIA_DIR", input.mediaDir),
    BOBY_PROJECTS_ROOT: requireAbsolute("BOBY_PROJECTS_ROOT", input.projectsRoot),
    BOBY_WEB_DIST_DIR: requireAbsolute("BOBY_WEB_DIST_DIR", input.webDistDir),
    BOBY_MEMORY_V2_BOOT_INDEX: "0",
    BOBY_EVAL_MODE: "0",
  };
  if (input.nodeV8Coverage) {
    env.NODE_V8_COVERAGE = requireAbsolute("NODE_V8_COVERAGE", input.nodeV8Coverage);
  }
  return env;
}
