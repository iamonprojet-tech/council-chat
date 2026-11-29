import assert from "node:assert/strict";
import test from "node:test";

import { cliBin, cliInstalled } from "./cli_bins.ts";

test("cliBin : surcharge, puis chemin du VPS s'il existe, sinon le PATH", () => {
  const nowhere = (): boolean => false;
  assert.equal(cliBin("codex", {}, nowhere), "codex");
  assert.equal(cliBin("claude", {}, nowhere), "claude");
  assert.equal(cliBin("codex", {}, (p) => p === "/usr/bin/codex"), "/usr/bin/codex");
  assert.equal(cliBin("kimi", { BOBY_KIMI_BIN: "/opt/kimi" }, () => true), "/opt/kimi");
});

test("cliInstalled : chemin absolu tel quel, nom nu cherché dans le PATH", () => {
  const disk = new Set(["/opt/bin/codex", "/abs/claude"]);
  const exists = (p: string): boolean => disk.has(p);
  assert.equal(cliInstalled("/abs/claude", exists, { PATH: "" }), true);
  assert.equal(cliInstalled("/abs/absent", exists, { PATH: "/opt/bin" }), false);
  assert.equal(cliInstalled("codex", exists, { PATH: "/usr/bin:/opt/bin" }), true);
  assert.equal(cliInstalled("codex", exists, { PATH: "/usr/bin" }), false);
  assert.equal(cliInstalled("codex", exists, {}), false);
});
