import { existsSync, readFileSync, writeFileSync } from "node:fs";

import {
  completeSameCliRecovery,
  type RecoveryFailpoint,
} from "../recovery.ts";

interface WorkerBootstrap {
  input_path: string;
  failpoint: RecoveryFailpoint;
}

interface WorkerInput {
  recovery_id: string;
  raw_comprehension: unknown;
  now_ms: number;
  ttl_ms: number;
  decided_at: string;
}

function parseBootstrap(): WorkerBootstrap {
  const encoded = process.argv[2];
  if (!encoded) throw new Error("recovery fault worker: argument requis");
  const value = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<WorkerBootstrap>;
  if (typeof value.input_path !== "string"
      || (value.failpoint !== "after_comprehension_gate_before_write_lease"
        && value.failpoint !== "after_write_lease_before_first_modification")) {
    throw new Error("recovery fault worker: bootstrap invalide");
  }
  return value as WorkerBootstrap;
}

function parseInput(path: string): WorkerInput {
  const value = JSON.parse(readFileSync(path, "utf8")) as Partial<WorkerInput>;
  if (typeof value.recovery_id !== "string" || typeof value.now_ms !== "number"
      || !Number.isSafeInteger(value.now_ms) || typeof value.ttl_ms !== "number"
      || !Number.isSafeInteger(value.ttl_ms) || typeof value.decided_at !== "string") {
    throw new Error("recovery fault worker: entrée invalide");
  }
  return value as WorkerInput;
}

const bootstrap = parseBootstrap();
const deadline = Date.now() + 30_000;
while (!existsSync(bootstrap.input_path)) {
  if (Date.now() >= deadline) throw new Error("recovery fault worker: input timeout");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
const input = parseInput(bootstrap.input_path);
completeSameCliRecovery({
  ...input,
  lab_failpoint(stage) {
    if (stage !== bootstrap.failpoint) return;
    writeFileSync(1, `FAULT_READY:${stage}\n`);
    process.kill(process.pid, "SIGKILL");
  },
});
throw new Error("recovery fault worker: failpoint non atteint");
