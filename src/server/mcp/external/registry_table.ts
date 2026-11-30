import { randomUUID } from "node:crypto";
import { db } from "../../db.ts";
import { getOAuthProvider } from "../../oauth/providers.ts";
import { decryptValue, encryptValue, type EncryptedField } from "../gateway/credentials.ts";
import type { MCPExternalTransport } from "./client.ts";
import { deleteToolSchemas } from "./tool_schemas.ts";

export type MCPExternalInstallStatus = "ready" | "pending" | "failed" | "disabled";

export interface MCPExternalServerRow {
  id: string;
  name: string;
  transport: MCPExternalTransport;
  endpoint: string;
  auth_token_b64: string | null;
  install_status: MCPExternalInstallStatus;
  last_seen: string | null;
  /** Dernier échec de test/connexion (P1 #24). */
  last_error?: string | null;
  tools_count: number;
}

export interface MCPExternalServerPublic {
  id: string;
  server_id: `mcp:${string}`;
  name: string;
  transport: MCPExternalTransport;
  endpoint: string;
  has_auth_token: boolean;
  install_status: MCPExternalInstallStatus;
  last_seen: string | null;
  /** Dernier échec de test/connexion (P1 #24). */
  last_error?: string | null;
  tools_count: number;
  /** Vrai seulement si une sonde fraîche et un outil registry READY rendent le runtime appelable. */
  runtime_ready?: boolean;
  tools?: Array<{ name: string; description?: string }>;
}

export interface UpsertMCPExternalServerInput {
  id?: string;
  name: string;
  transport: MCPExternalTransport;
  endpoint: string;
  auth_token?: string | null;
  install_status?: MCPExternalInstallStatus;
}

interface DbRow {
  id: string;
  name: string;
  transport: string;
  endpoint: string;
  auth_token_b64: string | null;
  install_status: string;
  last_seen: string | null;
  last_error?: string | null;
  tools_count: number | null;
}

export function toMcpExternalServerId(id: string): `mcp:${string}` {
  return `mcp:${id}`;
}

export function normalizeMcpExternalId(idOrServerId: string): string {
  return idOrServerId.startsWith("mcp:") ? idOrServerId.slice(4) : idOrServerId;
}

export function listMcpExternalServers(status?: MCPExternalInstallStatus): MCPExternalServerRow[] {
  const rows = status
    ? (db
        .prepare("SELECT * FROM mcp_external_servers WHERE install_status=? ORDER BY name, id")
        .all(status) as unknown as DbRow[])
    : (db
        .prepare("SELECT * FROM mcp_external_servers ORDER BY name, id")
        .all() as unknown as DbRow[]);
  return rows.map(rowToServer);
}

export function listReadyMcpExternalServerIds(): `mcp:${string}`[] {
  return listMcpExternalServers("ready")
    .filter((s) => s.transport === "http")
    .map((s) => toMcpExternalServerId(s.id));
}

export function getMcpExternalServer(idOrServerId: string): MCPExternalServerRow | null {
  const id = normalizeMcpExternalId(idOrServerId);
  const row = db
    .prepare("SELECT * FROM mcp_external_servers WHERE id=?")
    .get(id) as unknown as DbRow | undefined;
  return row ? rowToServer(row) : null;
}

/**
 * Un secret statique ou OAuth ne doit jamais pouvoir quitter Boby en clair.
 * Cette garde est indépendante de la protection SSRF : elle ne résout aucun
 * DNS et doit donc être appelée avant tout stockage ou début de sonde réseau.
 */
export function assertSecureMcpExternalAuthTransport(input: {
  id: string;
  transport: MCPExternalTransport;
  endpoint: string;
  hasStaticAuth: boolean;
}): void {
  if (input.transport !== "http") return;
  const id = normalizeMcpExternalId(input.id);
  const carriesCredentials = input.hasStaticAuth || getOAuthProvider(id) !== null;
  if (!carriesCredentials) return;
  let url: URL;
  try {
    url = new URL(input.endpoint);
  } catch {
    throw new Error("endpoint MCP authentifié invalide");
  }
  if (url.protocol !== "https:") {
    throw new Error("HTTPS requis pour tout serveur MCP authentifié");
  }
}

export function assertSecureMcpExternalServerAuthTransport(server: MCPExternalServerRow): void {
  assertSecureMcpExternalAuthTransport({
    id: server.id,
    transport: server.transport,
    endpoint: server.endpoint,
    hasStaticAuth: Boolean(server.auth_token_b64),
  });
}

export function upsertMcpExternalServer(input: UpsertMCPExternalServerInput): MCPExternalServerRow {
  const id = input.id ? normalizeMcpExternalId(input.id) : nextServerId(input.name);
  validateServerInput({ ...input, id });
  const existing = getMcpExternalServer(id);
  const normalizedAuthToken = input.auth_token === undefined
    ? undefined
    : input.auth_token?.trim() || null;
  const hasStaticAuth = normalizedAuthToken === undefined
    ? Boolean(existing?.auth_token_b64)
    : Boolean(normalizedAuthToken);
  assertSecureMcpExternalAuthTransport({
    id,
    transport: input.transport,
    endpoint: input.endpoint.trim(),
    hasStaticAuth,
  });
  const auth_token_b64 =
    normalizedAuthToken === undefined
      ? existing?.auth_token_b64 ?? null
      : normalizedAuthToken
        ? encodeAuthToken(normalizedAuthToken)
        : null;
  db.prepare(
    `INSERT INTO mcp_external_servers
       (id, name, transport, endpoint, auth_token_b64, install_status, last_seen, tools_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       transport = excluded.transport,
       endpoint = excluded.endpoint,
       auth_token_b64 = excluded.auth_token_b64,
       install_status = excluded.install_status`,
  ).run(
    id,
    input.name.trim(),
    input.transport,
    input.endpoint.trim(),
    auth_token_b64,
    input.install_status ?? existing?.install_status ?? "pending",
    existing?.last_seen ?? null,
    existing?.tools_count ?? 0,
  );
  const saved = getMcpExternalServer(id);
  if (!saved) throw new Error("failed to load saved MCP external server");
  return saved;
}

