// PR74 — Persistance d'état MCP par conversation.
//
// Stocke dans SQLite (table mcp_conv_state) :
//   - quels serveurs sont activés pour quelle conv
//   - quels scopes ont été accordés
//
// Schéma idempotent au boot. Pas de migration externe nécessaire.

import { db } from "../../db.ts";
import type { McpServerId } from "./types.ts";
import { FilesystemAdapter } from "./adapters/filesystem.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS mcp_conv_state (
    conversation_id TEXT NOT NULL,
    server          TEXT NOT NULL,
    enabled         INTEGER NOT NULL DEFAULT 0,
    granted_scopes  TEXT NOT NULL DEFAULT '[]',
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (conversation_id, server)
  );
`);

interface ConvStateRow {
  conversation_id: string;
  server: string;
  enabled: number;
  granted_scopes: string;
  updated_at: string;
}

export interface ConvServerState {
  enabled: boolean;
  grantedScopes: string[];
}

export function getConvServerState(conversationId: string, server: McpServerId): ConvServerState {
  const row = db
    .prepare("SELECT * FROM mcp_conv_state WHERE conversation_id = ? AND server = ?")
    .get(conversationId, server) as unknown as ConvStateRow | undefined;
  if (!row) return { enabled: false, grantedScopes: [] };
  let scopes: string[] = [];
  try { scopes = JSON.parse(row.granted_scopes) as string[]; } catch { /* keep [] */ }
  return { enabled: row.enabled === 1, grantedScopes: scopes };
}

export function setConvServerState(
  conversationId: string,
  server: McpServerId,
  state: { enabled?: boolean; grantedScopes?: string[] },
): void {
  const current = getConvServerState(conversationId, server);
  const next = {
    enabled: state.enabled ?? current.enabled,
    grantedScopes: state.grantedScopes ?? (state.enabled === undefined ? current.grantedScopes : []),
  };
  db.prepare(
    `INSERT INTO mcp_conv_state (conversation_id, server, enabled, granted_scopes, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(conversation_id, server) DO UPDATE SET
       enabled = excluded.enabled,
       granted_scopes = excluded.granted_scopes,
       updated_at = excluded.updated_at`,
  ).run(
    conversationId,
    server,
    next.enabled ? 1 : 0,
    JSON.stringify(next.grantedScopes),
    new Date().toISOString(),
  );
}

export function listConvServerStates(conversationId: string): Record<string, ConvServerState> {
  const rows = db
    .prepare("SELECT * FROM mcp_conv_state WHERE conversation_id = ?")
    .all(conversationId) as unknown as ConvStateRow[];
  const out: Record<string, ConvServerState> = {};
  for (const r of rows) {
    let scopes: string[] = [];
    try { scopes = JSON.parse(r.granted_scopes) as string[]; } catch { /* keep [] */ }
    out[r.server] = { enabled: r.enabled === 1, grantedScopes: scopes };
  }
  return out;
}

// =========================================================================
// PR-ISO — Pool de FilesystemAdapter per-conv
// =========================================================================
//
// Avant PR-ISO : un seul subprocess server-filesystem partagé entre toutes
// les convs (ALLOWED_ROOTS commun). Multi-tenant cassé.
//
// Avec PR-ISO : 1 instance FilesystemAdapter par conv_id, chacune avec son
// subprocess et ses ALLOWED_ROOTS = workspaces/<convId>/. LRU max 50 :
// au-delà, on kill le plus ancien pour libérer.
//
// Backward-compat : convId absent / "global" → comportement v0.75.0 (un
// seul subprocess, ALLOWED_ROOTS depuis env BOBY_FS_MCP_ROOTS).

const MAX_FILESYSTEM_ADAPTERS = 50;

interface PoolEntry {
  adapter: FilesystemAdapter;
  /** Promesse de connect en cours, pour dédupliquer les races. */
  connecting: Promise<{ ok: boolean; error?: string }> | null;
}

/** Pool global d'adapters filesystem indexé par convId. */
const fsPool: Map<string, PoolEntry> = new Map();

/** Verrou pendant la création (race condition entre 100 connects simultanés). */
const inflightCreate: Map<string, Promise<FilesystemAdapter>> = new Map();

function touchEntry(convId: string): void {
  const e = fsPool.get(convId);
  if (e) e.adapter.lastAccessTs = Date.now();
}

function lruEvictIfNeeded(): void {
  while (fsPool.size >= MAX_FILESYSTEM_ADAPTERS) {
    let oldestKey: string | null = null;
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const [k, v] of fsPool) {
      if (v.adapter.lastAccessTs < oldestTs) {
        oldestTs = v.adapter.lastAccessTs;
        oldestKey = k;
      }
    }
    if (!oldestKey) break;
    // dispose asynchrone (best-effort, on n'attend pas)
    const victim = fsPool.get(oldestKey);
    fsPool.delete(oldestKey);
    if (victim) { void victim.adapter.dispose(); }
  }
}

/**
 * Récupère ou crée l'adapter filesystem pour cette conv.
 * Idempotent et thread-safe (race safe par la Map inflightCreate).
 *
 * Si convId absent/"global" → singleton legacy v0.75.0.
 */
export function getOrCreateFilesystemAdapter(
  convId?: string,
  allowedRoots?: string[],
): FilesystemAdapter {
  const key = convId && convId.length > 0 ? convId : "global";
  const existing = fsPool.get(key);
  if (existing) {
    if (allowedRoots && allowedRoots.length > 0
        && !existing.adapter.hasExactExplicitRoots(allowedRoots)) {
      throw new Error(`filesystem adapter roots mismatch for conversation ${key}`);
    }
    touchEntry(key);
    return existing.adapter;
  }
  lruEvictIfNeeded();
  // Boby builder — `allowedRoots` permet de scoper l'adapter au repo d'un projet
  // (le moteur pré-chauffe l'adapter de sa conv `engine:<runId>` avec le repoPath
  // avant que la boucle agentique ne dispatch). Absent → workspace per-conv legacy.
  const adapter = new FilesystemAdapter(
    allowedRoots && allowedRoots.length > 0 ? { convId: key, allowedRoots } : { convId: key },
  );
  fsPool.set(key, { adapter, connecting: null });
  return adapter;
}

/**
 * Retourne uniquement un adapter déjà provisionné. Les conversations moteur
 * utilisent cette variante au dispatch : après éviction/fermeture, recréer un
 * adapter sans `allowedRoots` ferait sortir silencieusement du clone isolé.
 */
export function getExistingFilesystemAdapter(convId: string): FilesystemAdapter | undefined {
  const existing = fsPool.get(convId);
  if (!existing) return undefined;
  touchEntry(convId);
  return existing.adapter;
}

/** Liste convIds actifs (pour debug + tests). */
export function listFilesystemAdapterConvIds(): string[] {
  return Array.from(fsPool.keys());
}

/** Ferme l'adapter d'une conv. Idempotent. */
export async function closeFilesystemAdapter(convId: string): Promise<void> {
  const e = fsPool.get(convId);
  if (!e) return;
  fsPool.delete(convId);
  await e.adapter.dispose();
}

/** Ferme tous les adapters (shutdown global). */
export async function closeAllFilesystemAdapters(): Promise<void> {
  const all = Array.from(fsPool.values());
  fsPool.clear();
  await Promise.all(all.map((e) => e.adapter.dispose()));
}

/** Pour tests : reset complet du pool. */
export function _resetFilesystemPool(): void {
  fsPool.clear();
  inflightCreate.clear();
}

// Cleanup au SIGTERM/SIGINT/exit du process boby — évite les subprocess
// orphelins server-filesystem en arrière-plan.
let _shutdownHookInstalled = false;
function installShutdownHook(): void {
  if (_shutdownHookInstalled) return;
  _shutdownHookInstalled = true;
  const handler = async (signal: string): Promise<void> => {
    try { await closeAllFilesystemAdapters(); } catch { /* best-effort */ }
    // On laisse le process se terminer normalement après cleanup.
    if (signal === "SIGTERM" || signal === "SIGINT") {
      // Re-throw signal pour les autres handlers.
      process.exit(signal === "SIGTERM" ? 0 : 130);
    }
  };
  process.once("SIGTERM", () => { void handler("SIGTERM"); });
  process.once("SIGINT", () => { void handler("SIGINT"); });
  // 'exit' est synchrone, on ne peut pas await ici. dispose() est best-effort.
  process.once("exit", () => {
    for (const e of fsPool.values()) {
      try { void e.adapter.dispose(); } catch { /* ignore */ }
    }
  });
}
installShutdownHook();

export { MAX_FILESYSTEM_ADAPTERS };
