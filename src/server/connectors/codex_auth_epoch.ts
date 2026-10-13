import { statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

// Invalide les appels commencés avant une nouvelle cérémonie de connexion.
let epoch = 0;
let generation = randomUUID();
let generationStamp = codexAuthFileStamp();
export function codexAuthEpoch(): number { return epoch; }
export function advanceCodexAuthEpoch(): void {
  epoch++;
  generation = randomUUID();
  generationStamp = codexAuthFileStamp();
}

/** Identifiant public opaque ; aucune métadonnée du fichier d'authentification n'est publiée. */
export function codexConnectionGeneration(): string {
  const stamp = codexAuthFileStamp();
  if (stamp !== generationStamp) {
    generationStamp = stamp;
    generation = randomUUID();
  }
  return generation;
}

/** Métadonnées seulement : aucune lecture, copie ou empreinte du secret. */
export function codexAuthFileStamp(): string {
  try {
    const s = statSync(join(process.env.CODEX_HOME || join(homedir(), ".codex"), "auth.json"));
    return [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":");
  } catch { return "absent"; }
}
