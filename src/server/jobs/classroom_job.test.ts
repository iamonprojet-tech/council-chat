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
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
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
const {
  startClassroomRun,
  cancel,
  classroomProviderEnvironment,
  resolveClassroomProviderNames,
} = await import("./classroom_job.ts");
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
  it("échoue avant toute dépense si le GPU requis est injoignable", async () => {
    const repoRoot = buildFakeRepo("pod-unreachable-repo", FAKE_EXTRACT_OK);
    const run = startClassroomRun({
      name: "pod unreachable",
      config: {
        teachers: ["fake-teacher"],
        judges: ["fake-judge"],
        budgetUsd: 1,
        nProblems: 3,
        skipTraining: false,
        skipEval: false,
      },
      repoRoot,
      pod: { ping: async () => false } as never,
    });
    await waitForStatus(run.id, ["failed"]);
    const sum = runSummary(run.id)!;
    assert.equal(sum.run.status, "failed");
    assert.match(sum.run.error ?? "", /GPU distant indisponible/);
    assert.equal(sum.run.costUsd, 0);
    assert.equal(sum.counts.problems, 0);
    assert.equal(sum.counts.responses, 0);
  });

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

  it("échoue avant toute dépense si un juge demandé manque dans la configuration", async () => {
    const repoRoot = buildFakeRepo("missing-judge-repo", FAKE_EXTRACT_OK);
    writeFileSync(
      join(repoRoot, "classroom", "configs", "providers.example.json"),
      JSON.stringify({
        teachers: { budget_usd: 1, providers: [{ name: "claude-opus-4.7" }] },
        judges: { budget_usd: 1, providers: [{ name: "gemini-3.5-flash" }] },
      }),
    );
    const run = startClassroomRun({
      name: "missing judge preflight",
      config: {
        teachers: ["claude"],
        judges: ["kimi"],
        budgetUsd: 1,
        nProblems: 3,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
    });
    await waitForStatus(run.id, ["failed"]);
    const sum = runSummary(run.id)!;
    assert.equal(sum.run.status, "failed");
    assert.match(sum.run.error ?? "", /providers Classroom absents.*juges=kimi-k2\.6/);
    assert.equal(sum.run.costUsd, 0);
    assert.equal(sum.counts.responses, 0);
    assert.equal(sum.counts.judgments, 0);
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

describe("classroom provider boundary", () => {
  it("utilise des identifiants OpenRouter canoniques, pas les alias d'affichage", () => {
    const config = JSON.parse(
      readFileSync(new URL("../../../classroom/configs/providers.example.json", import.meta.url), "utf8"),
    ) as { teachers: { providers: Array<{ name: string; model: string }> } };
    const models = Object.fromEntries(config.teachers.providers.map((p) => [p.name, p.model]));
    assert.equal(models["claude-opus-4.7"], "anthropic/claude-opus-4.7");
    assert.equal(models["gpt-5.5"], "openai/gpt-5.5");
    assert.equal(models["gemini-3.5-flash"], "google/gemini-3.5-flash");
    assert.equal(models["kimi-k2.6"], "moonshotai/kimi-k2.6");
    assert.equal(models["deepseek-v3.x"], "deepseek/deepseek-v4-pro");
  });

  it("lie chaque jugement à l'identifiant stable, y compris pour une ancienne réponse sans id", () => {
    const collect = readFileSync(
      new URL("../../../classroom/scripts/collect_teachers.py", import.meta.url),
      "utf8",
    );
    const judge = readFileSync(
      new URL("../../../classroom/scripts/judge_filter.py", import.meta.url),
      "utf8",
    );
    assert.match(collect, /"id": stable_id\(problem\["id"\], provider\.name, prefix="resp"\)/);
    assert.match(judge, /"response_id": response_identifier\(response\)/);

    const probe = spawnSync(
      "python3",
      [
        "-c",
        [
          "import json, sys",
          "sys.path.insert(0, 'classroom/scripts')",
          "from judge_filter import response_identifier",
          "print(json.dumps([response_identifier({'id':'resp-current','problem_id':'p1','teacher':'claude'}), response_identifier({'problem_id':'p1','teacher':'claude'})]))",
        ].join("; "),
      ],
      { cwd: join(import.meta.dirname, "../../.."), encoding: "utf8" },
    );
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout), ["resp-current", "resp_b889c225283a16d6"]);
  });

  it("ne transmet explicitement que la clé OpenRouter nécessaire", () => {
    const env = classroomProviderEnvironment({
      OPENROUTER_API_KEY: "live-key",
      TAVILY_API_KEY: "must-not-leak",
      BOBY_GATEWAY_KEY: "must-not-leak",
    });
    assert.deepEqual(env, { OPENROUTER_API_KEY: "live-key" });
  });

  it("mappe les identifiants visibles de Boby vers les fournisseurs Classroom", () => {
    assert.deepEqual(
      resolveClassroomProviderNames(["claude", "codex", "gemini", "kimi", "deepseek"]),
      ["claude-opus-4.7", "gpt-5.5", "gemini-3.5-flash", "kimi-k2.6", "deepseek-v3.x"],
    );
    assert.throws(() => resolveClassroomProviderNames(["inconnu"]), /inconnu/);
  });
});
