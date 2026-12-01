// Données d'un logiciel créé dans une discussion. Le logiciel tourne dans un cadre sans origine ni réseau et ne
// peut rien écrire de durable : il demande à boby (pont postMessage), qui les range ici, par discussion, dans la
// base locale. Aucun code de l'IA ne s'exécute côté serveur : ce sont de simples enregistrements JSON, bornés.

import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply } from "fastify";
import { db, getConversation } from "./db.ts";

export const DATA_LIMITS = Object.freeze({ collections: 30, records: 5000, recordBytes: 64 * 1024, totalBytes: 20 * 1024 * 1024 });
const NAME = /^[a-z0-9_-]{1,40}$/;
const RID = /^[0-9a-f]{12}$/;

export class DataRefused extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const refuse = (status: number, code: string, message: string): never => { throw new DataRefused(status, code, message); };

export type DataRecord = { id: string; [k: string]: unknown };

function collectionName(v: unknown): string {
  return typeof v === "string" && NAME.test(v) ? v : refuse(400, "DATA_COLLECTION_INVALID", "Nom de liste invalide (lettres minuscules, chiffres, - et _, 40 au plus)");
}
function recordId(v: unknown): string {
  return typeof v === "string" && RID.test(v) ? v : refuse(400, "DATA_ID_INVALID", "Identifiant d'enregistrement invalide");
}
/** Un enregistrement est un objet JSON simple : pas de liste, pas de `id` imposé, borné en taille. */
function recordJson(v: unknown): string {
  if (!v || typeof v !== "object" || Array.isArray(v)) refuse(400, "DATA_RECORD_INVALID", "Un enregistrement doit être un objet");
  const { id: _ignored, ...fields } = v as Record<string, unknown>;
  let json: string | undefined;
  try { json = JSON.stringify(fields); } catch { /* cycle, BigInt… : refusé plus bas */ }
  if (json === undefined) return refuse(400, "DATA_RECORD_INVALID", "Enregistrement illisible");
  return Buffer.byteLength(json) <= DATA_LIMITS.recordBytes ? json : refuse(413, "DATA_RECORD_TOO_LARGE", "Enregistrement trop gros (64 Ko au plus)");
}
const row = (r: { id: string; json: string }): DataRecord => ({ ...(JSON.parse(r.json) as object), id: r.id });
const now = (): string => new Date().toISOString();

function room(conv: string, collection: string): void {
  const c = db.prepare("SELECT COUNT(*) AS n FROM conversation_data WHERE conversation_id = ? AND collection = ?").get(conv, collection) as { n: number };
  if (c.n >= DATA_LIMITS.records) refuse(413, "DATA_FULL", "Cette liste est pleine (5 000 enregistrements)");
  const t = db.prepare("SELECT COALESCE(SUM(LENGTH(json)), 0) AS n, COUNT(DISTINCT collection) AS k, SUM(collection = ?) AS here FROM conversation_data WHERE conversation_id = ?").get(collection, conv) as { n: number; k: number; here: number | null };
  if (t.n >= DATA_LIMITS.totalBytes) refuse(413, "DATA_FULL", "Espace de données plein (20 Mo)");
  if (!t.here && t.k >= DATA_LIMITS.collections) refuse(413, "DATA_FULL", "Trop de listes (30 au plus)");
}

export function listRecords(conv: string, collection: unknown): DataRecord[] {
  return (db.prepare("SELECT id, json FROM conversation_data WHERE conversation_id = ? AND collection = ? ORDER BY rowid").all(conv, collectionName(collection)) as { id: string; json: string }[]).map(row);
}

export function addRecord(conv: string, collection: unknown, data: unknown): DataRecord {
  const name = collectionName(collection); const json = recordJson(data);
  room(conv, name);
  const id = randomBytes(6).toString("hex");
  db.prepare("INSERT INTO conversation_data (conversation_id, collection, id, json, updated_at) VALUES (?, ?, ?, ?, ?)").run(conv, name, id, json, now());
  return row({ id, json });
}

