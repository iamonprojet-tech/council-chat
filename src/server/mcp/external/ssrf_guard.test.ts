// Garde SSRF MCP externe : bloque IP/hostnames internes, autorise le public.

import { test } from "node:test";
import assert from "node:assert/strict";
import { isBlockedIp, assertPublicHttpUrl } from "./ssrf_guard.ts";

test("isBlockedIp : plages internes v4", () => {
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.3.4", "172.31.255.1", "192.168.1.1", "169.254.169.254", "100.99.195.63", "0.0.0.0"]) {
    assert.equal(isBlockedIp(ip), true, `${ip} doit être bloqué`);
  }
});

test("isBlockedIp : public v4 autorisé", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "192.169.0.1", "100.63.0.1", "100.128.0.1"]) {
    assert.equal(isBlockedIp(ip), false, `${ip} doit être autorisé`);
  }
});

test("isBlockedIp : v6 interne", () => {
  for (const ip of ["::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1"]) {
    assert.equal(isBlockedIp(ip), true, `${ip} doit être bloqué`);
  }
  assert.equal(isBlockedIp("2001:4860:4860::8888"), false, "DNS Google v6 autorisé");
});

test("isBlockedIp : IPv4-mapped/NAT64 — toutes notations bloquées (régression F1)", () => {
  // Bypass prouvés par l'audit 2026-06-15 (= 169.254.169.254 / 127.0.0.1) :
  for (const ip of [
    "::ffff:169.254.169.254",       // dotted (déjà couvert avant le fix)
    "::ffff:a9fe:a9fe",             // hex compressé — forme normalisée par Node
    "0:0:0:0:0:ffff:a9fe:a9fe",     // hex forme longue
    "64:ff9b::a9fe:a9fe",           // NAT64 → 169.254.169.254
    "::ffff:7f00:1",                // = 127.0.0.1 (loopback)
    "::ffff:6440:1",                // = 100.64.0.1 (CGNAT Tailscale)
    "::ffff:0.0.0.0",               // = 0.0.0.0
  ]) {
    assert.equal(isBlockedIp(ip), true, `${ip} doit être bloqué (IPv4 embarquée interne)`);
  }
  // Une IPv4 PUBLIQUE embarquée reste autorisée (pas de faux positif) :
  assert.equal(isBlockedIp("::ffff:8.8.8.8"), false, "::ffff:8.8.8.8 (8.8.8.8 public) autorisé");
  assert.equal(isBlockedIp("::ffff:808:808"), false, "::ffff:808:808 (8.8.8.8 hex) autorisé");
});

test("assertPublicHttpUrl : IPv6-mapped en URL ne bypasse plus (régression F1)", async () => {
  // Node normalise [::ffff:169.254.169.254] en [::ffff:a9fe:a9fe] : le guard
  // doit quand même le rejeter.
  await assert.rejects(() => assertPublicHttpUrl("http://[::ffff:169.254.169.254]/"), /IP interne/);
  await assert.rejects(() => assertPublicHttpUrl("http://[::ffff:a9fe:a9fe]/"), /IP interne/);
  await assert.rejects(() => assertPublicHttpUrl("http://[::ffff:7f00:1]:8787/api"), /IP interne/);
  await assert.rejects(() => assertPublicHttpUrl("http://[64:ff9b::a9fe:a9fe]/"), /IP interne/);
});

test("assertPublicHttpUrl : rejette protocole, localhost, IP interne, IMDS", async () => {
  await assert.rejects(() => assertPublicHttpUrl("ftp://example.com"), /protocole/);
  await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"), /protocole/);
  await assert.rejects(() => assertPublicHttpUrl("http://localhost:8787/x"), /interne/);
  await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1:8787/api"), /IP interne/);
  await assert.rejects(() => assertPublicHttpUrl("http://169.254.169.254/latest/meta-data/"), /IP interne/);
  await assert.rejects(() => assertPublicHttpUrl("http://[::1]:9000/"), /IP interne/);
  await assert.rejects(() => assertPublicHttpUrl("http://100.99.195.63:443/"), /IP interne/);
  await assert.rejects(() => assertPublicHttpUrl("pas-une-url"), /invalide/);
});

test("assertPublicHttpUrl : autorise une IP publique littérale", async () => {
  await assert.doesNotReject(() => assertPublicHttpUrl("https://8.8.8.8/mcp"));
});
