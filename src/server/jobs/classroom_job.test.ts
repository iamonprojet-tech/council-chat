// Test e2e mini pour classroom_job — utilise des scripts Python fake (échangés
// via un repo temporaire isolé par test) et un PodRunner mocké pour valider
// que le pipeline passe par extract→teachers→judge→filter en mode test.
//
// Pas de réseau, pas de SSH, pas de GPU. ~1-2 s.
//
// IMPORTANT : node:test exécute les `it()` en CONCURRENCE par défaut au sein
// d'un `describe()`. Donc chaque test crée son propre `repoRoot` temp pour
// éviter que l'un n'écrase les scripts de l'autre.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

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

const FAKE_TEACHERS = `#!/usr/bin/env python3
import argparse, json
p = argparse.ArgumentParser()
p.add_argument("--problems")
p.add_argument("--config")
p.add_argument("--out")
p.add_argument("--limit", type=int, default=100)
a = p.parse_args()
rows = []
with open(a.problems) as fin:
  for line in fin:
    if not line.strip(): continue
    obj = json.loads(line)
    rows.append({"id": f"r-{obj['id']}", "problem_id": obj["id"], "teacher": "fake-teacher",
                  "content": f"answer to {obj['id']}", "latency_ms": 12, "cost_usd": 0.001})
with open(a.out, "w") as fout:
  for r in rows:
    fout.write(json.dumps(r) + "\\n")
print(f"collected: {len(rows)}")
`;

const FAKE_JUDGE = `#!/usr/bin/env python3
import argparse, json
p = argparse.ArgumentParser()
p.add_argument("--problems")
p.add_argument("--responses")
p.add_argument("--config")
p.add_argument("--sft-out")
p.add_argument("--pairs-out")
p.add_argument("--judgments-out")
a = p.parse_args()
judgments, sft = [], []
with open(a.responses) as fin:
  for line in fin:
    if not line.strip(): continue
    r = json.loads(line)
    judgments.append({"problem_id": r["problem_id"], "response_id": r["id"],
                       "judge": "fake-judge", "score": 9, "reasons": "ok",
                       "cost_usd": 0.0005})
    sft.append({"problem_id": r["problem_id"], "messages": []})
with open(a.sft_out, "w") as f:
  for s in sft: f.write(json.dumps(s) + "\\n")
open(a.pairs_out, "w").close()
with open(a.judgments_out, "w") as f:
  for j in judgments: f.write(json.dumps(j) + "\\n")
print(f"judged: {len(judgments)}")
`;

function buildFakeRepo(name: string, extractScript: string): string {
  const root = join(TMP, name);
  mkdirSync(join(root, "classroom", "scripts"), { recursive: true });
  mkdirSync(join(root, "classroom", "configs"), { recursive: true });
  mkdirSync(join(root, "classroom", "datasets", "raw"), { recursive: true });
  mkdirSync(join(root, "classroom", "datasets", "filtered"), { recursive: true });
  writeFileSync(join(root, "classroom", "configs", "providers.example.json"), JSON.stringify({ providers: {} }));
  writeFileSync(join(root, "classroom", "scripts", "extract_dataset.py"), extractScript);
  writeFileSync(join(root, "classroom", "scripts", "collect_teachers.py"), FAKE_TEACHERS);
  writeFileSync(join(root, "classroom", "scripts", "judge_filter.py"), FAKE_JUDGE);
  return root;
}

const { db } = await import("../db.ts");
const { startClassroomRun, cancel } = await import("./classroom_job.ts");
const { getRun, runSummary, listProblems, listResponses } = await import("../classroom/store.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP, { recursive: true, force: true });
});

function waitForStatus(runId: string, allowed: Array<"completed" | "failed" | "cancelled">, timeoutMs = 15000): Promise<void> {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      const r = getRun(runId);
      if (r && allowed.includes(r.status as "completed" | "failed" | "cancelled")) return resolve();
      if (Date.now() - t0 > timeoutMs) return reject(new Error(`timeout, status=${r?.status} err=${r?.error}`));
      setTimeout(tick, 50);
    };
    tick();
  });
}

describe("classroom_job e2e (mode test)", () => {
  it("startClassroomRun en mode test → completed avec problems + responses + judgments", async () => {
    const repoRoot = buildFakeRepo("ok-repo", FAKE_EXTRACT_OK);
    const run = startClassroomRun({
      name: "e2e mini",
      config: {
        teachers: ["fake-teacher"],
        judges: ["fake-judge"],
        budgetUsd: 1,
        nProblems: 3,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
    });
    await waitForStatus(run.id, ["completed"], 20000);
    const sum = runSummary(run.id)!;
    assert.ok(sum.counts.problems >= 1, `problems=${sum.counts.problems}`);
    assert.ok(sum.counts.responses >= 1, `responses=${sum.counts.responses}`);
    assert.ok(sum.counts.judgments >= 1, `judgments=${sum.counts.judgments}`);
    assert.equal(sum.run.phase, "done");
    assert.equal(sum.run.status, "completed");
    assert.ok(sum.run.costUsd > 0);
    assert.ok(listProblems(run.id, "train").length >= 1);
    assert.ok(listProblems(run.id, "holdout").length >= 1);
    assert.ok(listResponses(run.id).length >= 1);
  });

  it("cancel() coupe un run en cours", async () => {
    const repoRoot = buildFakeRepo("slow-repo", FAKE_EXTRACT_SLOW);
    const run = startClassroomRun({
      name: "cancel test",
      config: { teachers: ["x"], judges: ["y"], budgetUsd: 1, nProblems: 3, skipTraining: true, skipEval: true },
      repoRoot,
    });
    setTimeout(() => cancel(run.id), 200);
    await waitForStatus(run.id, ["cancelled", "failed"], 15000);
    const r = getRun(run.id)!;
    // Selon timing, peut être "cancelled" (cancel arrivé pendant extract)
    // ou "failed" (extract killed avec exit !=0 → caller le voit comme failure).
    assert.ok(r.status === "cancelled" || r.status === "failed", `status=${r.status}`);
  });
});
