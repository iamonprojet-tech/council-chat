import { existsSync, writeFileSync } from "node:fs";

import { acquireMissionLease, createMissionRun } from "../lease.ts";

interface Input {
  run_id: string;
  mission_id: string;
  provider_session_id: string;
  worker_instance_id: string;
  barrier_path: string;
  output_path: string;
  now_ms: number;
  started_at: string;
}

const encoded = process.argv[2];
if (!encoded) throw new Error("lease claim worker: input absent");
const input = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Input;
if (!input || typeof input.run_id !== "string" || typeof input.mission_id !== "string"
    || typeof input.provider_session_id !== "string" || typeof input.worker_instance_id !== "string"
    || typeof input.barrier_path !== "string" || typeof input.output_path !== "string"
    || !Number.isSafeInteger(input.now_ms) || typeof input.started_at !== "string") {
  throw new Error("lease claim worker: input invalide");
}

const deadline = Date.now() + 5_000;
while (!existsSync(input.barrier_path)) {
  if (Date.now() >= deadline) throw new Error("lease claim worker: barrier timeout");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}

let result: Record<string, unknown>;
try {
  createMissionRun({
    run_id: input.run_id,
    mission_id: input.mission_id,
    provider: "test-provider",
    cli: "test-cli",
    provider_session_id: input.provider_session_id,
    worker_instance_id: input.worker_instance_id,
    started_at: input.started_at,
  });
  const lease = acquireMissionLease({
    run_id: input.run_id,
    now_ms: input.now_ms,
    ttl_ms: 1_000,
    previous_writer_stopped: false,
  });
  result = { ok: true, run_id: input.run_id, fencing_token: lease.fencing_token };
} catch (error) {
  result = { ok: false, run_id: input.run_id, error: error instanceof Error ? error.message : String(error) };
}
writeFileSync(input.output_path, JSON.stringify(result), { encoding: "utf8", mode: 0o600 });
