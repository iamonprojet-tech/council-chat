// LibreChat 4 / plan v3 2.5 — pièces jointes d'une discussion, côté serveur.
//
// Un fichier par requête (corps brut application/octet-stream, nom d'origine
// dans l'en-tête X-File-Name encodé par encodeURIComponent) : pas d'analyseur
// multipart à ajouter, et l'écran reçoit naturellement une réponse par fichier.
// Le corps est écrit en flux sur disque (jamais tamponné en entier), vérifié au
// fil de l'eau. Le fichier reste `pending` (message_id NULL) jusqu'à l'envoi
// qui le désigne ; un fichier en attente peut être retiré.
import { projectZip, readProject } from "./conversation_project.ts";
import { bundleProject } from "./project_bundle.ts";
import { randomUUID } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readSync, realpathSync, unlinkSync } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyReply } from "fastify";
import { dataRoot } from "./data_root.ts";
import { FILES_BLOCK_HEADER, type Connector } from "./connectors/types.ts";
import { db, getConversation, type Message } from "./db.ts";
import { redact } from "./redact.ts";
import { neutralizeToolOutput, UNTRUSTED_TOOL_OUTPUT_GUARD } from "./security/tool_output_guard.ts";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_PENDING_FILES = 10;
const MAX_CONVERSATION_BYTES = 200 * 1024 * 1024; // quotas de docs/AUDIT_CODEX_ATTACHMENTS.md Q3
const MAX_TOTAL_BYTES = 5 * 1024 * 1024 * 1024;
const MAX_NAME_CHARS = 120;
const MAX_ANNOUNCED_TEXT_CHARS = 20_000; // par fichier
const MAX_ANNOUNCED_TOTAL_CHARS = 40_000; // pour tout le tour
const REDACT_LOOKAHEAD = 4096; // une clé PEM complète tient dedans

const TEXT_EXTS = new Set(["txt", "md", "csv"]);
const MIME: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  html: "text/html",
  svg: "image/svg+xml",
  gif: "image/gif",
  mp4: "video/mp4",
  webm: "video/webm",
};
/** Types qu'une IA peut livrer depuis l'atelier mais que l'utilisateur ne joint pas : une page web n'est jamais lue comme pièce jointe. */
const DELIVERY_ONLY = new Set(["html", "svg", "gif", "mp4", "webm"]);
/**
 * Aperçu d'une page livrée : bac à sable sans origine (ni cookie, ni API de boby), aucun réseau, scripts et styles
 * du fichier seulement. Les formulaires déclenchent le JavaScript de la page (un logiciel livré s'en sert) mais
 * n'envoient rien : `form-action 'none'`. `frame-ancestors 'self'` : seul boby peut l'encadrer.
 */
export const SITE_PREVIEW_CSP = "sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const SIGNATURES: Record<string, number[]> = {
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d], // %PDF-
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  jpg: [0xff, 0xd8, 0xff],
  jpeg: [0xff, 0xd8, 0xff],
  gif: [0x47, 0x49, 0x46, 0x38], // GIF8
  webm: [0x1a, 0x45, 0xdf, 0xa3],
  docx: [0x50, 0x4b, 0x03, 0x04], // zip, puis `word/` dans le contenu
  xlsx: [0x50, 0x4b, 0x03, 0x04], // zip, puis `xl/` dans le contenu
};
const ZIP_MARKER: Record<string, string> = { docx: "word/", xlsx: "xl/" };

interface FileRow {
  id: string;
  conversation_id: string;
  message_id: string | null;
  original_name: string;
  storage_name: string;
  mime: string;
  size: number;
  created_at: string;
}

class Refused extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const typeRefused = () => new Refused(415, "FILE_TYPE_REFUSED", "Type refusé (pdf, txt, md, csv, png, jpg, docx, xlsx)");
const tooLarge = () => new Refused(413, "FILE_TOO_LARGE", "Fichier trop gros (20 Mo maximum)");
const quotaFull = () => new Refused(413, "QUOTA_EXCEEDED", "Espace des pièces jointes plein");
const tooMany = () => new Refused(409, "TOO_MANY_FILES", `${MAX_PENDING_FILES} fichiers au plus par message`);

