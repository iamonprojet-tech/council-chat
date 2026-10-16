import assert from "node:assert/strict";
import { test } from "node:test";
import { modelsForSend } from "./modelStore.ts";
import type { ConnectorInfo } from "../lib/types.ts";

const c = (id: string, ids: string[]): ConnectorInfo => ({
  id, displayName: id, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false,
  supportsGroupDebate: true, supportsStreaming: false, enabled: true, health: null,
  models: { default: ids[0], recommended: ids[0], options: ids.map((x) => ({ id: x, label: x })) },
});

test("seuls les modèles encore proposés, des IA du tour, partent avec l'envoi", () => {
  const list = [c("claude", ["opus", "sonnet"]), c("codex", ["a", "b"])];
  assert.deepEqual(modelsForSend({ claude: "sonnet", codex: "disparu", kimi: "x" }, list, ["claude", "codex"]), { claude: "sonnet" });
  assert.equal(modelsForSend({ claude: "sonnet" }, list, ["codex"]), undefined);
});
