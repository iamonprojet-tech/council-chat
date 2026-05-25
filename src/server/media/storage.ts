// PR-OMEGA PR-2 v0.87.0 — Storage local des médias générés.
//
// Layout : data/media/<id>.<ext> + data/media/<id>_thumb.jpg (best-effort).
// Pas de cloud upload pour la nuit ; on download depuis le provider et on
// stocke localement. Un éventuel upload S3/R2 sera une PR ultérieure.

import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const MEDIA_DIR = process.env.BOBY_MEDIA_DIR
  ? resolve(process.env.BOBY_MEDIA_DIR)
  : resolve(process.cwd(), "data/media");

mkdirSync(MEDIA_DIR, { recursive: true });

function extForType(type: "image" | "video" | "audio", fallback = "bin"): string {
  if (type === "video") return "mp4";
  if (type === "image") return "jpg";
  if (type === "audio") return "mp3";
  return fallback;
}

/** Path absolu pour un media id. */
export function pathForMedia(id: string, type: "image" | "video" | "audio"): string {
  return resolve(MEDIA_DIR, `${id}.${extForType(type)}`);
}

export function pathForThumbnail(id: string): string {
  return resolve(MEDIA_DIR, `${id}_thumb.jpg`);
}

/** Télécharge un media depuis une URL HTTP et stocke localement. */
export async function downloadAndStore(
  id: string,
  type: "image" | "video" | "audio",
  url: string,
): Promise<{ path: string; size: number }> {
  const path = pathForMedia(id, type);
  const res = await fetch(url, {
    headers: { "User-Agent": "boby-media/1.0" },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    throw new Error(`download failed ${res.status} for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(path, buf);
  return { path, size: buf.length };
}

export function readMediaBlob(id: string, type: "image" | "video" | "audio"): Buffer | null {
  const path = pathForMedia(id, type);
  if (!existsSync(path)) return null;
  return readFileSync(path);
}

export function mediaDir(): string {
  return MEDIA_DIR;
}