/** Nom affichable sûr : ni séparateur, ni `..`, ni contrôle, ni bidi, ni balise, longueur bornée. */
export function cleanFileName(raw: string): string {
  let name = raw.normalize("NFC").replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029/\\<>"]/gu, "_");
  while (name.includes("..")) name = name.replace(/\.\.+/g, ".");
  name = name.replace(/^[.\s]+/, "").trim();
  if (name.length > MAX_NAME_CHARS) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : "";
    name = name.slice(0, MAX_NAME_CHARS - ext.length) + ext;
  }
  return name;
}

/**
 * Vérifie le flux au passage, sans jamais le tamponner en entier : taille,
 * signature de l'extension (jamais le Content-Type client), UTF-8 valide sans
 * octet nul pour txt/md/csv, marqueur zip pour docx/xlsx.
 */
function checked(ext: string, size: { n: number }) {
  return async function* (source: AsyncIterable<Buffer>) {
    const sig = SIGNATURES[ext] ?? [];
    const marker = ZIP_MARKER[ext] ?? "";
    const decoder = TEXT_EXTS.has(ext) || ext === "html" || ext === "svg" ? new TextDecoder("utf-8", { fatal: true }) : null;
    let head = Buffer.alloc(0);
    let tail = Buffer.alloc(0);
    let markerSeen = marker === "";
    // Après un refus, on draine sans écrire : couper le flux fermerait la
    // connexion avant la réponse codée. Au-delà de 4 fois la limite, on coupe.
    let refused: Refused | null = null;
    for await (const chunk of source) {
      size.n += chunk.length;
      if (size.n > 4 * MAX_FILE_BYTES) throw refused ?? tooLarge();
      if (size.n > MAX_FILE_BYTES) refused ??= tooLarge();
      if (refused) continue;
      if (head.length < sig.length) {
        head = Buffer.concat([head, chunk.subarray(0, sig.length - head.length)]);
        if (head.length === sig.length && !sig.every((b, i) => head[i] === b)) { refused = typeRefused(); continue; }
      }
      if (decoder) {
        let valid = !chunk.includes(0);
        try { decoder.decode(chunk, { stream: true }); } catch { valid = false; }
        if (!valid) { refused = typeRefused(); continue; }
      }
      if (!markerSeen) {
        const window = Buffer.concat([tail, chunk]);
        markerSeen = window.includes(marker);
        tail = window.subarray(-marker.length);
      }
      yield chunk;
    }
    if (refused) throw refused;
    if (size.n === 0) throw new Refused(400, "FILE_EMPTY", "Fichier vide");
    if (head.length < sig.length || !markerSeen) throw typeRefused();
    if (decoder) try { decoder.decode(); } catch { throw typeRefused(); }
  };
}

/** Dossier de la discussion sous la racine de données, sans lien symbolique sur le chemin. */
function conversationDir(convId: string): string {
  const root = realpathSync(dataRoot());
  let dir = root;
  for (const part of ["conversation-files", convId]) {
    dir = join(dir, part);
    try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (!lstatSync(dir).isDirectory()) throw new Error("chemin de stockage refusé");
  }
  if (!realpathSync(dir).startsWith(root + sep)) throw new Error("chemin de stockage refusé");
  return dir;
}

function fail(reply: FastifyReply, status: number, code: string, error: string) {
  return reply.code(status).send({ ok: false, code, error });
}

function publicFile(r: FileRow) {
  return { id: r.id, name: r.original_name, type: r.mime, size: r.size, created_at: r.created_at, message_id: r.message_id };
}

function pendingCount(convId: string): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM conversation_files WHERE conversation_id = ? AND message_id IS NULL").get(convId) as { n: number }).n;
}

/** Octets encore disponibles pour cette discussion (et sous le plafond global). */
function quotaLeft(convId: string): number {
  const sum = (where: string, ...args: string[]) =>
    (db.prepare(`SELECT COALESCE(SUM(size), 0) AS n FROM conversation_files ${where}`).get(...args) as { n: number }).n;
  return Math.min(MAX_CONVERSATION_BYTES - sum("WHERE conversation_id = ?", convId), MAX_TOTAL_BYTES - sum(""));
}

