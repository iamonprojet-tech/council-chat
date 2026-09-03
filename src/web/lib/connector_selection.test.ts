import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConnectorInfo } from "./types.ts";
import {
  isConnectorSelectable,
  keepSelectableSelection,
  selectableConnectorIds,
} from "./connector_selection.ts";

function connector(
  id: string,
  enabled: boolean,
  health: ConnectorInfo["health"],
): ConnectorInfo {
  return {
    id,
    displayName: id,
    tier: 1,
    kind: "test",
    experimental: false,
    requiresManualLogin: false,
    supportsGroupDebate: true,
    supportsStreaming: true,
    enabled,
    health,
  };
}

const healthy = {
  ok: true,
  available: true,
  authenticated: true,
  inference_tested: true,
  failed: false,
  detail: "live",
} as const;

test("seuls les connecteurs activés, sains et hors cooldown sont sélectionnables", () => {
  const now = 1_000;
  const all = [
    connector("ok", true, healthy),
    connector("unknown", true, null),
    connector("disabled", false, healthy),
    connector("failed", true, { ...healthy, ok: false, failed: true, detail: "down" }),
    connector("cooldown", true, { ...healthy, detail: "pause", cooldownUntil: 2_000 }),
    connector("legacy-liar", true, { ...healthy, inference_tested: false }),
  ];
  assert.deepEqual(selectableConnectorIds(all, now), ["ok"]);
  assert.equal(isConnectorSelectable(all[2], now), false);
  assert.deepEqual(keepSelectableSelection(all.map((c) => c.id), all, now), ["ok"]);
});
