// Seul le binaire de la fixture privée peut être exécuté ; runuser est enregistré.
import assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import { appendFileSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { mock } from "node:test";

const root = dirname(process.env.BOBY_RESET_GATE_ROOT);
const binary = process.env.BOBY_RESET_SYSTEMCTL_BIN;
assert.ok(basename(root).startsWith("boby-reset-gate-"));
assert.equal(binary, join(root, "systemctl-fixture.mjs"));
assert.equal(realpathSync(binary), binary);
assert.equal(lstatSync(binary).uid, process.getuid());

mock.module("node:child_process", {
  namedExports: {
    ...childProcess,
    spawnSync(command, args, options) {
      if (command === "/usr/sbin/runuser") {
        assert.deepEqual(args.slice(0, 4), ["-u", "boby-docker", "--", "/usr/bin/env"]);
        const offset = args.indexOf(binary);
        assert.ok(offset > 4);
        const user = args[offset + 1] === "--user";
        appendFileSync(join(root, "user-manager-calls.jsonl"), `${JSON.stringify({ command, args, user })}\n`);
        if (!user) return { status: 4, signal: null, stdout: "", stderr: "user manager flag missing" };
        return childProcess.spawnSync(binary, args.slice(offset + 2), options);
      }
      assert.equal(command, binary, "aucun appel privilégié réel");
      return childProcess.spawnSync(command, args, options);
    },
  },
});