/** Même validation et mêmes quotas pour les envois et les livraisons de l'atelier. */
export async function storeConversationFile(convId: string, messageId: string | null, rawName: string, source: Readable) {
  if (!getConversation(convId)) throw new Error("conversation introuvable");
  if (messageId && !db.prepare("SELECT id FROM messages WHERE id = ? AND conversation_id = ? AND role IN ('assistant', 'judge')").get(messageId, convId)) throw new Error("message de livraison refusé");
  const name = cleanFileName(rawName);
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  if (!name || !MIME[ext] || (DELIVERY_ONLY.has(ext) && !messageId)) throw typeRefused();
  const row: FileRow = {
    id: randomUUID(), conversation_id: convId, message_id: messageId, original_name: name,
    storage_name: `${randomUUID()}.${ext}`, mime: MIME[ext], size: 0, created_at: new Date().toISOString(),
  };
  const path = join(conversationDir(convId), row.storage_name);
  const fh = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    const size = { n: 0 };
    await pipeline(source, checked(ext, size), fh.createWriteStream());
    row.size = size.n;
    const count = messageId
      ? (db.prepare("SELECT COUNT(*) AS n FROM conversation_files WHERE message_id = ?").get(messageId) as { n: number }).n
      : pendingCount(convId);
    if (count >= MAX_PENDING_FILES) throw tooMany();
    if (row.size > quotaLeft(convId)) throw quotaFull();
    db.prepare("INSERT INTO conversation_files (id,conversation_id,message_id,original_name,storage_name,mime,size,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(row.id, convId, messageId, name, row.storage_name, row.mime, row.size, row.created_at);
    return publicFile(row);
  } catch (e) {
    await fh.close().catch(() => undefined);
    try { unlinkSync(path); } catch { /* conserver la cause du refus */ }
    throw e;
  }
}

/** Les chemins de stockage restent internes au serveur. */
/** Nom du fichier dans `pieces/` de l'atelier. Le nom de stockage ASCII reste borné, même pour 120 caractères multioctets. */
const pieceName = (r: Pick<FileRow, "id" | "original_name" | "storage_name">): string =>
  Buffer.byteLength(`${r.id}-${r.original_name}`) <= 255 ? `${r.id}-${r.original_name}` : `${r.id}-${r.storage_name}`;

/**
 * Dans l'aperçu, la page n'a pas d'origine : lire `localStorage` y lève une erreur, et un logiciel livré qui
 * enregistre ses données plantait au premier clic. On lui donne un `localStorage` de remplacement, posé en tête
 * de <head> pour ne pas changer le mode de rendu. Il part de ce que boby lui passe dans `window.name` et renvoie
 * chaque changement à boby (`postMessage`), qui le garde pour l'utilisateur : la page ne touche jamais au vrai stockage.
 * `boby.donnees` (lister, ajouter, modifier, supprimer) passe par le même pont : boby garde les enregistrements dans sa base (conversation_data.ts).
 */
export const PREVIEW_STORAGE = `<script>(function(){var seed={};try{var n=JSON.parse(window.name||"{}");if(n&&n.boby===1&&n.ls&&typeof n.ls==="object")seed=n.ls}catch(e){}function make(init,push){var m=new Map(Object.entries(init));return{getItem:function(k){k=String(k);return m.has(k)?m.get(k):null},setItem:function(k,v){m.set(String(k),String(v));push(m)},removeItem:function(k){m.delete(String(k));push(m)},clear:function(){m.clear();push(m)},key:function(i){return Array.from(m.keys())[i]??null},get length(){return m.size}}}function put(k,v){try{window[k].getItem("")}catch(e){Object.defineProperty(window,k,{configurable:true,value:v})}}put("localStorage",make(seed,function(m){try{parent.postMessage({bobyPreview:1,ls:Object.fromEntries(m)},"*")}catch(e){}}));put("sessionStorage",make({},function(){}));
var nextId=0;
function call(op,collection,id,data){
  return new Promise(function(resolve,reject){
    var rid=++nextId;
    var channel=new MessageChannel();
    var timer=setTimeout(function(){close();reject(new Error("Données indisponibles"))},15000);
    function close(){clearTimeout(timer);channel.port1.close()}
    channel.port1.onmessage=function(event){
      var reply=event.data;
      if(!reply||reply.bobyDataRep!==1||reply.rid!==rid)return;
      close();
      if(reply.ok)resolve(reply.value);else reject(new Error(reply.error||"Données indisponibles"));
    };
    channel.port1.onmessageerror=function(){close();reject(new Error("Données indisponibles"))};
    try{parent.postMessage({bobyData:1,rid:rid,op:op,collection:collection,id:id,data:data},"*",[channel.port2])}
    catch(error){close();channel.port2.close();reject(error)}
  });
}
window.boby={donnees:{lister:function(c){return call("lister",c)},ajouter:function(c,d){return call("ajouter",c,null,d)},modifier:function(c,i,d){return call("modifier",c,i,d)},supprimer:function(c,i){return call("supprimer",c,i)}}}})()</script>`;
export function withPreviewStorage(html: string): string {
  const at = /<head[^>]*>/i.exec(html) ?? /<html[^>]*>/i.exec(html) ?? /<!doctype[^>]*>/i.exec(html);
  const i = at ? at.index + at[0].length : 0;
  return html.slice(0, i) + PREVIEW_STORAGE + html.slice(i);
}

