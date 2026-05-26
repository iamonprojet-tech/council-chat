// PR-V100 Module 1 — Tests OAuth Authorization Server pour extension.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-oauth-ext-test.sqlite";

const { verifyAccessToken } = await import("./extension.ts");
const { db } = await import("../db.ts");

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("base64url");
}

function randomTok(): string {
  return randomBytes(32).toString("base64url");
}

function isoFromNow(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function isoFromPast(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

test("verifyAccessToken rejette un token vide ou mal préfixé", () => {
  assert.equal(verifyAccessToken("").valid, false);
  assert.equal(verifyAccessToken("random_token_no_prefix").valid, false);
  assert.equal(verifyAccessToken("wrong_prefix_xyz").valid, false);
});

test("verifyAccessToken rejette un token inconnu", () => {
  const fakeToken = "boby_ext_" + randomTok();
  const r = verifyAccessToken(fakeToken);
  assert.equal(r.valid, false);
  assert.equal(r.reason, "unknown_token");
});

test("verifyAccessToken accepte un token valide en DB", () => {
  // Setup : insertion directe d'un token live
  const access = "boby_ext_" + randomTok();
  const refresh = "boby_ext_rt_" + randomTok();
  db.prepare(
    `INSERT INTO oauth_extension_tokens
     (access_token_hash, refresh_token_hash, client_id, user_id, scope,
      access_expires_at, refresh_expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sha256(access),
    sha256(refresh),
    "ext_test_client",
    "bibi",
    "extension:control site:notion.so:write",
    isoFromNow(60_000),
    isoFromNow(60_000 * 60),
    new Date().toISOString(),
  );
  const r = verifyAccessToken(access);
  assert.equal(r.valid, true);
  assert.equal(r.user_id, "bibi");
  assert.equal(r.client_id, "ext_test_client");
  assert.match(r.scope ?? "", /extension:control/);
  db.prepare(`DELETE FROM oauth_extension_tokens WHERE access_token_hash = ?`).run(sha256(access));
});

test("verifyAccessToken rejette un token expiré", () => {
  const access = "boby_ext_" + randomTok();
  const refresh = "boby_ext_rt_" + randomTok();
  db.prepare(
    `INSERT INTO oauth_extension_tokens
     (access_token_hash, refresh_token_hash, client_id, user_id, scope,
      access_expires_at, refresh_expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sha256(access),
    sha256(refresh),
    "ext_test_expired",
    "bibi",
    "extension:control",
    isoFromPast(1000), // expiré il y a 1s
    isoFromNow(60_000 * 60),
    new Date().toISOString(),
  );
  const r = verifyAccessToken(access);
  assert.equal(r.valid, false);
  assert.equal(r.reason, "expired");
  db.prepare(`DELETE FROM oauth_extension_tokens WHERE access_token_hash = ?`).run(sha256(access));
});

test("verifyAccessToken rejette un token révoqué", () => {
  const access = "boby_ext_" + randomTok();
  const refresh = "boby_ext_rt_" + randomTok();
  db.prepare(
    `INSERT INTO oauth_extension_tokens
     (access_token_hash, refresh_token_hash, client_id, user_id, scope,
      access_expires_at, refresh_expires_at, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sha256(access),
    sha256(refresh),
    "ext_test_revoked",
    "bibi",
    "extension:control",
    isoFromNow(60_000),
    isoFromNow(60_000 * 60),
    new Date().toISOString(),
    new Date().toISOString(),
  );
  const r = verifyAccessToken(access);
  assert.equal(r.valid, false);
  assert.equal(r.reason, "revoked");
  db.prepare(`DELETE FROM oauth_extension_tokens WHERE access_token_hash = ?`).run(sha256(access));
});

test("PKCE S256 : SHA256(verifier) base64url doit matcher challenge", () => {
  // Vérifie que notre fonction sha256 est compatible RFC 7636
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  // SHA256 puis base64url sans padding
  const expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
  assert.equal(sha256(verifier), expectedChallenge);
});
