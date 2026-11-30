// UI honnête ConnectorsAdmin : pas de stdio/localhost, pas de liste vide
// à la place d'une erreur HTTP, pas de READY sur une clé ou adapter_error.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { formatApiError } from "./api_error.ts";
import {
  isHonestlyReady,
  mcpEndpointRejectedReason,
  mcpTransportAllowed,
  readConnectorList,
  serviceReadyForDisplay,
} from "./mcp_admin_honesty.ts";
import { mcpStatusBadge } from "./mcp_status.ts";

const ADMIN = resolve(import.meta.dirname, "../components/ConnectorsAdmin.tsx");

test("stdio et localhost sont refusés, HTTP public accepté", () => {
  assert.equal(mcpTransportAllowed("stdio"), false);
  assert.equal(mcpTransportAllowed("http"), true);
  assert.match(mcpEndpointRejectedReason("http://localhost:3000/mcp") ?? "", /localhost|loopback/i);
  assert.match(mcpEndpointRejectedReason("http://127.0.0.1:8787/mcp") ?? "", /localhost|loopback/i);
  for (const endpoint of [
    "http://127.0.0.2/mcp",
    "http://2130706433/mcp",
    "http://0x7f000001/mcp",
    "http://10.0.0.1/mcp",
    "http://172.16.0.1/mcp",
    "http://192.168.1.1/mcp",
    "http://169.254.169.254/mcp",
    "http://[::ffff:127.0.0.1]/mcp",
    "http://[fc00::1]/mcp",
    "http://[fe80::1]/mcp",
  ]) {
    assert.match(mcpEndpointRejectedReason(endpoint) ?? "", /locale|privée|loopback/i, endpoint);
  }
  assert.equal(mcpEndpointRejectedReason("https://mcp.example.com/v1"), null);
  // Un endpoint vide (ou réduit à des espaces) est refusé avant toute analyse
  // d'URL : l'UI ne doit pas proposer d'ajouter un serveur sans adresse.
  assert.equal(mcpEndpointRejectedReason(""), "endpoint requis");
  assert.equal(mcpEndpointRejectedReason("   "), "endpoint requis");
});

test("une erreur HTTP n'est pas convertie en liste vide", () => {
  const failed = readConnectorList(
    { ok: false, error: "non authentifié", httpStatus: 401, servers: undefined },
    "servers",
    "Liste MCP",
  );
  assert.equal(failed.items, undefined);
  assert.match(failed.error ?? "", /401/);
  assert.doesNotMatch(failed.error ?? "", /aucun serveur/i);

  const ok = readConnectorList(
    { ok: true, httpStatus: 200, servers: [{ id: "a" }] },
    "servers",
    "Liste MCP",
  );
  assert.equal(ok.error, null);
  assert.equal(ok.items?.length, 1);
});

test("READY interdit si clé seule, adapter_error, non vérifié ou zéro outil", () => {
  assert.equal(isHonestlyReady({ status: "ready", credentialOnly: true, verified: true }), false);
  assert.equal(isHonestlyReady({ status: "ready", adapter_error: "connect failed", verified: true }), false);
  assert.equal(isHonestlyReady({ install_status: "ready" }), false);
  assert.equal(isHonestlyReady({ install_status: "ready", verified: true }), true);
  assert.equal(serviceReadyForDisplay([], { verified: true }), false);
  assert.equal(
    serviceReadyForDisplay([{ status: "ready", verified: true }], { credentialOnly: true }),
    false,
  );
  assert.equal(
    serviceReadyForDisplay([{ status: "ready", adapter_error: "boom", verified: true }]),
    false,
  );
  const badge = mcpStatusBadge({
    install_status: "ready",
    tools_count: 3,
    adapter_error: "adapter connect failed",
  });
  assert.notEqual(badge.label, "Prêt");
});

test("ConnectorsAdmin n'offre plus stdio ni un placeholder localhost", () => {
  const src = readFileSync(ADMIN, "utf8");
  assert.doesNotMatch(src, /<option value="stdio">/);
  assert.doesNotMatch(src, /localhost:3000/);
  assert.doesNotMatch(src, /npx @modelcontextprotocol/);
  assert.match(src, /readConnectorList/);
  assert.match(src, /mcpEndpointRejectedReason/);
  assert.match(src, /formatApiError/);
  // Les états sont dits en clair : zéro outil n'est jamais présenté comme un succès.
  assert.match(src, /Aucun outil trouvé : ce serveur n'est pas utilisable pour l'instant/);
  assert.match(src, /Pas encore vérifié : /);
  assert.doesNotMatch(src, /PENDING|NOT_SUPPORTED|refusés? en production/);
  assert.match(src, /legacyCredentialFields/);
  assert.match(src, /isLegacyFieldRequired/);
  assert.match(src, /const refreshed = await handleRefreshMcp/);
  assert.doesNotMatch(src, /setToolCredential\(serviceName, "api_key"/);
  for (const fn of ["handleAddMcp", "handleTestMcp", "handleRefreshMcp", "handleReconnectMcp", "handleDeleteMcp", "handleConfigLegacy"]) {
    const start = src.indexOf(`const ${fn}`);
    assert.ok(start >= 0, fn);
    const slice = src.slice(start, start + 2500);
    assert.match(slice, /catch/, `${fn} doit catcher`);
  }
  assert.equal(typeof formatApiError, "function");
});

test("un endpoint non parsable est refusé sans exception", () => {
  assert.equal(mcpEndpointRejectedReason("pas une url"), "endpoint HTTP invalide");
  assert.equal(mcpEndpointRejectedReason("   "), "endpoint requis");
});

test("READY exige install_status OU status ready, en plus de la vérification", () => {
  const base = { adapter_error: null, credentialOnly: false, verified: true };
  assert.equal(isHonestlyReady({ ...base, install_status: "ready", status: "pending" }), true);
  assert.equal(isHonestlyReady({ ...base, install_status: "pending", status: "ready" }), true);
  assert.equal(isHonestlyReady({ ...base, install_status: "pending", status: "pending" }), false);
});

test("un service n'est prêt que si TOUS ses tools le sont réellement", () => {
  const ready = { status: "ready", adapter_error: null, verified: true };
  assert.equal(serviceReadyForDisplay([ready, ready]), true);
  assert.equal(serviceReadyForDisplay([ready, { ...ready, adapter_error: "boom" }]), false);
  // La vérification globale du service comble un tool sans drapeau propre.
  assert.equal(serviceReadyForDisplay([{ status: "ready", adapter_error: null }], { verified: true }), true);
  assert.equal(serviceReadyForDisplay([{ status: "ready", adapter_error: null }]), false);
});
