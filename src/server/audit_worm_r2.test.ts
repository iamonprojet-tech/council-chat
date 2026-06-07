// Tests du client R2 (SigV4 PutObject) — PURS (0 réseau réel : fetch injecté). Verrouille :
// signature SigV4 déterministe + structure, ZÉRO header Object-Lock (R2 ne le supporte pas),
// idempotence If-None-Match (412 = OK), erreurs scrubées (aucune fuite secret/body/auth).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildSignedPutRequest,
  makeR2AnchorPut,
  formatAmzDate,
} from "./audit_worm_r2.ts";
import type { WormAnchorConfig } from "./audit_worm_anchor.ts";

const CFG: WormAnchorConfig = {
  enabled: true,
  bucket: "boby-audit",
  endpoint: null,
  accountId: "acc123",
  accessKeyId: "ak123",
  secretAccessKey: "sk123",
  objectLockDays: 30,
  keyPrefix: "audit-checkpoints/",
};
const KEY = "audit-checkpoints/6428-abcdef0123456789.json";
const BODY = '{"tipRowid":6428,"tipEventHash":"abcdef0123456789"}';
const DATE = new Date("2026-06-06T20:00:00.000Z");

test("formatAmzDate : UTC YYYYMMDDTHHMMSSZ + YYYYMMDD", () => {
  const { amzDate, dateStamp } = formatAmzDate(DATE);
  assert.equal(amzDate, "20260606T200000Z");
  assert.equal(dateStamp, "20260606");
});

