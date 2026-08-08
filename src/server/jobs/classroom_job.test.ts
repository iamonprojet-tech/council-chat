// Test e2e miniature de la salle de classe.
//
// L'extraction reste un script Python local isolé. Les professeurs et juges
// sont des connecteurs CLI factices injectés dans le même pipeline TypeScript
// que la production : aucun réseau, aucune clé, aucun GPU.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "../connectors/types.ts";
import type { ConnectorResolver } from "../classroom/subscription_pipeline.ts";

const TMP = mkdtempSync(join(tmpdir(), "boby-classroom-job-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const FAKE_EXTRACT_OK = `#!/usr/bin/env python3
import argparse, json
p = argparse.ArgumentParser()
p.add_argument("--repo")
p.add_argument("--out")
p.add_argument("--holdout-out")
p.add_argument("--max", type=int, default=3)
p.add_argument("--holdout", type=int, default=1)
a = p.parse_args()
n_train = max(1, a.max - a.holdout)
n_hold = a.holdout
with open(a.out, "w") as f:
  for i in range(n_train):
    f.write(json.dumps({"id": f"p-train-{i}", "messages": [{"role":"user","content":f"q{i}"}], "meta": {"source":"git"}}) + "\\n")
with open(a.holdout_out, "w") as f:
  for i in range(n_hold):
    f.write(json.dumps({"id": f"p-hold-{i}", "messages": [{"role":"user","content":f"h{i}"}], "meta": {"source":"task"}}) + "\\n")
print(f"extracted: {n_train} train + {n_hold} holdout")
`;

const FAKE_EXTRACT_SLOW = `#!/usr/bin/env python3
import time, sys
time.sleep(5)
sys.exit(0)
`;

class FakeConnector implements Connector {
  readonly tier = 1 as const;
  readonly kind = "cli";
  readonly hideFromCouncil = false;

  constructor(
    readonly id: string,
    readonly displayName: string,
    private readonly reply: (request: AskRequest) => string,
  ) {}

  requiresManualLogin(): boolean { return false; }
  supportsGroupDebate(): boolean { return true; }
  supportsStreaming(): boolean { return true; }
  async healthCheck(): Promise<HealthStatus> { return { ok: true, detail: "fake" }; }

  async sendMessage(request: AskRequest): Promise<ReplyHandle> {
    return { connectorId: this.id, internal: request };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    yield { delta: this.reply(handle.internal as AskRequest) };
  }
}

function judgeReply(request: AskRequest): string {
  const ids = [...request.prompt.matchAll(/"response_id"\s*:\s*"(resp_[^"]+)"/g)]
    .map((match) => match[1]!);
  return JSON.stringify({
    ranking: ids.map((responseId) => ({
      response_id: responseId,
      score: 9,
      reason: "réponse correcte dans le test",
    })),
  });
}

function testResolver(): ConnectorResolver {
  const teacher = new FakeConnector(
    "fake-teacher",
    "Fake Teacher",
    (request) => `Réponse vérifiée à ${request.prompt}`,
  );
  const judgeA = new FakeConnector("fake-judge-a", "Fake Judge A", judgeReply);
  const judgeB = new FakeConnector("fake-judge-b", "Fake Judge B", judgeReply);
  const byId = new Map<string, Connector>([
    [teacher.id, teacher],
    [judgeA.id, judgeA],
    [judgeB.id, judgeB],
  ]);
  return {
    get: (id) => byId.get(id),
    enabled: () => true,
  };
}

function buildFakeRepo(name: string, extractScript: string): string {
  const root = join(TMP, name);
  mkdirSync(join(root, "classroom", "scripts"), { recursive: true });
  mkdirSync(join(root, "classroom", "datasets", "raw"), { recursive: true });
  mkdirSync(join(root, "classroom", "datasets", "filtered"), { recursive: true });
  writeFileSync(join(root, "classroom", "scripts", "extract_dataset.py"), extractScript);
  return root;
}

const { db } = await import("../db.ts");
const { startClassroomRun, cancel } = await import("./classroom_job.ts");
const { getRun, runSummary, listProblems, listResponses } = await import("../classroom/store.ts");

after(() => {
  try { db.close(); } catch { /* déjà fermé */ }
  rmSync(TMP, { recursive: true, force: true });
});

function waitForStatus(
  runId: string,
  allowed: Array<"completed" | "failed" | "cancelled">,
  timeoutMs = 15_000,
): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      const run = getRun(runId);
      if (run && allowed.includes(run.status as "completed" | "failed" | "cancelled")) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`timeout, status=${run?.status} err=${run?.error}`));
        return;
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}

describe("classroom_job subscription-only", () => {
  it("termine avec réponses CLI et validation par deux juges", async () => {
    const repoRoot = buildFakeRepo("ok-repo", FAKE_EXTRACT_OK);
    const run = startClassroomRun({
      name: "e2e abonnement",
      config: {
        teachers: ["fake-teacher"],
        judges: ["fake-judge-a", "fake-judge-b"],
        maxCalls: 9,
        nProblems: 3,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
      resolver: testResolver(),
    });

    await waitForStatus(run.id, ["completed"], 20_000);
    const summary = runSummary(run.id)!;
    assert.ok(summary.counts.problems >= 1, `problems=${summary.counts.problems}`);
    assert.ok(summary.counts.responses >= 1, `responses=${summary.counts.responses}`);
    assert.ok(summary.counts.judgments >= 2, `judgments=${summary.counts.judgments}`);
    assert.ok(summary.counts.datasets >= 1, `datasets=${summary.counts.datasets}`);
    assert.equal(summary.run.phase, "done");
    assert.equal(summary.run.status, "completed");
    assert.equal(summary.run.costUsd, 0);
    assert.ok(listProblems(run.id, "train").length >= 1);
    assert.ok(listProblems(run.id, "holdout").length >= 1);
    assert.ok(listResponses(run.id).length >= 1);
  });

  it("cancel() coupe un run pendant l'extraction locale", async () => {
    const repoRoot = buildFakeRepo("slow-repo", FAKE_EXTRACT_SLOW);
    const run = startClassroomRun({
      name: "cancel test",
      config: {
        teachers: ["fake-teacher"],
        judges: ["fake-judge-a", "fake-judge-b"],
        maxCalls: 9,
        nProblems: 3,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
      resolver: testResolver(),
    });
    setTimeout(() => cancel(run.id), 200);
    await waitForStatus(run.id, ["cancelled", "failed"], 15_000);
    const stored = getRun(run.id)!;
    assert.ok(stored.status === "cancelled" || stored.status === "failed", `status=${stored.status}`);
  });
});
