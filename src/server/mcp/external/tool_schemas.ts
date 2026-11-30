// Paramètres attendus par les outils des serveurs ajoutés par l'utilisateur. Sans eux, l'IA
// recevait un schéma générique `{ args }` et devait deviner le nom de chaque paramètre.
// Le schéma vient d'un serveur distant : on n'en garde que la STRUCTURE (noms, types, champs
// requis, valeurs permises). Les textes libres (descriptions, titres, exemples) sont écartés,
// pour qu'un serveur ne puisse pas glisser de consigne à l'IA par ce chemin.

import { db } from "../../db.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS mcp_external_tool_schemas (
    tool_id     TEXT PRIMARY KEY,
    server_id   TEXT NOT NULL,
    schema_json TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
`);

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);
const MAX_DEPTH = 4;
const MAX_PROPERTIES = 40;
const MAX_JSON_CHARS = 4000;

function cleanNode(raw: unknown, depth: number): Record<string, unknown> | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw) || depth > MAX_DEPTH) return null;
  const node = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const types = (Array.isArray(node.type) ? node.type : [node.type]).filter((t): t is string => typeof t === "string" && TYPES.has(t));
  if (types.length === 1) out.type = types[0];
  else if (types.length > 1) out.type = types;
  if (Array.isArray(node.enum)) {
    const values = node.enum.filter((v) => typeof v === "number" || typeof v === "boolean" || (typeof v === "string" && v.length <= 100 && !/[\r\n]/.test(v))).slice(0, 50);
    if (values.length > 0) out.enum = values;
  }
  if (node.properties !== null && typeof node.properties === "object" && !Array.isArray(node.properties)) {
    const props: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node.properties as Record<string, unknown>).slice(0, MAX_PROPERTIES)) {
      if (!SAFE_NAME.test(key)) continue;
      props[key] = cleanNode(value, depth + 1) ?? {};
    }
    out.properties = props;
    if (Array.isArray(node.required)) out.required = node.required.filter((r): r is string => typeof r === "string" && r in props);
  }
  if (node.items !== undefined) {
    const items = cleanNode(node.items, depth + 1);
    if (items) out.items = items;
  }
  if (typeof node.additionalProperties === "boolean") out.additionalProperties = node.additionalProperties;
  return out;
}

/** Schéma d'entrée réduit à sa structure, ou null s'il est inutilisable (absent, pas un objet, trop gros). */
export function sanitizeInputSchema(raw: unknown): Record<string, unknown> | null {
  const cleaned = cleanNode(raw, 0);
  if (!cleaned || cleaned.type !== "object" || cleaned.properties === undefined) return null;
  cleaned.required ??= [];
  return JSON.stringify(cleaned).length <= MAX_JSON_CHARS ? cleaned : null;
}

export function saveToolSchema(toolId: string, serverId: string, raw: unknown): void {
  const schema = sanitizeInputSchema(raw);
  if (!schema) {
    db.prepare("DELETE FROM mcp_external_tool_schemas WHERE tool_id=?").run(toolId);
    return;
  }
  db.prepare("INSERT OR REPLACE INTO mcp_external_tool_schemas (tool_id, server_id, schema_json, updated_at) VALUES (?,?,?,?)")
    .run(toolId, serverId, JSON.stringify(schema), new Date().toISOString());
}

export function deleteToolSchemas(serverId: string): void {
  db.prepare("DELETE FROM mcp_external_tool_schemas WHERE server_id=?").run(serverId);
}

export function externalSchemaFor(toolId: string): Record<string, unknown> | null {
  const row = db.prepare("SELECT schema_json FROM mcp_external_tool_schemas WHERE tool_id=?").get(toolId) as { schema_json?: string } | undefined;
  if (!row?.schema_json) return null;
  try { return JSON.parse(row.schema_json) as Record<string, unknown>; } catch { return null; }
}