/** Les champs donnés remplacent ceux de l'enregistrement ; les autres restent. */
export function updateRecord(conv: string, collection: unknown, id: unknown, data: unknown): DataRecord {
  const name = collectionName(collection); const rid = recordId(id);
  const old = db.prepare("SELECT json FROM conversation_data WHERE conversation_id = ? AND collection = ? AND id = ?").get(conv, name, rid) as { json: string } | undefined;
  if (!old) return refuse(404, "DATA_NOT_FOUND", "Enregistrement introuvable");
  if (!data || typeof data !== "object" || Array.isArray(data)) refuse(400, "DATA_RECORD_INVALID", "Un enregistrement doit être un objet");
  const json = recordJson({ ...(JSON.parse(old.json) as object), ...(data as object) });
  // Le plafond total vaut aussi pour une modification : sans cela, 5 000 enregistrements de 64 Ko le dépasseraient.
  const t = db.prepare("SELECT COALESCE(SUM(LENGTH(json)), 0) AS n FROM conversation_data WHERE conversation_id = ?").get(conv) as { n: number };
  if (t.n - old.json.length + json.length > DATA_LIMITS.totalBytes && json.length > old.json.length) refuse(413, "DATA_FULL", "Espace de données plein (20 Mo)");
  db.prepare("UPDATE conversation_data SET json = ?, updated_at = ? WHERE conversation_id = ? AND collection = ? AND id = ?").run(json, now(), conv, name, rid);
  return row({ id: rid, json });
}

export function removeRecord(conv: string, collection: unknown, id: unknown): true {
  db.prepare("DELETE FROM conversation_data WHERE conversation_id = ? AND collection = ? AND id = ?").run(conv, collectionName(collection), recordId(id));
  return true;
}

export function listCollections(conv: string): { name: string; count: number }[] {
  return db.prepare("SELECT collection AS name, COUNT(*) AS count FROM conversation_data WHERE conversation_id = ? GROUP BY collection ORDER BY MIN(rowid)").all(conv) as { name: string; count: number }[];
}

/** CSV pour un tableur français : séparateur « ; », BOM UTF-8, et un texte qui commencerait par = + - @ ne devient jamais une formule. */
export function toCsv(records: DataRecord[]): string {
  const cols = [...new Set(records.flatMap((r) => Object.keys(r)))].sort((a, b) => (a === "id" ? -1 : b === "id" ? 1 : 0)).slice(0, 50);
  const cell = (v: unknown): string => {
    let t = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(t) && typeof v !== "number") t = `'${t}`;
    return /[";\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return "﻿" + [cols.map(cell).join(";"), ...records.map((r) => cols.map((c) => cell(r[c])).join(";"))].join("\r\n") + "\r\n";
}

const fail = (reply: FastifyReply, e: unknown) => {
  const r = e instanceof DataRefused ? e : new DataRefused(500, "DATA_FAILED", "Données indisponibles");
  return reply.code(r.status).send({ ok: false, code: r.code, error: r.message });
};

export function registerConversationDataRoutes(app: FastifyInstance): void {
  const exists = (id: string): boolean => /^[A-Za-z0-9-]{8,64}$/.test(id) && !!getConversation(id);
  // Un seul point d'entrée pour le logiciel : la page parle à boby, qui parle ici avec la session de l'utilisateur.
  app.post("/api/conversations/:id/donnees", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!exists(id)) return reply.code(404).send({ ok: false, code: "CONVERSATION_NOT_FOUND", error: "Conversation introuvable" });
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as { op?: unknown; collection?: unknown; id?: unknown; data?: unknown };
    try {
      switch (b.op) {
        case "lister": return { ok: true, value: listRecords(id, b.collection) };
        case "ajouter": return { ok: true, value: addRecord(id, b.collection, b.data) };
        case "modifier": return { ok: true, value: updateRecord(id, b.collection, b.id, b.data) };
        case "supprimer": return { ok: true, value: removeRecord(id, b.collection, b.id) };
        default: return refuse(400, "DATA_OP_INVALID", "Action inconnue");
      }
    } catch (e) { return fail(reply, e); }
  });
  app.get("/api/conversations/:id/donnees", async (req, reply) => {
    const { id } = req.params as { id: string };
    return exists(id) ? { ok: true, collections: listCollections(id) } : reply.code(404).send({ ok: false, code: "CONVERSATION_NOT_FOUND", error: "Conversation introuvable" });
  });
  app.get("/api/conversations/:id/donnees/:collection/export", async (req, reply) => {
    const { id, collection } = req.params as { id: string; collection: string };
    const json = (req.query as { format?: string }).format === "json";
    if (!exists(id)) return reply.code(404).send({ ok: false, code: "CONVERSATION_NOT_FOUND", error: "Conversation introuvable" });
    try {
      const records = listRecords(id, collection);
      return reply.type(json ? "application/json; charset=utf-8" : "text/csv; charset=utf-8")
        .header("content-disposition", `attachment; filename="${collectionName(collection)}.${json ? "json" : "csv"}"`)
        .header("x-content-type-options", "nosniff").header("cache-control", "private, no-store")
        .send(json ? JSON.stringify(records, null, 2) : toCsv(records));
    } catch (e) { return fail(reply, e); }
  });
}
