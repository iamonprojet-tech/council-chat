// Journalisation append-only au format JSONL.
// Un fichier par jour dans data/logs/. La journalisation ne doit JAMAIS
// faire planter l'application : toute erreur d'écriture est avalée.
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const LOG_DIR = resolve(process.cwd(), "data/logs");
mkdirSync(LOG_DIR, { recursive: true });

export type LogKind =
  | "event"
  | "error"
  | "connector"
  | "orchestrator"
  | "executor"
  | "cooldown";

export function log(kind: LogKind, data: Record<string, unknown>): void {
  const entry = { ts: new Date().toISOString(), kind, ...data };
  const line = JSON.stringify(entry);
  try {
    const day = new Date().toISOString().slice(0, 10);
    appendFileSync(resolve(LOG_DIR, `${day}.jsonl`), line + "\n");
  } catch {
    // on n'interrompt jamais le flux applicatif pour un échec de log
  }
  if (kind === "error") console.error(line);
  else console.log(line);
}
