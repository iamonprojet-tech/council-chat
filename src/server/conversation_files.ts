// LibreChat 4 / plan v3 2.5 — pièces jointes d'une discussion, côté serveur.
//
// Un fichier par requête (corps brut application/octet-stream, nom d'origine
// dans l'en-tête X-File-Name encodé par encodeURIComponent) : pas d'analyseur
// multipart à ajouter, et l'écran reçoit naturellement une réponse par fichier.
// Le fichier reste `pending` (message_id NULL) jusqu'à l'envoi qui le désigne
// (`fileIds` de la commande send) : un dépôt abandonné n'est jamais annoncé.
import { randomUUID } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { dataRoot } from "./data_root.ts";
import { db, getConversation } from "./db.ts";
import { redact } from "./redact.ts";
import { neutralizeToolOutput, UNTRUSTED_TOOL_OUTPUT_GUARD } from "./security/tool_output_guard.ts";

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_NAME_CHARS = 120;
const MAX_ANNOUNCED_TEXT_CHARS = 20_000; // par fichier
const MAX_ANNOUNCED_TOTAL_CHARS = 40_000; // pour tout le tour
export const MAX_PENDING_FILES = 10;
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
};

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

/** Nom affichable sûr : ni séparateur, ni `..`, ni contrôle, ni balise, longueur bornée. */
export function cleanFileName(raw: string): string {
  let name = raw.normalize("NFC").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069/\\<>"]/g, "_");
  while (name.includes("..")) name = name.replace(/\.\.+/g, ".");
  name = name.replace(/^[.\s]+/, "").trim();
  if (name.length > MAX_NAME_CHARS) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 6 ? name.slice(dot) : "";
    name = name.slice(0, MAX_NAME_CHARS - ext.length) + ext;
  }
  return name;
}

