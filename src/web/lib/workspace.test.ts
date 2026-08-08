import assert from "node:assert/strict";
import { test } from "node:test";

import type { ConnectorInfo } from "./types.ts";
import {
  availableWorkspaceConnectors,
  visibleWorkspaceConnectors,
  workspaceHealth,
} from "./workspace.ts";

function connector(
  id: string,
  options: Partial<ConnectorInfo> = {},
): ConnectorInfo {
  return {
    id,
    displayName: id,
    tier: 1,
    kind: "cli",
    experimental: false,
    requiresManualLogin: false,
    supportsGroupDebate: true,
    supportsStreaming: true,
    enabled: true,
    hideFromCouncil: false,
    health: null,
    ...options,
  };
}

test("visibleWorkspaceConnectors retire mock, internes et désactivés", () => {
  const visible = visibleWorkspaceConnectors([
    connector("claude", { health: { ok: true, detail: "prêt" } }),
    connector("mock"),
    connector("grader", { hideFromCouncil: true }),
    connector("codex", { enabled: false }),
    connector("kimi"),
  ]);

  assert.deepEqual(visible.map((item) => item.id), ["claude", "kimi"]);
});

test("availableWorkspaceConnectors garde les non sondés mais retire les pannes connues", () => {
  const available = availableWorkspaceConnectors([
    connector("claude", { health: { ok: true, detail: "prêt" } }),
    connector("codex"),
    connector("kimi", { health: { ok: false, detail: "login requis" } }),
    connector("mock"),
  ]);

  assert.deepEqual(available.map((item) => item.id), ["claude", "codex"]);
});

test("workspaceHealth ne traite pas un connecteur non sondé comme une panne", () => {
  const health = workspaceHealth([
    connector("claude", { health: { ok: true, detail: "prêt" } }),
    connector("codex"),
    connector("kimi", { health: { ok: false, detail: "login requis" } }),
    connector("mock"),
  ]);

  assert.deepEqual(health, {
    visible: 3,
    checked: 2,
    healthy: 1,
    unavailable: 1,
    pending: 1,
    ratio: 0.5,
  });
});
