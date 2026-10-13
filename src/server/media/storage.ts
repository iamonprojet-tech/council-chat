// PR-OMEGA PR-2 v0.87.0 — Storage local des médias générés.
//
// Layout : data/media/<id>.<ext> + data/media/<id>_thumb.jpg (best-effort).
// Pas de cloud upload pour la nuit ; on download depuis le provider et on
// stocke localement. Un éventuel upload S3/R2 sera une PR ultérieure.

import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { assertPublicHttpUrl } from "../mcp/external/ssrf_guard.ts";
import { dataPath } from "../data_root.ts";

const MEDIA_DIR = process.env.BOBY_MEDIA_DIR
  ? resolve(process.env.BOBY_MEDIA_DIR)
  : dataPath("media");

/** Borne dure anti-OOM sur un download média (256 MiB). */
const MAX_MEDIA_BYTES = 256 * 1024 * 1024;
const MAX_REDIRECTS = 5;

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
  const { response: res, finalUrl } = await fetchPublicMediaResponse(url);
  if (!res.ok) {
    throw new Error(`download failed ${res.status} for ${finalUrl}`);
  }
  // Borne taille : Content-Length d'abord (peut mentir/manquer), puis lecture
  // streamée capée → on n'alloue jamais plus de MAX_MEDIA_BYTES en mémoire.
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_MEDIA_BYTES) {
    throw new Error(`media too large: ${declared} bytes > ${MAX_MEDIA_BYTES}`);
  }
  const buf = await readBodyCapped(res, MAX_MEDIA_BYTES);
  writeFileSync(path, buf);
  return { path, size: buf.length };
}

export async function fetchPublicMediaResponse(
  url: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ response: Response; finalUrl: string }> {
  let current = url;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    // L'URL vient d'une réponse provider (externe = untrusted). On valide
    // chaque hop de redirection avant fetch pour fermer le redirect-SSRF.
    await assertPublicHttpUrl(current);
    const res = await fetchImpl(current, {
      headers: { "User-Agent": "boby-media/1.0" },
      redirect: "manual",
      signal: AbortSignal.timeout(120_000),
    });
    if (res.status < 300 || res.status >= 400) {
      return { response: res, finalUrl: current };
    }
    const location = res.headers.get("location");
    if (!location) {
      throw new Error(`download redirect ${res.status} without Location for ${current}`);
    }
    current = new URL(location, current).toString();
  }
  throw new Error(`download redirect limit exceeded for ${url}`);
}

/** Lit le corps d'une réponse en abandonnant dès que `maxBytes` est dépassé. */
async function readBodyCapped(res: Response, maxBytes: number): Promise<Buffer> {
  const reader = res.body?.getReader();
  if (!reader) {
    // Pas de stream (edge/mock) : fallback arrayBuffer borné après coup.
    const ab = Buffer.from(await res.arrayBuffer());
    if (ab.length > maxBytes) throw new Error(`media too large: ${ab.length} bytes > ${maxBytes}`);
    return ab;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`media too large: > ${maxBytes} bytes`);
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks);
}

export function readMediaBlob(id: string, type: "image" | "video" | "audio"): Buffer | null {
  const path = pathForMedia(id, type);
  if (!existsSync(path)) return null;
  return readFileSync(path);
}

export function mediaDir(): string {
  return MEDIA_DIR;
}
