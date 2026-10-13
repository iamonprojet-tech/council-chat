import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  beginMcpPanelAction,
  beginMcpPanelRequest,
  isLiveMcpPanelAction,
  isLiveMcpPanelRequest,
} from "./mcp_panel_request.ts";

const PANEL = resolve(import.meta.dirname, "../components/McpPanel.tsx");

test("seq A ignorée après begin de B", () => {
  const clock = { seq: 0 };
  const a = beginMcpPanelRequest(clock);
  const b = beginMcpPanelRequest(clock);
  assert.equal(isLiveMcpPanelRequest(clock, a), false);
  assert.equal(isLiveMcpPanelRequest(clock, b), true);
});

test("action token : même seq+conv pour la chaîne ; switch conv ou seq rend A morte", () => {
  const clock = { seq: 0 };
  const a = beginMcpPanelAction(clock, "conv-a");
  assert.equal(isLiveMcpPanelAction(clock, a, "conv-a"), true);
  assert.equal(isLiveMcpPanelAction(clock, a, "conv-b"), false);
  const b = beginMcpPanelAction(clock, "conv-b");
  assert.equal(isLiveMcpPanelAction(clock, a, "conv-a"), false);
  assert.equal(isLiveMcpPanelAction(clock, b, "conv-b"), true);
  assert.equal(isLiveMcpPanelAction(clock, b, "conv-a"), false);
});

test("McpPanel abort + seq : pas de status/retry A dans B", () => {
  const src = readFileSync(PANEL, "utf8");
  assert.match(src, /AbortController/);
  assert.match(src, /beginMcpPanelAction/);
  assert.match(src, /isLiveMcpPanelAction/);
  assert.match(src, /data-conversation-id/);
  assert.match(src, /signal:\s*ac\.signal/);
  assert.match(src, /action\.conversationId/);
  assert.match(src, /if \(isActionLive\(action\)\) setMutating\(false\)/);
  assert.doesNotMatch(src, /isLiveMcpPanelRequest\(\s*clockRef\.current\s*,\s*clockRef\.current\.seq/);
});
