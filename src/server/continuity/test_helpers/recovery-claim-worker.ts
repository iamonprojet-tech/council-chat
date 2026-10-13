import { existsSync, writeFileSync } from "node:fs";

import { type MissionCapsule } from "../capsule.ts";
import { captureWorkerProcessIdentity } from "../lease.ts";
import { beginSameCliRecovery, type RecoveryFailpoint } from "../recovery.ts";
import { type StopProof } from "../stop-proof.ts";

interface Input {
  mission_id: string;
  previous_run_id: string;
  recovery_run_id: string;
  provider_session_id: string;
  worker_instance_id: string;
  previous_stop_proof: StopProof;
  workspace_root: string;
  continuity_root: string;
  barrier_path: string;
  output_path: string;
  now_ms: number;
  created_at: string;
  crash_session_cleanup?: boolean;
}

const encoded = process.argv[2];
if (!encoded) throw new Error("recovery claim worker: input absent");
const input = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Input;
if (!input || typeof input.mission_id !== "string" || typeof input.previous_run_id !== "string"
    || typeof input.recovery_run_id !== "string" || typeof input.provider_session_id !== "string"
    || typeof input.worker_instance_id !== "string" || typeof input.workspace_root !== "string"
    || typeof input.continuity_root !== "string" || typeof input.barrier_path !== "string"
    || typeof input.output_path !== "string" || !Number.isSafeInteger(input.now_ms)
    || typeof input.created_at !== "string" || !input.previous_stop_proof
    || (input.crash_session_cleanup !== undefined
      && typeof input.crash_session_cleanup !== "boolean")) {
  throw new Error("recovery claim worker: input invalide");
}

const deadline = Date.now() + 5_000;
while (!existsSync(input.barrier_path)) {
  if (Date.now() >= deadline) throw new Error("recovery claim worker: barrier timeout");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}

let result: Record<string, unknown>;
try {
  const recovery = beginSameCliRecovery({
    mission_id: input.mission_id,
    previous_run_id: input.previous_run_id,
    recovery_run_id: input.recovery_run_id,
    provider: "test-provider",
    cli: "test-cli",
    worker_instance_id: input.worker_instance_id,
    worker_process: captureWorkerProcessIdentity(process.pid),
    now_ms: input.now_ms,
    created_at: input.created_at,
    previous_stop_proof: input.previous_stop_proof,
    workspace_root: input.workspace_root,
    continuity_root: input.continuity_root,
    ...(input.crash_session_cleanup ? {
      lab_failpoint(stage: RecoveryFailpoint) {
        if (stage !== "after_failed_run_before_recovery_abandoned") return;
        writeFileSync(1, `FAULT_READY:${stage}\n`);
        process.kill(process.pid, "SIGKILL");
      },
    } : {}),
    open_fresh_session(request) {
      if (input.crash_session_cleanup) throw new Error("expected fresh session failure");
      const capsule = JSON.parse(request.capsule_bytes) as MissionCapsule;
      return {
        provider_session_id: input.provider_session_id,
        raw_comprehension: {
          mission_id: capsule.mission_id,
          contract_sha256: capsule.contract_sha256,
          understood_goal: capsule.mission_contract.objective,
          constraints_understood: [...capsule.mission_contract.immutable_constraints],
          forbidden_actions_understood: [...capsule.mission_contract.forbidden_actions],
          definition_of_done_understood: capsule.mission_contract.definition_of_done
            .filter((criterion) => criterion.required)
            .map((criterion) => criterion.criterion_id),
          verified_current_state: capsule.verified_state.map((record) => record.id),
          expected_files: capsule.required_files.map((record) => record.id),
          required_tests: capsule.mission_contract.acceptance_tests
            .filter((acceptanceTest) => acceptanceTest.required)
            .map((acceptanceTest) => acceptanceTest.test_id),
          next_safe_action: capsule.next_safe_action.id,
        },
      };
    },
  });
  result = {
    ok: true,
    run_id: recovery.run.run_id,
    recovery_id: recovery.recovery.recovery_id,
  };
} catch (error) {
  result = {
    ok: false,
    run_id: input.recovery_run_id,
    error: error instanceof Error ? error.message : String(error),
  };
}
writeFileSync(input.output_path, JSON.stringify(result), { encoding: "utf8", mode: 0o600 });
