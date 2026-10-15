// Bureau v3 (décision D5 de Bibi : « rien de sensible ne sort ») — objet court
// d'un outil pour la bulle du Bureau : nom de fichier SANS chemin, domaine d'une
// URL, ou premier mot d'une commande d'une liste fermée. Liste blanche stricte ;
// au moindre doute : pas d'objet (le client affiche « lit un document »).
// Diffusé sur le WebSocket seulement : jamais en base, journal, Telegram, push.
import { redactText } from "./redact.ts";

const MAX_LEN = 32;

/** Outils dont l'entrée désigne un fichier, et la clé qui porte son chemin. */
const FILE_TOOLS: Record<string, string> = {
  Read: "file_path",
  Edit: "file_path",
  Write: "file_path",
  MultiEdit: "file_path",
  NotebookEdit: "notebook_path",
  "filesystem.read_file": "path",
  "filesystem.read_text_file": "path",
  "filesystem.read_media_file": "path",
  "filesystem.write_file": "path",
  "filesystem.edit_file": "path",
  "filesystem.get_file_info": "path",
};
// Aucun outil agentique de lecture d'URL au catalogue intégré : WebFetch (CLI) seulement.
const URL_TOOLS = new Set(["WebFetch"]);
const COMMANDS = new Set([
  "git", "npm", "npx", "node", "pnpm", "yarn", "tsc", "make", "ls", "cat", "grep", "rg",
  "find", "head", "tail", "wc", "pytest", "python", "python3", "pip", "cargo", "go", "docker",
]);

// Motifs de refus appliqués à l'objet extrait.
const SENSITIVE_FILE = /^\.env|secret|credential|passw|token|^id_(rsa|dsa|ecdsa|ed25519)|\.(pem|key|p12|pfx|kdbx|jks|keystore)$|^\.?(npmrc|netrc|pgpass|htpasswd|ssh)$|^authorized_keys$|^known_hosts$|^auth\.json$/i;
const INTERNAL_HOST = /^localhost$|\.(localhost|local|internal|lan|home|corp|localdomain|intranet)$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LONG_TOKEN = /[A-Za-z0-9]{20,}|[0-9a-f]{16,}/i;

/** Dernier passage commun : charset fermé, longueur bornée, ni courriel, ni numéro, ni jeton. */
function clean(value: string): string | undefined {
  if (value.length === 0 || value.length > MAX_LEN) return undefined;
  if (!/^[A-Za-z0-9._-]+$/.test(value)) return undefined; // exclut aussi « @ », « / », « : », espaces
  if ((value.match(/\d/g) ?? []).length >= 6) return undefined; // numéro de téléphone, identifiant
  if (LONG_TOKEN.test(value)) return undefined;
  if (redactText(value) !== value) return undefined;
  return value;
}

function fileObject(path: unknown): string | undefined {
  if (typeof path !== "string") return undefined;
  const name = path.split(/[\\/]/).pop() ?? "";
  if (SENSITIVE_FILE.test(name)) return undefined;
  return clean(name);
}

function hostObject(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { return undefined; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase();
  // Point final (`nas.local.`) refusé : il contournerait le filtre des hôtes internes.
  if (!host.includes(".") || host.endsWith(".") || IPV4.test(host) || INTERNAL_HOST.test(host)) return undefined;
  return clean(host);
}

function commandObject(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const first = raw.trimStart().split(/\s/, 1)[0] ?? "";
  return COMMANDS.has(first) ? first : undefined;
}

/** Objet court d'un appel d'outil (`toolName` = nom CLI ou identifiant d'outil agentique), ou `undefined`. */
export function bureauObject(toolName: string, input: unknown): string | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const fields = input as Record<string, unknown>;
  if (Object.hasOwn(FILE_TOOLS, toolName)) return fileObject(fields[FILE_TOOLS[toolName]]);
  if (URL_TOOLS.has(toolName)) return hostObject(fields.url);
  if (toolName === "Bash") return commandObject(fields.command);
  return undefined;
}
