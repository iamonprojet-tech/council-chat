// Client R2 (S3-compatible) pour l'ancrage WORM — PutObject signé AWS SigV4.
//
// ⚠️ IMPORTANT (vérifié Codex + doc Cloudflare, 6-juin-2026) : R2 ne supporte PAS
// les headers S3 Object-Lock par objet (x-amz-object-lock-mode / -retain-until-date
// / legal-hold). L'immutabilité WORM ne vient PAS de cet appel : elle vient d'une
// R2 BUCKET LOCK RULE configurée par Bibi sur le prefix `audit-checkpoints/` (30j).
// Ce PutObject ne fait qu'ÉCRIRE l'objet ; la règle bucket le rend immuable.
// → Ne JAMAIS envoyer de header x-amz-object-lock-* ici (échouerait à l'activation).
//
// Idempotence : `If-None-Match: *` (la clé est déterministe) → 412 Precondition
// Failed = objet déjà ancré = succès silencieux (pas une erreur).
//
// Sécurité : aucune dépendance npm (node:crypto + fetch global Node 22). Timeout
// strict (AbortController). Les erreurs ne contiennent JAMAIS le body R2 complet ni
// l'Authorization (fuite access-key / canonical request) — statut + request-id max.

import { createHash, createHmac } from "node:crypto";
import type { WormAnchorConfig } from "./audit_worm_anchor.ts";

export const R2_PUT_TIMEOUT_MS = 10_000;
const ALGORITHM = "AWS4-HMAC-SHA256";
const REGION = "auto"; // R2 : région fixe "auto"
const SERVICE = "s3";

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}
function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", typeof key === "string" ? Buffer.from(key, "utf8") : key)
    .update(data, "utf8")
    .digest();
}
function hmacHex(key: Buffer, data: string): string {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}

// {amzDate: YYYYMMDDTHHMMSSZ, dateStamp: YYYYMMDD} en UTC.
export function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const p = (n: number, w = 2): string => String(n).padStart(w, "0");
  const Y = date.getUTCFullYear();
  const M = p(date.getUTCMonth() + 1);
  const D = p(date.getUTCDate());
  const h = p(date.getUTCHours());
  const m = p(date.getUTCMinutes());
  const s = p(date.getUTCSeconds());
  return { amzDate: `${Y}${M}${D}T${h}${m}${s}Z`, dateStamp: `${Y}${M}${D}` };
}

