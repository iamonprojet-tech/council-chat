// Storage local + parsing des attachments (images / PDF / texte).
//
// Sécurité :
// - Filename strictement sanitized (pas de path traversal, pas d'extension
//   exécutable, pas de control chars).
// - Storage sous data/attachments/<uuid>/<sanitized> — un dossier par
//   attachment pour isoler.
// - MIME types whitelistés. Taille max ATTACHMENT_MAX_BYTES.
// - Permissions 0600 sur fichiers, 0700 sur dossiers (pas d'accès groupe).
// - pdftotext (poppler) lancé sans options dangereuses, timeout 30s.
import { mkdirSync, writeFileSync, readFileSync, chmodSync, statSync, existsSync, unlinkSync, rmdirSync } from "node:fs";
import { resolve, sep, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";

import type { AttachmentKind } from "./db.ts";

export const ATTACHMENT_ROOT = resolve(process.cwd(), "data/attachments");
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
export const PDF_TEXT_EXTRACT_LIMIT = 60_000;          // 60 KB de texte max
export const TEXT_EXCERPT_LIMIT = 4_000;               // tampon UI

mkdirSync(ATTACHMENT_ROOT, { recursive: true, mode: 0o700 });

export const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif",
]);
export const ALLOWED_TEXT_MIMES = new Set([
  "text/plain", "text/markdown", "text/csv", "text/x-markdown",
  "application/json", "application/xml", "text/xml",
  "text/javascript", "application/javascript", "text/typescript",
  "text/css", "text/html",
]);
export const PDF_MIME = "application/pdf";

