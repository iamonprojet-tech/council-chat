// Erreurs d'observation simulées dans la seule fixture privée de readiness.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { basename, join } from "node:path";
import { mock } from "node:test";
import { mockModuleOptions } from "../../src/server/test_helpers/mock_module_exports.ts";

const root = process.env.BOBY_DOCKER_READY_ROOT;
const scenario = process.env.BOBY_READY_OBSERVATION_FAULT;
assert.equal(process.env.BOBY_DOCKER_READY_TEST, "1");
assert.ok(basename(root).startsWith("boby-docker-ready-"));
assert.equal(fs.realpathSync(root), root);
assert.equal(fs.lstatSync(root).uid, process.getuid());
assert.equal(process.env.BOBY_DOCKER_READY_SYSTEMCTL_BIN, join(root, "systemctl.mjs"));
assert.ok(["fragment-open", "proc-read", "fd-read", "fd-link", "listener-drift",
  "status-vanished", "task-vanished", "fd-vanished", "link-vanished"].includes(scenario));
const ghost = join(root, "proc", "5555");
let socketReads = 0;
function observed() {
  fs.appendFileSync(join(root, "observation-faults.jsonl"), `${JSON.stringify({ scenario })}\n`);
}
function failure(code) {
  observed();
  return Object.assign(new Error("fixture observation failure"), { code });
}
mock.module("node:fs", mockModuleOptions({
  ...fs,
  openSync(path, ...rest) {
    if (scenario === "fragment-open" && path === join(root, "fixture-docker.service")) throw failure("ENOENT");
    return fs.openSync(path, ...rest);
  },
  readFileSync(path, ...rest) {
    if (scenario === "status-vanished" && path === join(ghost, "status")) throw failure("ESRCH");
    return fs.readFileSync(path, ...rest);
  },
  readdirSync(path, ...rest) {
    if (scenario === "proc-read" && path === join(root, "proc")) throw failure("EACCES");
    if (scenario === "fd-read" && path === join(root, "proc", "4242", "task", "4242", "fd")) throw failure("EACCES");
    if (scenario === "task-vanished" && path === join(ghost, "task")) throw failure("ESRCH");
    if (scenario === "fd-vanished" && path === join(ghost, "task", "5555", "fd")) throw failure("ESRCH");
    return fs.readdirSync(path, ...rest);
  },
  readlinkSync(path, ...rest) {
    if (scenario === "fd-link" && path === join(root, "proc", "4242", "task", "4242", "fd", "7")) throw failure("EACCES");
    if (scenario === "link-vanished" && path === join(ghost, "task", "5555", "fd", "9")) throw failure("ESRCH");
    return fs.readlinkSync(path, ...rest);
  },
  lstatSync(path, ...rest) {
    const stat = fs.lstatSync(path, ...rest);
    if (scenario === "listener-drift" && path === join(root, "docker.sock") && ++socketReads === 2) {
      observed();
      return Object.assign(Object.create(stat), { ino: stat.ino + 1 });
    }
    return stat;
  },
}));