/** Page web livrée par une IA dans cette discussion (jamais une pièce jointe de l'utilisateur), ou `null`. */
export async function readDeliveredPage(convId: string, fileId: string): Promise<{ name: string; html: string } | null> {
  const row = db.prepare("SELECT * FROM conversation_files WHERE conversation_id = ? AND id = ? AND mime = 'text/html' AND message_id IS NOT NULL").get(convId, fileId) as FileRow | undefined;
  if (!row) return null;
  try {
    const html = await readFile(join(conversationDir(convId), row.storage_name));
    return html.length === row.size ? { name: row.original_name, html: html.toString("utf8") } : null;
  } catch { return null; }
}

export function atelierInputs(convId: string) {
  return (db.prepare("SELECT * FROM conversation_files WHERE conversation_id = ? AND message_id IS NOT NULL").all(convId) as unknown as FileRow[])
    .map((r) => {
      const name = pieceName(r);
      return { name, originalName: r.original_name, path: join(conversationDir(convId), r.storage_name), size: r.size };
    });
}

/** Annule uniquement les livraisons du message courant en cas d'échec de collecte. */
export function rollbackAtelierFiles(convId: string, ids: string[]): void {
  for (const id of ids) {
    const row = db.prepare("SELECT * FROM conversation_files WHERE id = ? AND conversation_id = ? AND message_id IS NOT NULL").get(id, convId) as FileRow | undefined;
    if (!row) continue;
    try { unlinkSync(join(conversationDir(convId), row.storage_name)); } catch { /* continuer le rollback des autres lignes */ }
    db.prepare("DELETE FROM conversation_files WHERE id = ?").run(id);
  }
}

