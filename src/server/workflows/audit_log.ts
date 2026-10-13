// PR-B v0.89.0 — Audit log JSONL append-only pour workflows.
//
// Mirror double : `audit_events` (hash-chained, SQLite triggers append-only)
// + `data/workflows/audit.log.jsonl` (lecture facile + grep + archivage).

import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { insertAuditEvent } from "../db.ts";
import type { AuditEntry } from "./types.ts";
import { dataPath } from "../data_root.ts";

const AUDIT_DIR = process.env.BOBY_WORKFLOWS_DIR
  ? resolve(process.env.BOBY_WORKFLOWS_DIR)
  : dataPath("workflows");

mkdirSync(AUDIT_DIR, { recursive: true });

const AUDIT_PATH = resolve(AUDIT_DIR, "audit.log.jsonl");

export function appendAudit(entry: AuditEntry): void {
  const line = JSON.stringify(entry) + "\n";
  appendFileSync(AUDIT_PATH, line, "utf8");
  // Mirror dans audit_events (hash-chained)
  insertAuditEvent(`workflows.${entry.kind}`, "workflows", {
    workflow_id: entry.workflow_id,
    ...entry.payload,
  });
}

export function auditPath(): string {
  return AUDIT_PATH;
}
