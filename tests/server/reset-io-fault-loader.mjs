// Pannes d'I/O dans les seules fixtures de reprise ; aucun chemin système remplacé.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { mock } from "node:test";
import { mockModuleOptions } from "../../src/server/test_helpers/mock_module_exports.ts";

const root = dirname(process.env.BOBY_RESET_GATE_ROOT);
const scenario = process.env.BOBY_RESET_IO_FAULT;
assert.equal(process.env.BOBY_RESET_GATE_TEST, "1");
assert.equal(process.env.BOBY_RESET_DOCKER_SCOPE, "system");
assert.ok(basename(root).startsWith("boby-reset-gate-"));
assert.equal(fs.realpathSync(root), root);
assert.equal(fs.lstatSync(root).uid, process.getuid());
assert.equal(process.env.BOBY_RESET_SYSTEMCTL_BIN, join(root, "systemctl-fixture.mjs"));
assert.ok(["claim-write", "claim-fsync", "claim-rename", "claim-contender", "claim-open", "authorization-rename", "authorization-changed",
  "receipt-write", "receipt-link", "receipt-cleanup", "receipt-open", "pending-race", "staging-race"].includes(scenario));
const handles = new Map();
function injected() {
  fs.appendFileSync(join(root, "io-fault.jsonl"), `${JSON.stringify({ scenario })}\n`);
  return Object.assign(new Error("fixture I/O failure"), { code: "EIO" });
}

mock.module("node:fs", mockModuleOptions({
    ...fs,
    readdirSync(path, options) {
      const names = fs.readdirSync(path, options);
      if (path === join(root, "receipts") && options === undefined) {
        if (scenario === "pending-race") { injected(); return [...names, ".pending-disappeared"]; }
        const staging = names.find((name) => name.startsWith(".staging-") && !name.endsWith("-unrelated"));
        if (scenario === "staging-race" && staging) { injected(); return [...names, staging + "-disappeared"]; }
      }
      return names;
    },
    openSync(path, flags, mode) {
      if (scenario === "claim-open" && typeof path === "string" && path.startsWith(root + "/") &&
          path.endsWith("/claim.json") && (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) === fs.constants.O_RDONLY) {
        throw injected();
      }
      if (scenario === "receipt-open" && typeof path === "string" && path.startsWith(root + "/") &&
          path.endsWith(".intent.json") && (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) === fs.constants.O_RDONLY) {
        throw injected();
      }
      const fd = fs.openSync(path, flags, mode);
      handles.set(fd, path);
      return fd;
    },
    closeSync(fd) { handles.delete(fd); return fs.closeSync(fd); },
    fsyncSync(fd) {
      const path = handles.get(fd);
      if (scenario === "claim-fsync" && typeof path === "string" && path.startsWith(root + "/") &&
          path.endsWith("/claim.json")) throw injected();
      return fs.fsyncSync(fd);
    },
    writeSync(fd, bytes, offset, length, position) {
      const path = handles.get(fd);
      if (typeof path === "string" && path.startsWith(root + "/") && (
        (scenario === "claim-write" && path.endsWith("/claim.json")) ||
        (scenario === "receipt-write" && basename(path).startsWith(".staging-")))) {
        injected();
        return fs.writeSync(fd, bytes, offset, length - 1, position);
      }
      return fs.writeSync(fd, bytes, offset, length, position);
    },
    renameSync(source, destination) {
      if (typeof source === "string" && source.startsWith(root + "/")) {
        if (scenario === "claim-rename" && basename(source).startsWith(".claim-")) throw injected();
        if (scenario === "claim-contender" && basename(source).startsWith(".claim-")) {
          injected();
          const winner = JSON.parse(fs.readFileSync(join(source, "claim.json"), "utf8"));
          winner.operation = "revoke";
          winner.reset_invocation_id = null;
          const raw = `${JSON.stringify(winner)}\n`;
          fs.mkdirSync(destination, { mode: 0o700 });
          fs.writeFileSync(join(destination, "claim.json"), raw, { mode: 0o600, flag: "wx" });
          fs.writeFileSync(join(root, "contender-claim.json"), raw, { mode: 0o600, flag: "wx" });
          // Le rename réel rencontre le répertoire déjà publié par le concurrent.
        }
        if (source === join(process.env.BOBY_RESET_GATE_ROOT, "authorized")) {
          if (scenario === "authorization-rename") throw injected();
          if (scenario === "authorization-changed") {
            injected();
            fs.renameSync(source, destination);
            const path = join(destination, "gate.json");
            const token = JSON.parse(fs.readFileSync(path, "utf8"));
            token.boby_result_snapshot = "changed-during-consume";
            fs.writeFileSync(path, `${JSON.stringify(token)}\n`);
            return;
          }
        }
      }
      return fs.renameSync(source, destination);
    },
    linkSync(source, destination) {
      if (scenario === "receipt-link" && typeof source === "string" && source.startsWith(root + "/") &&
          basename(source).startsWith(".staging-")) throw injected();
      return fs.linkSync(source, destination);
    },
    unlinkSync(path) {
      if (scenario === "receipt-cleanup" && typeof path === "string" && path.startsWith(root + "/") &&
          basename(path).startsWith(".pending-")) throw injected();
      return fs.unlinkSync(path);
    },
  }));
