// PR-ROCKET v0.95.0 — Scanner logs erreurs.
//
// Lit les ~1000 dernières lignes des logs JSONL du jour courant et compte
// les patterns d'erreur. Si un même pattern (kind="error" + connector ou
// scope) revient >= 3× en moins d'1h, émet un Signal.

import { existsSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { resolve } from "node:path";
import type { Signal } from "../types.ts";
import { dataPath } from "../../data_root.ts";

// Défaut = data/logs (là où logger.ts écrit). Override BOBY_LOG_DIR pour les tests.
const LOG_DIR = process.env.BOBY_LOG_DIR || dataPath("logs");
const PATTERN_THRESHOLD = 3;
const WINDOW_MS = 60 * 60 * 1000;
const TAIL_LINES = 1000;

interface LogEntry {
  ts: string;
  kind: string;
  connector?: string;
  scope?: string;
  error?: string;
  msg?: string;
}

function todayPath(): string {
  const day = new Date().toISOString().slice(0, 10);
  return resolve(LOG_DIR, `${day}.jsonl`);
}

// Fix audit final agy + Gemini : remplace readFileSync (qui fige l'event loop
// sur logs JSONL > quelques MiB) par une lecture des derniers octets via
// pread + fallback split de lignes. Bornée à READ_TAIL_BYTES pour ne jamais
// lire plus que nécessaire, quelle que soit la taille du fichier.
const READ_TAIL_BYTES = 1024 * 1024; // 1 MiB suffit largement pour 1000 lignes JSONL typiques

function readTail(path: string, maxLines: number): LogEntry[] {
  if (!existsSync(path)) return [];
  let fd: number | null = null;
  try {
    const size = statSync(path).size;
    if (size === 0) return [];
    const readSize = Math.min(size, READ_TAIL_BYTES);
    const start = size - readSize;
    fd = openSync(path, "r");
    const buf = Buffer.alloc(readSize);
    readSync(fd, buf, 0, readSize, start);
    // Si on est au milieu d'une ligne, drop la 1re ligne partielle.
    let chunk = buf.toString("utf8");
    if (start > 0) {
      const firstNewline = chunk.indexOf("\n");
      if (firstNewline >= 0) chunk = chunk.slice(firstNewline + 1);
    }
    const lines = chunk.trim().split("\n").slice(-maxLines);
    const out: LogEntry[] = [];
    for (const l of lines) {
      if (!l) continue;
      try {
        const e = JSON.parse(l) as LogEntry;
        if (e && typeof e === "object") out.push(e);
      } catch {
        /* ligne corrompue : skip */
      }
    }
    return out;
  } catch {
    return [];
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export function scanLogs(): Signal[] {
  const path = todayPath();
  const entries = readTail(path, TAIL_LINES);
  if (entries.length === 0) return [];
  const cutoff = Date.now() - WINDOW_MS;

  // Groupe par "pattern" : pour kind=error, on agrège par (connector|scope) + premiers 60 chars de error/msg.
  const buckets = new Map<string, { count: number; sample: string; lastTs: string }>();
  for (const e of entries) {
    if (e.kind !== "error") continue;
    const ts = Date.parse(e.ts ?? "");
    if (!Number.isFinite(ts) || ts < cutoff) continue;
    const who = e.connector ?? e.scope ?? "unknown";
    const what = (e.error ?? e.msg ?? "").slice(0, 60);
    const key = `${who}::${what}`;
    const b = buckets.get(key) ?? { count: 0, sample: what, lastTs: e.ts ?? "" };
    b.count += 1;
    b.lastTs = e.ts ?? b.lastTs;
    buckets.set(key, b);
  }

  const out: Signal[] = [];
  for (const [key, b] of buckets) {
    if (b.count < PATTERN_THRESHOLD) continue;
    const [who] = key.split("::");
    out.push({
      kind: "error_pattern_burst",
      severity: b.count >= 10 ? "high" : "medium",
      summary: `${b.count}× erreurs récurrentes en 1h sur "${who}": ${b.sample}`,
      dedupKey: `error_burst:${who}:${b.sample.slice(0, 24)}`,
      // Action proposée EXÉCUTABLE : recherche web de l'erreur pour aider au
      // diagnostic (tavily.search = low-risk, no-confirm, live). Remplace
      // l'ancien telegram.send_message (mort si Telegram off + simple alerte).
      suggested_workflow: {
        goal: `Diagnostiquer le pattern d'erreur récurrent sur ${who}`,
        summary: `Recherche diagnostic : erreur ${b.count}× sur ${who}`,
        steps: [
          {
            step: 1,
            tool_id: "tavily.search",
            args: {
              query: `${b.sample} cause et résolution`,
              max_results: 5,
            },
            depends_on: [],
          },
        ],
      },
    });
  }
  return out;
}
