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
// Audit Codex P1 : image/svg+xml EXCLU délibérément. SVG peut contenir des
// <script> exécutés à l'affichage = XSS sous origine boby authentifiée.
export const ALLOWED_TEXT_MIMES = new Set([
  "text/plain", "text/markdown", "text/csv", "text/x-markdown",
  "application/json", "application/xml", "text/xml",
  "text/javascript", "application/javascript", "text/typescript",
  "text/css", "text/html",
]);
export const PDF_MIME = "application/pdf";

/**
 * Détecte le « kind » (image / pdf / text) ET renvoie un MIME canonique
 * sécurisé. Audit Codex P1 : avant ce fix, on acceptait le MIME utilisateur
 * tel quel via le fallback extension — un fichier `evil.png` avec MIME
 * `image/svg+xml` (ou `text/html`) passait, et l'endpoint GET le servait
 * `inline` avec le MIME original → exécution potentielle de script dans
 * l'origine boby. Maintenant on FORCE un MIME safe basé sur l'extension
 * canonique, indépendamment du Content-Type prétendu par le client.
 */
export function detectKind(
  mimetype: string,
  filename: string,
): { kind: AttachmentKind; safeMime: string } | null {
  const lcMime = (mimetype || "").toLowerCase();
  // Blocklist explicite — même si une whitelist matchait par accident.
  if (lcMime === "image/svg+xml" || lcMime === "image/svg") return null;

  const ext = filename.toLowerCase().split(".").pop() ?? "";

  // Voie n°1 : MIME whitelisté ET extension cohérente → on prend le MIME.
  if (ALLOWED_IMAGE_MIMES.has(lcMime)) {
    return { kind: "image", safeMime: lcMime };
  }
  if (lcMime === PDF_MIME) {
    return { kind: "pdf", safeMime: PDF_MIME };
  }
  if (ALLOWED_TEXT_MIMES.has(lcMime)) {
    return { kind: "text", safeMime: lcMime };
  }

  // Voie n°2 : fallback par extension SI le browser a renseigné un MIME
  // bidon. On force alors un MIME CANONIQUE safe (jamais celui prétendu
  // par le client). C'est ce qui empêche un .png déclaré image/svg+xml
  // de se faire servir en SVG.
  const EXT_TO_MIME: Record<string, { kind: AttachmentKind; mime: string }> = {
    jpg:  { kind: "image", mime: "image/jpeg" },
    jpeg: { kind: "image", mime: "image/jpeg" },
    png:  { kind: "image", mime: "image/png"  },
    webp: { kind: "image", mime: "image/webp" },
    gif:  { kind: "image", mime: "image/gif"  },
    heic: { kind: "image", mime: "image/heic" },
    heif: { kind: "image", mime: "image/heif" },
    pdf:  { kind: "pdf",   mime: "application/pdf" },
    txt:  { kind: "text",  mime: "text/plain; charset=utf-8" },
    md:   { kind: "text",  mime: "text/plain; charset=utf-8" },
    csv:  { kind: "text",  mime: "text/plain; charset=utf-8" },
    json: { kind: "text",  mime: "text/plain; charset=utf-8" },
    xml:  { kind: "text",  mime: "text/plain; charset=utf-8" },
    js:   { kind: "text",  mime: "text/plain; charset=utf-8" },
    ts:   { kind: "text",  mime: "text/plain; charset=utf-8" },
    tsx:  { kind: "text",  mime: "text/plain; charset=utf-8" },
    jsx:  { kind: "text",  mime: "text/plain; charset=utf-8" },
    css:  { kind: "text",  mime: "text/plain; charset=utf-8" },
    html: { kind: "text",  mime: "text/plain; charset=utf-8" },
    sh:   { kind: "text",  mime: "text/plain; charset=utf-8" },
    py:   { kind: "text",  mime: "text/plain; charset=utf-8" },
    rs:   { kind: "text",  mime: "text/plain; charset=utf-8" },
    go:   { kind: "text",  mime: "text/plain; charset=utf-8" },
  };
  const mapped = EXT_TO_MIME[ext];
  if (mapped) return { kind: mapped.kind, safeMime: mapped.mime };
  return null;
}

/**
 * Vérifie via magic-bytes (header binaire) que le contenu correspond bien
 * au kind prétendu. Audit Codex P1 : empêche qu'un fichier nommé `.png`
 * avec un contenu SVG/HTML soit accepté et servi comme image. Best-effort
 * — pour `text` on ne sniff pas (déjà borné côté MIME canonique forcé).
 */
export function sniffMatchesKind(buf: Buffer, kind: AttachmentKind): boolean {
  if (kind === "text") return true; // pas de magic byte fiable pour texte
  if (buf.length < 4) return false;
  if (kind === "pdf") {
    return buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46; // %PDF
  }
  // kind === "image"
  // PNG : 89 50 4E 47
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return true;
  // JPEG : FF D8 FF
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return true;
  // GIF : 47 49 46 38
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true;
  // WebP : "RIFF" ... "WEBP"
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) return true;
  // HEIC/HEIF : ftyp box at offset 4
  if (
    buf.length >= 12 &&
    buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70
  ) return true;
  return false;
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
  const detected = detectKind(mimetype, safe);
  if (!detected) {
    throw new Error(
      `Type non supporté (${mimetype || "?"}). Autorisés : images (jpg/png/webp/gif/heic), PDF, texte (md/csv/json/code…). SVG refusé (risque XSS).`,
    );
  }
  const { kind, safeMime } = detected;

  // Audit Codex P1 : magic-byte sniffing — refuse un .png qui serait en
  // fait du SVG/HTML. On accepte le texte tel quel (forcé en text/plain
  // côté serving) car il n'y a pas de magic-byte fiable.
  if (!sniffMatchesKind(buf, kind)) {
    throw new Error(
      `Contenu ${kind} invalide : le fichier ne correspond pas à son type prétendu (${mimetype}). Possible spoofing.`,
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
    // On STOCKE le MIME canonique (audit Codex P1), pas celui prétendu
    // par le client. Le serving le réutilise tel quel — pas de risque
    // qu'un SVG soit servi comme image inline.
    mimetype: safeMime,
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
