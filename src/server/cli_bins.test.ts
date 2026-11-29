import assert from "node:assert/strict";
import test from "node:test";

import { cliBin } from "./cli_bins.ts";

test("cliBin : surcharge, puis chemin du VPS s'il existe, sinon le PATH", () => {
  const nowhere = (): boolean => false;
  assert.equal(cliBin("codex", {}, nowhere), "codex");
  assert.equal(cliBin("claude", {}, nowhere), "claude");
  assert.equal(cliBin("codex", {}, (p) => p === "/usr/bin/codex"), "/usr/bin/codex");
  assert.equal(cliBin("kimi", { BOBY_KIMI_BIN: "/opt/kimi" }, () => true), "/opt/kimi");
});