test("buildSignedPutRequest : structure SigV4 + scope auto/s3 + signedHeaders exacts", () => {
  const r = buildSignedPutRequest({ cfg: CFG, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  assert.equal(r.url, "https://acc123.r2.cloudflarestorage.com/boby-audit/audit-checkpoints/6428-abcdef0123456789.json");
  assert.match(r.headers.authorization, /^AWS4-HMAC-SHA256 Credential=ak123\/20260606\/auto\/s3\/aws4_request, SignedHeaders=content-type;host;if-none-match;x-amz-content-sha256;x-amz-date;x-amz-meta-retain-days, Signature=[0-9a-f]{64}$/);
});

test("buildSignedPutRequest : x-amz-content-sha256 = sha256(body) + if-none-match * + retain-days", () => {
  const r = buildSignedPutRequest({ cfg: CFG, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  assert.equal(r.headers["x-amz-content-sha256"], createHash("sha256").update(BODY, "utf8").digest("hex"));
  assert.equal(r.headers["if-none-match"], "*");
  assert.equal(r.headers["x-amz-meta-retain-days"], "30");
  assert.equal(r.headers["content-type"], "application/json");
});

test("buildSignedPutRequest : AUCUN header Object-Lock (R2 ne le supporte pas)", () => {
  const r = buildSignedPutRequest({ cfg: CFG, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  for (const k of Object.keys(r.headers)) {
    assert.ok(!/object-lock|legal-hold|retain-until/i.test(k), `header interdit: ${k}`);
  }
});

test("buildSignedPutRequest : déterministe (mêmes entrées → même signature)", () => {
  const a = buildSignedPutRequest({ cfg: CFG, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  const b = buildSignedPutRequest({ cfg: CFG, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  assert.equal(a.headers.authorization, b.headers.authorization);
});

test("buildSignedPutRequest : body différent → signature différente", () => {
  const a = buildSignedPutRequest({ cfg: CFG, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  const b = buildSignedPutRequest({ cfg: CFG, objectKey: KEY, body: BODY + "x", date: DATE, retainDays: 30 });
  assert.notEqual(a.headers.authorization, b.headers.authorization);
});

test("buildSignedPutRequest : endpoint juridictionnel R2 (eu) account-bound → accepté", () => {
  const r = buildSignedPutRequest({ cfg: { ...CFG, endpoint: "https://acc123.eu.r2.cloudflarestorage.com" }, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  assert.ok(r.url.startsWith("https://acc123.eu.r2.cloudflarestorage.com/boby-audit/"));
});

test("buildSignedPutRequest : endpoint R2 account-bound + trailing slash → normalisé (pas de //)", () => {
  const r = buildSignedPutRequest({ cfg: { ...CFG, endpoint: "https://acc123.r2.cloudflarestorage.com/" }, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  assert.equal(r.url, "https://acc123.r2.cloudflarestorage.com/boby-audit/audit-checkpoints/6428-abcdef0123456789.json");
});

test("buildSignedPutRequest : endpoint avec path/query → REJET (signature mismatch évité)", () => {
  assert.throws(() => buildSignedPutRequest({ cfg: { ...CFG, endpoint: "https://acc123.r2.cloudflarestorage.com/foo" }, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 }), /R2_ENDPOINT invalide/);
  assert.throws(() => buildSignedPutRequest({ cfg: { ...CFG, endpoint: "https://acc123.r2.cloudflarestorage.com?a=1" }, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 }), /R2_ENDPOINT invalide/);
});

test("validateR2Endpoint : allowlist account-bound stricte — SSRF fermé (audit Codex max)", () => {
  const ok = (ep: string | null) => buildSignedPutRequest({ cfg: { ...CFG, endpoint: ep }, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 });
  // défaut (null) = account host → OK
  assert.ok(ok(null).url.startsWith("https://acc123.r2.cloudflarestorage.com/"));
  // REJETS : http, localhost, IP littérale, custom/MinIO, userinfo, port ≠ 443, autre compte
  for (const bad of [
    "http://acc123.r2.cloudflarestorage.com",        // pas https
    "https://localhost",                              // localhost
    "https://127.0.0.1",                              // IP loopback
    "https://169.254.169.254",                        // link-local (IMDS)
    "https://10.0.0.5",                               // IP privée
    "https://custom.example.com",                     // domaine arbitraire
    "https://minio.local",                            // MinIO
    "https://user:pass@acc123.r2.cloudflarestorage.com", // userinfo
    "https://acc123.r2.cloudflarestorage.com:8443",   // port ≠ 443
    "https://evil.r2.cloudflarestorage.com",          // mauvais compte (préfixe attaquant)
    "https://acc123.r2.cloudflarestorage.com.evil.com", // suffixe trompeur
  ]) {
    assert.throws(() => ok(bad), /R2_ENDPOINT invalide/, `doit rejeter: ${bad}`);
  }
});

test("buildSignedPutRequest : cfg incomplète → throw", () => {
  assert.throws(() => buildSignedPutRequest({ cfg: { ...CFG, secretAccessKey: null }, objectKey: KEY, body: BODY, date: DATE, retainDays: 30 }), /config incomplète/);
});

// ── makeR2AnchorPut (fetch injecté) ─────────────────────────────────────────

function fakeRes(status: number, headers: Record<string, string> = {}): Response {
  return {
    status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  } as unknown as Response;
}

test("putObjectR2Anchor : 200 → résout, PUT avec body + Authorization", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const put = makeR2AnchorPut({
    now: () => DATE,
    fetchImpl: (async (url, init) => { calls.push({ url: String(url), init: init as RequestInit }); return fakeRes(200); }) as typeof fetch,
  });
  await put(KEY, BODY, 30, CFG);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "PUT");
  assert.equal(calls[0].init.body, BODY);
  const h = calls[0].init.headers as Record<string, string>;
  assert.match(h.authorization, /^AWS4-HMAC-SHA256/);
  assert.equal(h["if-none-match"], "*");
});

test("putObjectR2Anchor : 412 Precondition Failed → résout (idempotent, déjà ancré)", async () => {
  const put = makeR2AnchorPut({ now: () => DATE, fetchImpl: (async () => fakeRes(412)) as typeof fetch });
  await assert.doesNotReject(() => put(KEY, BODY, 30, CFG));
});

test("putObjectR2Anchor : 500 → throw SCRUBÉ (ni body ni Authorization ni secret)", async () => {
  const put = makeR2AnchorPut({
    now: () => DATE,
    fetchImpl: (async () => fakeRes(500, { "cf-ray": "ray123" })) as typeof fetch,
  });
  await assert.rejects(
    () => put(KEY, BODY, 30, CFG),
    (err: Error) => {
      assert.match(err.message, /HTTP 500/);
      assert.match(err.message, /ray123/);
      assert.ok(!/sk123/.test(err.message), "ne doit pas fuiter le secret");
      assert.ok(!/AWS4-HMAC/.test(err.message), "ne doit pas fuiter l'Authorization");
      return true;
    },
  );
});

test("putObjectR2Anchor : timeout → abort (signal honoré)", async () => {
  const put = makeR2AnchorPut({
    now: () => DATE,
    timeoutMs: 10,
    fetchImpl: ((_url, init) => new Promise((_resolve, reject) => {
      const sig = (init as RequestInit).signal as AbortSignal;
      sig.addEventListener("abort", () => reject(new Error("aborted")));
    })) as typeof fetch,
  });
  await assert.rejects(() => put(KEY, BODY, 30, CFG), /aborted/);
});