// Encode un object-key en URI canonique S3 : chaque segment encodé, '/' préservé.
function canonicalUri(bucket: string, objectKey: string): string {
  const enc = (seg: string): string => encodeURIComponent(seg).replace(/[!*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const parts = `${bucket}/${objectKey}`.split("/").map(enc);
  return `/${parts.join("/")}`;
}

export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
}

// Allowlist STRICTE account-bound (audit Codex AVANT). Ce module est l'ancrage WORM
// R2, PAS un client S3 générique : l'endpoint DOIT être l'API S3 R2 de CE compte.
// On exige https, host EXACT `<accountId>[.<eu|fedramp>].r2.cloudflarestorage.com`,
// sans path/query/hash/userinfo, port 443/vide. Rejette IP/localhost/custom/MinIO →
// ferme le SSRF + la fuite de l'Authorization SigV4 si R2_ENDPOINT est compromis.
// (À valider AUSSI au boot/activation pour fail-fast — défense en profondeur.)
export function validateR2Endpoint(cfg: WormAnchorConfig): URL {
  if (!cfg.accountId) throw new Error("R2 config incomplète : accountId requis");
  const url = new URL(cfg.endpoint ?? `https://${cfg.accountId}.r2.cloudflarestorage.com`);
  if (url.protocol !== "https:") throw new Error("R2_ENDPOINT invalide : https requis");
  if (url.username || url.password) throw new Error("R2_ENDPOINT invalide : userinfo interdit");
  if (url.search || url.hash || (url.pathname && url.pathname !== "/")) {
    throw new Error("R2_ENDPOINT invalide : origine sans path/query/hash");
  }
  if (url.port && url.port !== "443") throw new Error("R2_ENDPOINT invalide : port 443 uniquement");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const acct = String(cfg.accountId).toLowerCase();
  const allowed = [
    `${acct}.r2.cloudflarestorage.com`,
    `${acct}.eu.r2.cloudflarestorage.com`,
    `${acct}.fedramp.r2.cloudflarestorage.com`,
  ];
  if (!allowed.includes(host)) {
    throw new Error("R2_ENDPOINT invalide : host non autorisé (attendu <accountId>[.eu|.fedramp].r2.cloudflarestorage.com)");
  }
  return url;
}

// PUR + DÉTERMINISTE (testable golden) : construit l'URL + les headers signés SigV4
// pour un PutObject R2. Aucun réseau. `headers` n'inclut JAMAIS de header Object-Lock.
export function buildSignedPutRequest(args: {
  cfg: WormAnchorConfig;
  objectKey: string;
  body: string;
  date: Date;
  retainDays: number;
}): SignedRequest {
  const { cfg, objectKey, body, date, retainDays } = args;
  if (!cfg.accountId || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error("R2 config incomplète (accountId/bucket/accessKeyId/secretAccessKey)");
  }
  // Endpoint = ORIGINE pure (protocole+host). On rejette tout path/query/hash : la
  // canonical URI signée est /bucket/key ; un endpoint avec path produirait une URL
  // (//bucket ou /path/bucket) incohérente avec la signature → 403 (Codex LOW).
  // Validation endpoint AVANT toute signature SigV4 (défense en profondeur, audit Codex).
  const endpointUrl = validateR2Endpoint(cfg);
  const origin = endpointUrl.origin;
  const host = endpointUrl.host;
  const uri = canonicalUri(cfg.bucket, objectKey);
  const { amzDate, dateStamp } = formatAmzDate(date);
  const payloadHash = sha256Hex(body);

  // Headers réellement envoyés ET signés (triés lowercase). PAS de x-amz-object-lock-*.
  const signedHeadersMap: Record<string, string> = {
    "content-type": "application/json",
    host,
    "if-none-match": "*",
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    "x-amz-meta-retain-days": String(retainDays), // informatif (la règle bucket fait foi)
  };
  const sortedNames = Object.keys(signedHeadersMap).sort();
  const canonicalHeaders = sortedNames.map((n) => `${n}:${signedHeadersMap[n].trim()}\n`).join("");
  const signedHeaders = sortedNames.join(";");

  const canonicalRequest = ["PUT", uri, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const credentialScope = `${dateStamp}/${REGION}/${SERVICE}/aws4_request`;
  const stringToSign = [ALGORITHM, amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, REGION);
  const kService = hmac(kRegion, SERVICE);
  const kSigning = hmac(kService, "aws4_request");
  const signature = hmacHex(kSigning, stringToSign);

  const authorization = `${ALGORITHM} Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return {
    url: `${origin}${uri}`,
    headers: { ...signedHeadersMap, authorization },
  };
}

export interface R2Deps {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
}

// Factory → fonction conforme à AnchorDeps.putObjectWorm
// (objectKey, body, objectLockDays, cfg) => Promise<void>. objectLockDays = retention
// VOULUE (la règle bucket l'applique ; ici seulement métadonnée). Throw (scrubé) sur
// échec réseau/HTTP ≠ 2xx/412 → capturé par anchorCheckpoint (fail-safe, best-effort).
export function makeR2AnchorPut(deps: R2Deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? ((): Date => new Date());
  const timeoutMs = deps.timeoutMs ?? R2_PUT_TIMEOUT_MS;
  return async function putObjectR2Anchor(
    objectKey: string,
    body: string,
    objectLockDays: number,
    cfg: WormAnchorConfig,
  ): Promise<void> {
    const signed = buildSignedPutRequest({ cfg, objectKey, body, date: now(), retainDays: objectLockDays });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetchImpl(signed.url, {
        method: "PUT",
        headers: signed.headers,
        body,
        signal: ac.signal,
      });
      // 200/201 = écrit ; 412 = déjà présent (If-None-Match, clé déterministe) = OK.
      if (res.status === 200 || res.status === 201 || res.status === 412) return;
      const reqId = res.headers?.get?.("cf-ray") ?? res.headers?.get?.("x-amz-request-id") ?? "?";
      // Scrub : statut + request-id seulement (jamais le body ni l'Authorization).
      throw new Error(`R2 PutObject HTTP ${res.status} (req ${reqId})`);
    } finally {
      clearTimeout(timer);
    }
  };
}

export default { buildSignedPutRequest, makeR2AnchorPut, formatAmzDate };