export function registerConversationFileRoutes(app: FastifyInstance): void {
  app.register(async (scope) => {
    // Flux brut : rien n'est lu avant le gestionnaire, qui écrit au fil de l'eau.
    scope.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));
    scope.setErrorHandler((err: { code?: string; statusCode?: number }, _req, reply) => {
      if (err.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") return fail(reply, 415, "FILE_TYPE_REFUSED", "Envoyer le fichier en application/octet-stream");
      return fail(reply, err.statusCode ?? 500, "UPLOAD_FAILED", "Dépôt impossible");
    });

    scope.post("/api/conversations/:id/files", async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!getConversation(id)) return fail(reply, 404, "CONVERSATION_NOT_FOUND", "Conversation introuvable");
      if (!String(req.headers["content-type"]).startsWith("application/octet-stream")) {
        return fail(reply, 415, "FILE_TYPE_REFUSED", "Envoyer le fichier en application/octet-stream");
      }
      const declared = Number(req.headers["content-length"] ?? 0);
      if (declared > MAX_FILE_BYTES) return fail(reply, 413, "FILE_TOO_LARGE", "Fichier trop gros (20 Mo maximum)");
      let name: string;
      try { name = cleanFileName(decodeURIComponent(String(req.headers["x-file-name"] ?? ""))); } catch { name = ""; }
      if (!name) return fail(reply, 400, "FILE_NAME_INVALID", "Nom de fichier invalide");
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
      if (!MIME[ext]) return fail(reply, 415, "FILE_TYPE_REFUSED", "Type refusé (pdf, txt, md, csv, png, jpg, docx, xlsx)");
      if (pendingCount(id) >= MAX_PENDING_FILES) return fail(reply, 409, "TOO_MANY_FILES", tooMany().message);
      if (declared > quotaLeft(id)) return fail(reply, 413, "QUOTA_EXCEEDED", "Espace des pièces jointes plein");

      try {
        const file = await storeConversationFile(id, null, name, req.body as Readable);
        return reply.code(201).send({ ok: true, file });
      } catch (e) {
        const r = e instanceof Refused ? e : new Refused(500, "STORAGE_REFUSED", "Stockage refusé");
        return fail(reply, r.status, r.code, r.message);
      }
    });

    scope.get("/api/conversations/:id/files", async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!getConversation(id)) return fail(reply, 404, "CONVERSATION_NOT_FOUND", "Conversation introuvable");
      const rows = db.prepare("SELECT * FROM conversation_files WHERE conversation_id = ? ORDER BY created_at, id").all(id) as unknown as FileRow[];
      return { ok: true, files: rows.map(publicFile) };
    });

    // Projet de la discussion (plusieurs fichiers) : sa liste, son aperçu assemblé en un document protégé, son archive.
    scope.get("/api/conversations/:id/project", async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!getConversation(id)) return fail(reply, 404, "CONVERSATION_NOT_FOUND", "Conversation introuvable");
      const files = readProject(id);
      return { ok: true, files: [...files].map(([path, data]) => ({ path, size: data.length })), page: [...files.keys()].some((p) => /\.html?$/i.test(p)) };
    });
    scope.get("/api/conversations/:id/project/preview", { config: { bobySitePreview: true } }, async (req, reply) => {
      const { id } = req.params as { id: string };
      const html = getConversation(id) ? bundleProject(readProject(id), PREVIEW_STORAGE) : null;
      if (!html) return fail(reply, 404, "FILE_NOT_FOUND", "Ce projet n'a pas de page à afficher");
      return reply.type("text/html; charset=utf-8").header("content-security-policy", SITE_PREVIEW_CSP)
        .header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(html);
    });
    scope.get("/api/conversations/:id/project/download", async (req, reply) => {
      const { id } = req.params as { id: string };
      const zip = getConversation(id) ? projectZip(id) : null;
      if (!zip) return fail(reply, 404, "FILE_NOT_FOUND", "Projet vide");
      return reply.type("application/zip").header("content-disposition", 'attachment; filename="projet-boby.zip"')
        .header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(zip);
    });

    // Aperçu d'une page web livrée par une IA : jamais sur l'origine de boby (voir SITE_PREVIEW_CSP, posé aussi par le hook global).
    scope.get("/api/conversations/:id/files/:fileId/preview", { config: { bobySitePreview: true } }, async (req, reply) => {
      const { id, fileId } = req.params as { id: string; fileId: string };
      const row = db.prepare("SELECT * FROM conversation_files WHERE conversation_id = ? AND id = ? AND mime = 'text/html' AND message_id IS NOT NULL").get(id, fileId) as FileRow | undefined;
      if (!row) return fail(reply, 404, "FILE_NOT_FOUND", "Page introuvable");
      let html: Buffer;
      try { html = await readFile(join(conversationDir(id), row.storage_name)); } catch { return fail(reply, 404, "FILE_NOT_FOUND", "Page indisponible"); }
      if (html.length !== row.size) return fail(reply, 404, "FILE_NOT_FOUND", "Page indisponible");
      return reply.type("text/html; charset=utf-8")
        .header("content-security-policy", SITE_PREVIEW_CSP)
        .header("x-boby-preview", "1")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, no-store")
        .send(withPreviewStorage(html.toString("utf8")));
    });

    // Image ou vidéo livrée, montrée dans le fil par <img> ou <video> : son vrai type, et un bac à sable complet
    // si quelqu'un l'ouvre directement (un SVG ouvert seul n'exécute rien).
    scope.get("/api/conversations/:id/files/:fileId/inline", async (req, reply) => {
      const { id, fileId } = req.params as { id: string; fileId: string };
      const row = db.prepare("SELECT * FROM conversation_files WHERE conversation_id = ? AND id = ? AND message_id IS NOT NULL").get(id, fileId) as FileRow | undefined;
      if (!row || !/^(?:image|video)\//.test(row.mime)) return fail(reply, 404, "FILE_NOT_FOUND", "Fichier introuvable");
      let data: Buffer;
      try { data = await readFile(join(conversationDir(id), row.storage_name)); } catch { return fail(reply, 404, "FILE_NOT_FOUND", "Fichier indisponible"); }
      if (data.length !== row.size) return fail(reply, 404, "FILE_NOT_FOUND", "Fichier indisponible");
      return reply.type(row.mime)
        .header("content-security-policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, no-store")
        .send(data);
    });

    scope.get("/api/conversations/:id/files/:fileId", async (req, reply) => {
      const { id, fileId } = req.params as { id: string; fileId: string };
      const row = db.prepare("SELECT * FROM conversation_files WHERE conversation_id = ? AND id = ?").get(id, fileId) as FileRow | undefined;
      if (!row) return fail(reply, 404, "FILE_NOT_FOUND", "Fichier introuvable");
      let file: Awaited<ReturnType<typeof open>> | undefined;
      try {
        file = await open(join(conversationDir(id), row.storage_name), constants.O_RDONLY | constants.O_NOFOLLOW);
        const stat = await file.stat();
        if (!stat.isFile() || stat.size !== row.size) {
          await file.close();
          return fail(reply, 404, "FILE_NOT_FOUND", "Fichier indisponible");
        }
        return reply.type("application/octet-stream")
          .header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(row.original_name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`)
          .header("x-content-type-options", "nosniff")
          .header("cache-control", "private, no-store")
          .send(file.createReadStream());
      } catch {
        await file?.close().catch(() => undefined);
        return fail(reply, 404, "FILE_NOT_FOUND", "Fichier indisponible");
      }
    });

    // Retrait d'une puce avant l'envoi : seul un fichier encore en attente se retire.
    scope.delete("/api/conversations/:id/files/:fileId", async (req, reply) => {
      const { id, fileId } = req.params as { id: string; fileId: string };
      const row = db.prepare(
        "SELECT storage_name FROM conversation_files WHERE id = ? AND conversation_id = ? AND message_id IS NULL",
      ).get(fileId, id) as { storage_name: string } | undefined;
      if (!row) return fail(reply, 404, "FILE_NOT_FOUND", "Fichier introuvable ou déjà envoyé");
      try {
        unlinkSync(join(conversationDir(id), row.storage_name));
      } catch (e) {
        // La ligne reste (et compte dans le quota) tant que le fichier n'est pas parti.
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") return fail(reply, 500, "STORAGE_REFUSED", "Stockage refusé");
      }
      db.prepare("DELETE FROM conversation_files WHERE id = ?").run(fileId);
      return { ok: true };
    });
  });
}

/** Les `maxChars` premiers caractères d'un fichier texte, sans lire au-delà. */
function readPrefix(path: string, maxChars: number): string {
  const buf = Buffer.alloc(maxChars * 4 + 4);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
  } finally { closeSync(fd); }
}

/**
 * Rattache au message les fichiers en attente désignés par l'envoi (de cette
 * discussion seulement) et renvoie le bloc qui les annonce aux IA, à coller
 * après le texte de Bibi (null s'il n'y en a pas). Jamais réannoncés ensuite.
 */
export function claimPendingFiles(conversationId: string, messageId: string, fileIds: string[]): string | null {
  const ids = [...new Set(fileIds)].slice(0, MAX_PENDING_FILES);
  if (ids.length === 0) return null;
  const rows = db.prepare(
    `UPDATE conversation_files SET message_id = ? WHERE conversation_id = ? AND message_id IS NULL AND id IN (${ids.map(() => "?").join(",")}) RETURNING *`,
  ).all(messageId, conversationId, ...ids) as unknown as FileRow[];
  if (rows.length === 0) return null;
  rows.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  let budget = MAX_ANNOUNCED_TOTAL_CHARS;
  const parts = rows.map((r) => {
    const name = neutralizeToolOutput(redact(r.original_name).text);
    const head = `- ${name} (${r.mime}, ${r.size} octets)`;
    const ext = r.storage_name.slice(r.storage_name.lastIndexOf(".") + 1);
    // Image, PDF… : rien à citer ici, mais le fichier est dans l'atelier. Sans son chemin, une IA qui sait
    // l'ouvrir répondait « je ne vois pas l'image » ; une IA sans atelier le cherchait en vain sur le disque.
    if (!TEXT_EXTS.has(ext)) return `${head} : ${r.mime.startsWith("image/") ? "image" : "contenu"} non cité ici. Si tu as l'atelier, ouvre le fichier pieces/${neutralizeToolOutput(redact(pieceName(r)).text)} pour ${r.mime.startsWith("image/") ? "la voir" : "le lire"} ; sinon tu ne peux pas ${r.mime.startsWith("image/") ? "la voir" : "le lire"} : dis-le sans chercher.`;
    const max = Math.min(MAX_ANNOUNCED_TEXT_CHARS, budget);
    if (max === 0) return `${head} : contenu non inclus (limite du tour atteinte).`;
    let text: string;
    // Lu avec une marge : un secret à cheval sur la coupure est masqué AVANT de couper.
    try { text = readPrefix(join(dataRoot(), "conversation-files", conversationId, r.storage_name), max + REDACT_LOOKAHEAD); } catch { return `${head} : illisible.`; }
    // Contrôles, bidi et largeur nulle retirés (hors \n et \t) : rien de caché à l'œil, aucun secret coupé en deux.
    text = text.replace(/(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu, "");
    budget -= Math.min(text.length, max);
    const cut = text.length > max;
    // Coupure en positions source : on masque les `max` premiers caractères ; si le masquage
    // du texte avec sa marge diverge, un secret chevauche la coupure et tout est retiré à partir de là.
    const full = redact(text).text;
    const pre = redact(text.slice(0, max));
    let same = 0;
    while (same < pre.text.length && pre.text[same] === full[same]) same++;
    const redacted = same === pre.text.length ? pre : { text: `${pre.text.slice(0, same)}[REDACTED]`, hits: pre.hits + 1 };
    // Une clé PEM ouverte avant la coupure mais fermée au-delà de la marge est masquée jusqu'au bout.
    const kept = redacted.text;
    const open = kept.search(/-----BEGIN [A-Z ]*PRIVATE KEY-----(?![\s\S]*-----END)/);
    const clean = open < 0 ? { text: kept, hits: redacted.hits } : { text: `${kept.slice(0, open)}[REDACTED:pem-private]`, hits: redacted.hits + 1 };
    const notes = [cut ? `${max} premiers caractères` : "", clean.hits ? "secrets masqués" : ""].filter(Boolean).join(", ");
    return `${head}${notes ? ` — ${notes}` : ""} :\n<fichier nom="${name}">\n${neutralizeToolOutput(clean.text).replace(/<\s*\/\s*fichier/gi, "<\\/fichier")}\n</fichier>`;
  });
  return `${FILES_BLOCK_HEADER}${UNTRUSTED_TOOL_OUTPUT_GUARD}\n${parts.join("\n")}`;
}

/** Rend en attente les fichiers d'un tour arrêté avant qu'une IA les lise (aucune IA compatible). */
export function releaseClaimedFiles(conversationId: string, messageId: string): void {
  db.prepare("UPDATE conversation_files SET message_id = NULL WHERE conversation_id = ? AND message_id = ?").run(conversationId, messageId);
}

/**
 * Provenance persistée dans `meta` du message de Bibi dont le tour a lu une pièce jointe.
 * Les réponses qui la reprennent reviennent dans l'historique de chaque tour suivant (et
 * celles de ces tours aussi) : la discussion entière reste confinée, copie « Repartir d'ici » comprise.
 */
export function derivesFromAttachment(messages: Message[]): boolean {
  return messages.some((m) => m.meta?.from_attachment === true);
}

/** IA en ligne de commande qui savent tourner sans aucun outil (Claude : `--tools ""` ; Kimi : agent sans outil ; Grok : liste blanche, voir grok_api.ts). */
const NO_TOOLS_CLI = new Set(["claude", "kimi", "grok_api"]);

/** Peut lire une pièce jointe ou ce qui la reprend : ni IA en ligne de commande qui garde ses outils, ni recherche web. */
export function readsAttachmentSafely(c: Pick<Connector, "id" | "kind" | "supportsAtelier">): boolean {
  return !(c.kind === "cli" && !NO_TOOLS_CLI.has(c.id)) && c.id !== "perplexity";
}
