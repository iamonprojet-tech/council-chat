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

test("seuls les connecteurs activés, sains et hors cooldown sont sélectionnables", () => {
  const now = 1_000;
  const all = [
    connector("ok", true, { ok: true, detail: "live" }),
    connector("unknown", true, null),
    connector("disabled", false, { ok: true, detail: "live" }),
    connector("failed", true, { ok: false, detail: "down" }),
    connector("cooldown", true, { ok: true, detail: "pause", cooldownUntil: 2_000 }),
  ];
  assert.deepEqual(selectableConnectorIds(all, now), ["ok"]);
  assert.equal(isConnectorSelectable(all[2], now), false);
  assert.deepEqual(keepSelectableSelection(all.map((c) => c.id), all, now), ["ok"]);
});
