import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-health-monitor-contract-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const registry = await import("../connectors/registry.ts");
const { checkConnectorForMonitor, healthCheckTimeoutMsFor } = await import("./monitor.ts");
type Connector = import("../connectors/types.ts").Connector;

const connector: Connector = {
  id: "monitor-contract",
  displayName: "Monitor contract",
  tier: 1,
  kind: "test",
  requiresManualLogin: () => false,
  supportsGroupDebate: () => true,
  supportsStreaming: () => false,
  healthCheck: async () => ({ ok: true, detail: "préflight prêt" }),
  sendMessage: async (request) => ({ connectorId: "monitor-contract", internal: request.signal }),
  async *fetchReply() {
    yield { delta: "BOBY_HEALTH_OK" };
  },
};

test.beforeEach(() => registry._resetInferenceHealthForTest());

test("le monitor accorde le délai proxy seulement à Gemini", () => {
  assert.equal(healthCheckTimeoutMsFor({ id: "gemini" }), 25_000);
  assert.equal(healthCheckTimeoutMsFor({ id: "claude" }), 10_000);
});

test("le monitor projette préflight, succès d'inférence puis échec sans nouvelle inférence", async () => {
  const preflight = await checkConnectorForMonitor(connector);
  assert.equal(preflight.status, "degraded");

  await registry.probeConnectorInference(connector, { timeoutMs: 100 });
  const success = await checkConnectorForMonitor(connector);
  assert.equal(success.status, "ok");

  registry.markConnectorInferenceFailure(connector, new Error("provider failure"));
  const failure = await checkConnectorForMonitor(connector);
  assert.equal(failure.status, "down");
});

test("le monitor garde un diagnostic explicite quand le connecteur tombe sans détail", async () => {
  const silentFailure: Connector = {
    ...connector,
    id: "monitor-silent-failure",
    healthCheck: async () => ({ ok: false, detail: undefined as unknown as string }),
  };

  const result = await checkConnectorForMonitor(silentFailure);
  assert.equal(result.status, "down");
  assert.equal(result.error, "down");
});
