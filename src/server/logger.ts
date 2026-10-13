// Journalisation append-only au format JSONL.
// Un fichier par jour dans data/logs/. La journalisation ne doit JAMAIS
// faire planter l'application : toute erreur d'écriture est avalée.
// Tout secret patternisé est masqué AVANT écriture (redactor central).
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { redactDeep } from "./redact.ts";
import { dataPath } from "./data_root.ts";

// Défaut = data/logs. Override BOBY_LOG_DIR : isole les logs des tests (sinon
// la suite écrivait dans le data/logs PROD → polluait l'observabilité ET
// déclenchait de faux signaux "error burst" du daemon autonomie qui lit ce dir).
const LOG_DIR = process.env.BOBY_LOG_DIR || dataPath("logs");
mkdirSync(LOG_DIR, { recursive: true });

export type LogKind =
  | "event"
  | "error"
  | "connector"
  | "orchestrator"
  | "executor"
  | "cooldown"
  | "audit"
  | "auth"
  | "classroom"
  | "terminal"
  // PR-AGENCY v0.93.0
  | "workflow.proposed"
  | "workflow.proposal.reject"
  | "workflow.proposal.exception"
  // Session nuit 28-mai — auto-approve tier
  | "workflow.auto_approved.execute.error"
  // Hardening 28-mai — 2nd round LLM follow-up auto
  | "workflow.followup.error"
  // P1 v1 (frontier) — boucle agentique self-healing
  | "agentic"
  // Boby builder — moteur multi-IA générique (mode 'projet')
  | "engine"
  // Garde anti-injection indirecte sur les sorties d'outils (item #1)
  | "security"
  // Boby v1 étape 7 — containment egress (observabilité ; enforcement = drop-in systemd)
  | "sandbox.egress";

export function log(kind: LogKind, data: Record<string, unknown>): void {
  // Redaction systématique avant toute écriture.
  const safe = redactDeep(data);
  const entry = { ts: new Date().toISOString(), kind, ...safe };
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