/** Le contenu correspond-il à l'extension annoncée ? Jamais le Content-Type client. */
function contentMatches(ext: string, buf: Buffer): boolean {
  const starts = (sig: number[]) => sig.every((b, i) => buf[i] === b);
  const zip = starts([0x50, 0x4b, 0x03, 0x04]);
  switch (ext) {
    case "pdf": return buf.subarray(0, 5).toString("latin1") === "%PDF-";
    case "png": return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "jpg": case "jpeg": return starts([0xff, 0xd8, 0xff]);
    case "docx": return zip && buf.includes("word/");
    case "xlsx": return zip && buf.includes("xl/");
    default: // txt, md, csv : UTF-8 valide sans octet nul
      if (buf.includes(0)) return false;
      try { new TextDecoder("utf-8", { fatal: true }).decode(buf); return true; } catch { return false; }
  }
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

export function registerConversationFileRoutes(app: FastifyInstance): void {
  app.register(async (scope) => {
    scope.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));
    scope.setErrorHandler((err: { code?: string; statusCode?: number }, _req, reply) => {
      if (err.code === "FST_ERR_CTP_BODY_TOO_LARGE") return fail(reply, 413, "FILE_TOO_LARGE", "Fichier trop gros (20 Mo maximum)");
      if (err.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") return fail(reply, 415, "FILE_TYPE_REFUSED", "Envoyer le fichier en application/octet-stream");
      return fail(reply, err.statusCode ?? 500, "UPLOAD_FAILED", "Dépôt impossible");
    });

    scope.post("/api/conversations/:id/files", { bodyLimit: MAX_FILE_BYTES }, async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!getConversation(id)) return fail(reply, 404, "CONVERSATION_NOT_FOUND", "Conversation introuvable");
      let name: string;
      try { name = cleanFileName(decodeURIComponent(String(req.headers["x-file-name"] ?? ""))); } catch { name = ""; }
      if (!name) return fail(reply, 400, "FILE_NAME_INVALID", "Nom de fichier invalide");
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) return fail(reply, 400, "FILE_EMPTY", "Fichier vide");
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
      if (!MIME[ext] || !contentMatches(ext, body)) {
        return fail(reply, 415, "FILE_TYPE_REFUSED", "Type refusé (pdf, txt, md, csv, png, jpg, docx, xlsx)");
      }
      const pending = db.prepare("SELECT COUNT(*) AS n FROM conversation_files WHERE conversation_id = ? AND message_id IS NULL").get(id) as { n: number };
      if (pending.n >= MAX_PENDING_FILES) return fail(reply, 409, "TOO_MANY_FILES", `${MAX_PENDING_FILES} fichiers au plus par message`);
      const row: FileRow = {
        id: randomUUID(), conversation_id: id, message_id: null, original_name: name,
        storage_name: `${randomUUID()}.${ext}`, mime: MIME[ext], size: body.length, created_at: new Date().toISOString(),
      };
      let path: string | null = null;
      try {
        const target = join(conversationDir(id), row.storage_name);
        const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        path = target;
        try { writeFileSync(fd, body); } finally { closeSync(fd); }
      } catch {
        if (path) try { unlinkSync(path); } catch { /* déjà absent */ }
        return fail(reply, 500, "STORAGE_REFUSED", "Stockage refusé");
      }
      try {
        db.prepare(
          "INSERT INTO conversation_files (id,conversation_id,message_id,original_name,storage_name,mime,size,created_at) VALUES (?,?,?,?,?,?,?,?)",
        ).run(row.id, row.conversation_id, null, row.original_name, row.storage_name, row.mime, row.size, row.created_at);
      } catch {
        unlinkSync(path);
        return fail(reply, 500, "STORAGE_REFUSED", "Stockage refusé");
      }
      return reply.code(201).send({ ok: true, file: publicFile(row) });
    });

    scope.get("/api/conversations/:id/files", async (req, reply) => {
      const { id } = req.params as { id: string };
      if (!getConversation(id)) return fail(reply, 404, "CONVERSATION_NOT_FOUND", "Conversation introuvable");
      const rows = db.prepare("SELECT * FROM conversation_files WHERE conversation_id = ? ORDER BY created_at, id").all(id) as unknown as FileRow[];
      return { ok: true, files: rows.map(publicFile) };
    });
  });
}

/** Les `maxChars` premiers caractères d'un fichier texte, sans lire au-delà. */
function readPrefix(path: string, maxChars: number): string {
  const buf = Buffer.alloc(maxChars * 4 + 4);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString("utf8");
  } finally { closeSync(fd); }
}

/**
 * Rattache au message les fichiers en attente désignés par l'envoi (de cette
 * discussion seulement) et renvoie le bloc qui les annonce aux IA (null s'il
 * n'y en a pas). Une fois rattachés, ils ne sont plus jamais réannoncés.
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
    if (!TEXT_EXTS.has(ext)) return `${head} : contenu non extrait.`;
    const max = Math.min(MAX_ANNOUNCED_TEXT_CHARS, budget);
    if (max === 0) return `${head} : contenu non inclus (limite du tour atteinte).`;
    let text: string;
    try { text = readPrefix(join(dataRoot(), "conversation-files", conversationId, r.storage_name), max + 1); } catch { return `${head} : illisible.`; }
    budget -= Math.min(text.length, max);
    const cut = text.length > max;
    const clean = redact(text.slice(0, max)); // jamais un secret reconnu vers les IA
    const notes = [cut ? `${max} premiers caractères` : "", clean.hits ? "secrets masqués" : ""].filter(Boolean).join(", ");
    return `${head}${notes ? ` — ${notes}` : ""} :\n<fichier nom="${name}">\n${neutralizeToolOutput(clean.text).replace(/<\/fichier/gi, "<\\/fichier")}\n</fichier>`;
  });
  return `[Fichiers joints à ce message]\n${UNTRUSTED_TOOL_OUTPUT_GUARD}\n${parts.join("\n")}`;
}
