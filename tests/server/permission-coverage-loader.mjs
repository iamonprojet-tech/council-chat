// Instrumentation préparée par le test parent, sous les mêmes permissions Node.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

const input = JSON.parse(readFileSync(process.env.BOBY_PERMISSION_COVERAGE_INPUT, "utf8"));
assert.equal(process.permission.has("fs.read", "/etc/hostname"), false);
assert.equal(process.permission.has("fs.write", "/etc/hostname"), false);
assert.equal(process.permission.has("child"), false);
assert.equal(process.permission.has("inspector"), false);
registerHooks({
  load(url, context, nextLoad) {
    if (url !== input.url) return nextLoad(url, context);
    return { format: "module", shortCircuit: true, source: input.source };
  },
});
process.on("exit", () => {
  writeFileSync(input.report, JSON.stringify(globalThis.__coverage__ ?? {}) + "\n", { mode: 0o600 });
});
