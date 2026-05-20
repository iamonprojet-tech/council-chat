// Journalisation append-only au format JSONL.
// Un fichier par jour dans data/logs/. La journalisation ne doit JAMAIS
// faire planter l'application : toute erreur d'écriture est avalée.
// Tout secret patternisé est masqué AVANT écriture (redactor central).
import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { redactDeep } from "./redact.ts";

const LOG_DIR = resolve(process.cwd(), "data/logs");
// Audit Codex P0 : dossier 0700 + fichiers 0600. Avant : 0755/0644 par
// défaut, lisible par tout autre user local. Le log peut contenir des
// payloads applicatifs (redactés mais sensibles tout de même).
mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
try { chmodSync(LOG_DIR, 0o700); } catch { /* ok */ }

export type LogKind =
  | "event"
  | "error"
  | "connector"
  | "orchestrator"
  | "executor"
  | "cooldown"
  | "audit"
  | "auth";

export function log(kind: LogKind, data: Record<string, unknown>): void {
  // Redaction systématique avant toute écriture.
  const safe = redactDeep(data);
  const entry = { ts: new Date().toISOString(), kind, ...safe };
  const line = JSON.stringify(entry);
  try {
    const day = new Date().toISOString().slice(0, 10);
    const logPath = resolve(LOG_DIR, `${day}.jsonl`);
    appendFileSync(logPath, line + "\n");
    // Best-effort : assure le 0600 même si le fichier vient juste d'être
    // créé (audit Codex P0). Idempotent quand déjà tight.
    try { chmodSync(logPath, 0o600); } catch { /* ok */ }
  } catch {
    // on n'interrompt jamais le flux applicatif pour un échec de log
  }
  if (kind === "error") console.error(line);
  else console.log(line);
}
