// PR-OMEGA PR-1 — credentials AES-256-GCM tests.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// On force une BOBY_DB_PATH spécifique aux tests pour isolation.
process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-gateway-test.sqlite";
process.env.BOBY_GATEWAY_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const cred = await import("./credentials.ts");
const { db } = await import("../../db.ts");

beforeEach(() => {
  db.exec("DELETE FROM tools_credentials");
  cred._resetKeyCacheForTest();
});

test("encrypt/decrypt roundtrip", () => {
  const enc = cred.encryptValue("sk-shopify-mock-1234");
  assert.ok(enc.ciphertext_b64.length > 0);
  assert.ok(enc.iv_b64.length > 0);
  assert.ok(enc.auth_tag_b64.length > 0);
  const decoded = cred.decryptValue(enc);
  assert.equal(decoded, "sk-shopify-mock-1234");
});

test("storeCredential + getCredentialValue", () => {
  const stored = cred.storeCredential({
    user_id: "bibi",
    service_name: "shopify",
    field_name: "api_key",
    value: "shpat_test_token_99",
    scopes: ["read_products", "write_products"],
  });
  assert.ok(stored.id);
  assert.equal(stored.user_id, "bibi");
  assert.equal(stored.service_name, "shopify");
  assert.deepEqual(stored.scopes, ["read_products", "write_products"]);

  const v = cred.getCredentialValue("bibi", "shopify", "api_key");
  assert.equal(v, "shpat_test_token_99");
});

test("storeCredential update existing row in place", () => {
  const a = cred.storeCredential({
    user_id: "bibi",
    service_name: "stripe",
    field_name: "key",
    value: "sk_live_v1",
  });
  const b = cred.storeCredential({
    user_id: "bibi",
    service_name: "stripe",
    field_name: "key",
    value: "sk_live_v2",
  });
  assert.equal(a.id, b.id);
  assert.equal(cred.getCredentialValue("bibi", "stripe", "key"), "sk_live_v2");
});

test("getCredentialValue returns null when row absent", () => {
  assert.equal(cred.getCredentialValue("bibi", "nope", "no_field"), null);
});

test("tampered ciphertext returns null instead of throwing", () => {
  cred.storeCredential({
    user_id: "bibi",
    service_name: "tampertest",
    field_name: "tok",
    value: "secret-A",
  });
  // Corrupt the row
  db.prepare(
    "UPDATE tools_credentials SET ciphertext_b64='AAAA' WHERE service_name=?",
  ).run("tampertest");
  const v = cred.getCredentialValue("bibi", "tampertest", "tok");
  assert.equal(v, null);
});

test("listCredentialsForUser returns only that user's rows", () => {
  cred.storeCredential({
    user_id: "bibi",
    service_name: "a",
    field_name: "k",
    value: "x",
  });
  cred.storeCredential({
    user_id: "guest",
    service_name: "a",
    field_name: "k",
    value: "y",
  });
  const rows = cred.listCredentialsForUser("bibi");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].service_name, "a");
});

test("deleteCredential removes the row", () => {
  cred.storeCredential({
    user_id: "bibi",
    service_name: "todelete",
    field_name: "k",
    value: "z",
  });
  assert.equal(cred.deleteCredential("bibi", "todelete", "k"), true);
  assert.equal(cred.getCredentialValue("bibi", "todelete", "k"), null);
});