export function setMcpExternalServerStatus(
  idOrServerId: string,
  status: MCPExternalInstallStatus,
  options: { tools_count?: number; touchLastSeen?: boolean; lastError?: string | null } = {},
): void {
  const id = normalizeMcpExternalId(idOrServerId);
  const lastSeen = options.touchLastSeen === false ? null : new Date().toISOString();
  // P1 #24 : un succès EFFACE l'erreur précédente, un échec l'enregistre.
  // `undefined` = ne touche pas la colonne (appelants qui ne la gèrent pas).
  const errPatch = options.lastError === undefined ? "" : ", last_error=?";
  const errArgs = options.lastError === undefined ? [] : [options.lastError];
  if (lastSeen) {
    db.prepare(
      `UPDATE mcp_external_servers
       SET install_status=?, tools_count=COALESCE(?, tools_count), last_seen=?${errPatch}
       WHERE id=?`,
    ).run(status, options.tools_count ?? null, lastSeen, ...errArgs, id);
    return;
  }
  db.prepare(
    `UPDATE mcp_external_servers
     SET install_status=?, tools_count=COALESCE(?, tools_count)${errPatch}
     WHERE id=?`,
  ).run(status, options.tools_count ?? null, ...errArgs, id);
}

export function deleteMcpExternalServer(idOrServerId: string): boolean {
  const id = normalizeMcpExternalId(idOrServerId);
  const r = db.prepare("DELETE FROM mcp_external_servers WHERE id=?").run(id);
  db.prepare("DELETE FROM tools_registry WHERE server_id=?").run(toMcpExternalServerId(id));
  return r.changes > 0;
}

export function deleteMcpExternalServerTools(idOrServerId: string): number {
  const id = normalizeMcpExternalId(idOrServerId);
  const r = db.prepare("DELETE FROM tools_registry WHERE server_id=?").run(toMcpExternalServerId(id));
  deleteToolSchemas(toMcpExternalServerId(id));
  return Number(r.changes);
}

export function decryptMcpExternalAuthToken(server: MCPExternalServerRow): string | null {
  if (!server.auth_token_b64) return null;
  try {
    const raw = Buffer.from(server.auth_token_b64, "base64").toString("utf8");
    const envelope = JSON.parse(raw) as EncryptedField;
    if (
      typeof envelope.ciphertext_b64 !== "string" ||
      typeof envelope.iv_b64 !== "string" ||
      typeof envelope.auth_tag_b64 !== "string"
    ) {
      return null;
    }
    return decryptValue(envelope);
  } catch {
    return null;
  }
}

export function publicMcpExternalServer(server: MCPExternalServerRow): MCPExternalServerPublic {
  return {
    id: server.id,
    server_id: toMcpExternalServerId(server.id),
    name: server.name,
    transport: server.transport,
    endpoint: server.endpoint,
    has_auth_token: hasUsableMcpExternalAuthToken(server),
    install_status: server.install_status,
    last_seen: server.last_seen,
    tools_count: server.tools_count,
    last_error: server.last_error ?? null,
  };
}

export function hasUsableMcpExternalAuthToken(server: MCPExternalServerRow): boolean {
  return Boolean(decryptMcpExternalAuthToken(server)?.trim());
}

export function _resetMcpExternalServersForTest(): void {
  db.exec("DELETE FROM mcp_external_servers");
  db.exec("DELETE FROM tools_registry WHERE server_id LIKE 'mcp:%'");
}

function encodeAuthToken(authToken: string): string {
  const encrypted = encryptValue(authToken);
  return Buffer.from(JSON.stringify(encrypted), "utf8").toString("base64");
}

function rowToServer(row: DbRow): MCPExternalServerRow {
  return {
    id: row.id,
    name: row.name,
    transport: row.transport === "stdio" ? "stdio" : "http",
    endpoint: row.endpoint,
    auth_token_b64: row.auth_token_b64 ?? null,
    install_status: asInstallStatus(row.install_status),
    last_seen: row.last_seen ?? null,
    last_error: row.last_error ?? null,
    tools_count: Number(row.tools_count ?? 0),
  };
}

function asInstallStatus(value: string): MCPExternalInstallStatus {
  if (value === "pending" || value === "failed" || value === "disabled") return value;
  return "ready";
}

function nextServerId(name: string): string {
  const base = slugifyServerId(name);
  let id = base;
  while (getMcpExternalServer(id)) {
    id = `${base}-${randomUUID().slice(0, 6)}`;
  }
  return id;
}

function slugifyServerId(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || `server-${randomUUID().slice(0, 6)}`;
}

function validateServerInput(input: UpsertMCPExternalServerInput & { id: string }): void {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(input.id)) {
    throw new Error("MCP external server id must match /^[a-z0-9][a-z0-9-]{0,63}$/");
  }
  if (typeof input.name !== "string" || input.name.trim().length === 0) {
    throw new Error("MCP external server name is required");
  }
  if (input.transport !== "http" && input.transport !== "stdio") {
    throw new Error("MCP external server transport must be http or stdio");
  }
  if (typeof input.endpoint !== "string" || input.endpoint.trim().length === 0) {
    throw new Error("MCP external server endpoint is required");
  }
}
