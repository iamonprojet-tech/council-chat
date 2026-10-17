// Spec 008 — `--settings` par run : 11 hooks `command` + statusLine, rien d'autre.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  HOOK_EVENTS,
  buildClaudeHookSettings,
  shellQuote,
} from "./settings.ts";

const NODE = "/usr/local/bin/node";
const SHIM = "/srv/boby/data/cli-hooks/runs/4f1c2d3e-aaaa-bbbb-cccc-0123456789ab/shim.cjs";

test("settings : exactement 11 hooks `command` (timeout 10 s) et une statusLine", () => {
  const s = buildClaudeHookSettings({ nodePath: NODE, shimPath: SHIM, enforce: false });
  const hooks = s.hooks as Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>;
  assert.deepEqual(Object.keys(hooks).sort(), [...HOOK_EVENTS].sort());
  assert.equal(HOOK_EVENTS.length, 11);
  for (const event of HOOK_EVENTS) {
    const entries = hooks[event];
    assert.equal(entries.length, 1, event);
    assert.equal(entries[0].hooks.length, 1, event);
    const h = entries[0].hooks[0];
    assert.equal(h.type, "command");
    assert.equal(h.timeout, 10);
    assert.equal(h.command, `${NODE} ${SHIM}`);
    if (event === "PreToolUse" || event === "PostToolUse" || event === "PostToolUseFailure") assert.equal(entries[0].matcher, "*");
    else assert.equal(entries[0].matcher, undefined);
  }
  const status = s.statusLine as Record<string, unknown>;
  assert.deepEqual(status, { type: "command", command: `${NODE} ${SHIM} --status`, padding: 0 });
});

test("settings : aucune clé qui élargirait un droit, et un fichier court (< 4 Kio)", () => {
  const s = buildClaudeHookSettings({ nodePath: NODE, shimPath: SHIM, enforce: true });
  assert.deepEqual(Object.keys(s).sort(), ["hooks", "statusLine"]);
  for (const forbidden of ["permissions", "mcpServers", "env", "disableAllHooks", "apiKeyHelper"]) {
    assert.equal(forbidden in s, false, forbidden);
  }
  const json = JSON.stringify(s, null, 2);
  assert.ok(Buffer.byteLength(json, "utf8") < 4096, `taille ${Buffer.byteLength(json, "utf8")}`);
  assert.doesNotMatch(json, /token|BOBY_HOOK/i, "rien de volatil ni de secret dans le fichier");
});

test("settings : `enforce` ajoute le drapeau --enforce aux hooks mais jamais à la statusLine", () => {
  const s = buildClaudeHookSettings({ nodePath: NODE, shimPath: SHIM, enforce: true });
  const hooks = s.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>;
  assert.equal(hooks.PreToolUse[0].hooks[0].command, `${NODE} ${SHIM} --enforce`);
  assert.equal((s.statusLine as { command: string }).command, `${NODE} ${SHIM} --status`);
});

test("settings : snapshot stable (clés ordonnées, forme figée)", () => {
  const s = buildClaudeHookSettings({ nodePath: "node", shimPath: "/run/boby/shim/shim.cjs", enforce: false });
  const cmd = "node /run/boby/shim/shim.cjs";
  const plain = (name: string) => ({ hooks: [{ type: "command", command: cmd, timeout: 10 }] });
  assert.deepEqual(s, {
    hooks: {
      SessionStart: [plain("SessionStart")],
      UserPromptSubmit: [plain("UserPromptSubmit")],
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: cmd, timeout: 10 }] }],
      PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: cmd, timeout: 10 }] }],
      PostToolUseFailure: [{ matcher: "*", hooks: [{ type: "command", command: cmd, timeout: 10 }] }],
      Notification: [plain("Notification")],
      Stop: [plain("Stop")],
      SubagentStop: [plain("SubagentStop")],
      PreCompact: [plain("PreCompact")],
      PostCompact: [plain("PostCompact")],
      SessionEnd: [plain("SessionEnd")],
    },
    statusLine: { type: "command", command: `${cmd} --status`, padding: 0 },
  });
});

test("shellQuote : chemin simple inchangé, espace ou caractère spécial → simple-quoté, apostrophe/contrôle refusés", () => {
  assert.equal(shellQuote("/usr/bin/node"), "/usr/bin/node");
  assert.equal(shellQuote("/Users/Bibi Mac/node"), "'/Users/Bibi Mac/node'");
  assert.equal(shellQuote("/tmp/a$b"), "'/tmp/a$b'");
  assert.throws(() => shellQuote("/tmp/it's"), /apostrophe/);
  assert.throws(() => shellQuote("/tmp/a\nb"), /contrôle/);
  assert.throws(() => shellQuote(""), /vide/);
});
