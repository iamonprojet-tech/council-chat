// PR-MEM-V2 — Toggle "Mémoire projet V2" via la table settings.
// Default ON ; persiste dans la table settings (clé = boby.memory.v2.enabled).
// Lecture cachée 5s pour éviter un round-trip DB par appel orchestrator.

import { db } from "../db.ts";

const KEY = "boby.memory.v2.enabled";
const CACHE_TTL_MS = 5_000;
let cachedAt = 0;
let cached = true;

function readFromDb(): boolean {
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(KEY) as
      | { value: string }
      | undefined;
    if (!row) return true; // default ON
    return row.value !== "0" && row.value !== "false";
  } catch {
    return true;
  }
}

export function getMemoryV2Toggle(): boolean {
  // Env override (utile pour tests + opérations urgentes)
  if (process.env.BOBY_MEMORY_V2_ENABLED === "0") return false;
  if (process.env.BOBY_MEMORY_V2_ENABLED === "1") return true;
  const now = Date.now();
  if (now - cachedAt < CACHE_TTL_MS) return cached;
  cached = readFromDb();
  cachedAt = now;
  return cached;
}

export function setMemoryV2Toggle(enabled: boolean): void {
  const v = enabled ? "1" : "0";
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(KEY, v);
  cached = enabled;
  cachedAt = Date.now();
}

export function memoryV2SettingsKey(): string {
  return KEY;
}
