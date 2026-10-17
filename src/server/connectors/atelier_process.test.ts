import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runCli, runCliStream } from "./process.ts";

for (const detached of [false, true]) for (const stream of [false, true]) test(`atelier : aucun enfant après la fin du CLI (flux ${stream}, détaché ${detached})`, async () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "boby-children-"));
  try {
    for (const killDescendantsOnExit of [false, true]) {
      const file = join(root, `${killDescendantsOnExit}.txt`);
      const program = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(`setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(file)}, 'tardif'), 100)`)}], {stdio:'ignore', detached:${detached}}).unref()`;
      const options = { killDescendantsOnExit, timeoutMs: 3000 };
      if (stream) { for await (const _chunk of runCliStream(process.execPath, ["-e", program], options)) { /* flux drainé */ } }
      else await runCli(process.execPath, ["-e", program], options);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(existsSync(file), !killDescendantsOnExit);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