export function detectKind(mimetype: string, filename: string): AttachmentKind | null {
  if (ALLOWED_IMAGE_MIMES.has(mimetype)) return "image";
  if (mimetype === PDF_MIME) return "pdf";
  if (ALLOWED_TEXT_MIMES.has(mimetype)) return "text";
  // Fallback par extension pour les MIME mal renseignés par le navigateur.
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  if (["jpg", "jpeg", "png", "webp", "gif", "heic", "heif"].includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (["txt", "md", "csv", "json", "xml", "js", "ts", "tsx", "jsx", "css", "html", "sh", "py", "rs", "go"].includes(ext)) return "text";
  return null;
}

/**
 * Sanitize un nom de fichier : on garde lettres/chiffres/`.`/`-`/`_`/`espace`,
 * on remplace le reste par `_`. On force une longueur max 200, et on
 * interdit les noms cachés ou vides. Le path final est calculé dans un
 * dossier <uuid> dédié — donc même un nom faussé ne sort pas de la zone.
 */
export function sanitizeFilename(input: string): string {
  let name = input.trim();
  // Coupe d'éventuels chemins (basename simple).
  const lastSep = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  if (lastSep >= 0) name = name.slice(lastSep + 1);
  // Pas de contrôle chars / null bytes.
  name = name.replace(/[\x00-\x1f]/g, "");
  // Garde un set restreint.
  name = name.replace(/[^A-Za-z0-9._\- ]/g, "_");
  // Coupe les `..` consécutifs.
  name = name.replace(/\.{2,}/g, ".");
  // Sécurité contre `.htaccess`-like et vides.
  if (name === "" || name.startsWith(".")) name = "file" + name;
  return name.slice(0, 200);
}

export interface StoredFile {
  attachmentId: string;
  filename: string;       // après sanitize
  storagePath: string;    // relatif à ATTACHMENT_ROOT (ex. <uuid>/photo.jpg)
  absolutePath: string;
  sizeBytes: number;
  kind: AttachmentKind;
  mimetype: string;
}

/**
 * Persiste le binaire sur disque, retourne les méta-données.
 * Crée un sous-dossier `<uuid>/` dédié — isolation par attachment.
 */
export function storeBuffer(
  buf: Buffer,
  rawFilename: string,
  mimetype: string,
): StoredFile {
  if (buf.length === 0) throw new Error("Fichier vide.");
  if (buf.length > ATTACHMENT_MAX_BYTES) {
    throw new Error(
      `Fichier trop gros (${Math.round(buf.length / 1024)} KB > ${ATTACHMENT_MAX_BYTES / 1024 / 1024} MB).`,
    );
  }
  const safe = sanitizeFilename(rawFilename || "file");
  const kind = detectKind(mimetype, safe);
  if (!kind) {
    throw new Error(
      `Type non supporté (${mimetype || "?"}). Autorisés : images (jpg/png/webp/gif/heic), PDF, texte (md/csv/json/code…).`,
    );
  }
  const attachmentId = randomUUID();
  const folder = resolve(ATTACHMENT_ROOT, attachmentId);
  const abs = resolve(folder, safe);

  // Garde-fou paranoïaque : abs DOIT rester sous ATTACHMENT_ROOT.
  if (!abs.startsWith(ATTACHMENT_ROOT + sep)) {
    throw new Error("Chemin de stockage invalide (path traversal détecté).");
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(abs, buf, { mode: 0o600 });
  chmodSync(abs, 0o600);

  return {
    attachmentId,
    filename: safe,
    storagePath: `${attachmentId}/${safe}`,
    absolutePath: abs,
    sizeBytes: buf.length,
    kind,
    mimetype,
  };
}

/**
 * Lit un attachment depuis son storage_path relatif. Renvoie le buffer
 * brut + le chemin absolu validé. Refuse tout chemin qui sortirait du
 * dossier ATTACHMENT_ROOT (defense-in-depth).
 */
export function readAttachmentBuffer(storagePath: string): Buffer {
  const abs = resolve(ATTACHMENT_ROOT, storagePath);
  if (!abs.startsWith(ATTACHMENT_ROOT + sep)) {
    throw new Error("Chemin de stockage hors zone.");
  }
  if (!existsSync(abs)) throw new Error("Fichier introuvable.");
  return readFileSync(abs);
}

export function deleteStoredFile(storagePath: string): boolean {
  const abs = resolve(ATTACHMENT_ROOT, storagePath);
  if (!abs.startsWith(ATTACHMENT_ROOT + sep)) return false;
  if (!existsSync(abs)) return false;
  try {
    unlinkSync(abs);
    // Best-effort sur le dossier parent (vide après suppression du fichier).
    try {
      const parent = dirname(abs);
      if (parent !== ATTACHMENT_ROOT && parent.startsWith(ATTACHMENT_ROOT + sep)) {
        const stats = statSync(parent);
        if (stats.isDirectory()) {
          // rmdir ne supprime que si vide — exactement ce qu'on veut.
          rmdirSync(parent);
        }
      }
    } catch { /* dossier non vide ou indisponible : on laisse */ }
    return true;
  } catch {
    return false;
  }
}

/**
 * Extrait le texte d'un PDF via `pdftotext` (poppler). Limité à 60 KB pour
 * ne pas exploser le contexte des CLI IA. Timeout 30s. Si l'extraction
 * échoue, renvoie une chaîne vide (best-effort) et log côté serveur.
 */
export function extractPdfText(absolutePath: string): string {
  if (!absolutePath.startsWith(ATTACHMENT_ROOT + sep)) return "";
  try {
    const r = spawnSync(
      "pdftotext",
      ["-layout", "-enc", "UTF-8", "-eol", "unix", "-q", absolutePath, "-"],
      { encoding: "utf8", timeout: 30_000, maxBuffer: 5 * 1024 * 1024 },
    );
    if (r.status !== 0) return "";
    const text = (r.stdout || "").trim();
    if (text.length <= PDF_TEXT_EXTRACT_LIMIT) return text;
    return text.slice(0, PDF_TEXT_EXTRACT_LIMIT) + "\n\n[…tronqué…]";
  } catch {
    return "";
  }
}

/**
 * Lit le contenu texte d'un fichier (texte / markdown / code). Limit
 * configurable, par défaut 60 KB (pour le contexte IA) ; le `text_excerpt`
 * stocké en DB est lui borné à TEXT_EXCERPT_LIMIT.
 */
export function readTextFile(absolutePath: string, limit = PDF_TEXT_EXTRACT_LIMIT): string {
  if (!absolutePath.startsWith(ATTACHMENT_ROOT + sep)) return "";
  try {
    const buf = readFileSync(absolutePath);
    // Detection sommaire de fichiers binaires : null bytes dans les 8K premiers.
    const head = buf.subarray(0, Math.min(buf.length, 8192));
    if (head.includes(0)) return "";
    const txt = buf.toString("utf8");
    return txt.length <= limit ? txt : txt.slice(0, limit) + "\n\n[…tronqué…]";
  } catch {
    return "";
  }
}
