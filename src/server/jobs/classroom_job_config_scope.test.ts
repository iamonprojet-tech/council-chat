// Compléments à classroom_job.test.ts : configuration providers réduite au
// périmètre du run, préflight GPU, phases distantes simulées et repli du
// contenu d'une réponse enseignant.
//
// Aucun réseau, aucun SSH, aucun GPU : le PodRunner est injecté et les scripts
// Python sont des faux locaux dans un repo temporaire.

import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-classroom-scope-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const FAKE_EXTRACT = `#!/usr/bin/env python3
import argparse, json
p = argparse.ArgumentParser()
p.add_argument("--repo")
p.add_argument("--out")
p.add_argument("--holdout-out")
p.add_argument("--max", type=int, default=3)
p.add_argument("--holdout", type=int, default=1)
a = p.parse_args()
with open(a.out, "w") as f:
  for i in range(3):
    f.write(json.dumps({"id": "__P__-train-%d" % i, "messages": [{"role":"user","content":"q%d" % i}], "source": "git_commit", "metadata": {"commit":"sample-sha"}}) + "\\n")
with open(a.holdout_out, "w") as f:
  f.write(json.dumps({"id": "__P__-hold-0", "messages": [{"role":"user","content":"h0"}], "meta": {"source":"task"}}) + "\\n")
print("extracted")
`;

// Trois formes historiques de réponse : \`content\`, \`answer\` seul, ni l'un ni
// l'autre. Le job doit toutes les stocker sans planter le pipeline.
const FAKE_TEACHERS = `#!/usr/bin/env python3
import argparse, json
p = argparse.ArgumentParser()
p.add_argument("--problems")
p.add_argument("--config")
p.add_argument("--out")
p.add_argument("--limit", type=int, default=100)
a = p.parse_args()
with open(a.config) as f:
  json.load(f)
rows = [
  {"id": "__P__-r-content", "problem_id": "__P__-train-0", "teacher": "claude-opus-4.7",
   "content": "reponse-content", "cost_usd": 0.001},
  {"id": "__P__-r-answer", "problem_id": "__P__-train-1", "teacher": "claude-opus-4.7",
   "answer": "reponse-answer"},
  {"problem_id": "__P__-train-2", "teacher": "claude-opus-4.7"},
]
with open(a.out, "w") as fout:
  for r in rows:
    fout.write(json.dumps(r) + "\\n")
print("collected: %d" % len(rows))
`;

const FAKE_JUDGE = `#!/usr/bin/env python3
import argparse, hashlib, json
p = argparse.ArgumentParser()
p.add_argument("--problems")
p.add_argument("--responses")
p.add_argument("--config")
p.add_argument("--sft-out")
p.add_argument("--pairs-out")
p.add_argument("--judgments-out")
a = p.parse_args()
judgments = []
with open(a.responses) as fin:
  for line in fin:
    if not line.strip(): continue
    r = json.loads(line)
    judgments.append({"problem_id": r["problem_id"], "response_id": r.get("id") or "resp_"+hashlib.sha256((r["problem_id"]+chr(10)+r["teacher"]).encode()).hexdigest()[:16],
                      "judge": "gemini-3.5-flash", "score": 8, "rubric": {"reason":"critère vérifié"}, "raw": "texte du juge"})
with open(a.sft_out, "w") as f:
  f.write(json.dumps({"problem_id": "__P__-train-0", "messages": []}) + "\\n")
open(a.pairs_out, "w").close()
with open(a.judgments_out, "w") as f:
  for j in judgments: f.write(json.dumps(j) + "\\n")
print("judged: %d" % len(judgments))
`;

const FULL_CONFIG = {
  teachers: {
    budget_usd: 42,
    providers: [{ name: "claude-opus-4.7" }, { name: "gpt-5.5" }],
  },
  judges: {
    budget_usd: 42,
    providers: [{ name: "gemini-3.5-flash" }, { name: "kimi-k2.6" }],
  },
};

function buildFakeRepo(name: string, config: unknown): string {
  const root = join(TMP, name);
  mkdirSync(join(root, "classroom", "scripts"), { recursive: true });
  mkdirSync(join(root, "classroom", "configs"), { recursive: true });
  writeFileSync(
    join(root, "classroom", "configs", "providers.example.json"),
    JSON.stringify(config),
  );
  // Les identifiants sont préfixés par le repo : les tests concurrents
  // partagent la même base et ne doivent pas se voler leurs clés primaires.
  const stamp = (script: string): string => script.replaceAll("__P__", name);
  writeFileSync(join(root, "classroom", "scripts", "extract_dataset.py"), stamp(FAKE_EXTRACT));
  writeFileSync(join(root, "classroom", "scripts", "collect_teachers.py"), stamp(FAKE_TEACHERS));
  writeFileSync(join(root, "classroom", "scripts", "judge_filter.py"), stamp(FAKE_JUDGE));
  return root;
}

interface FakeHandle {
  wait: () => Promise<{ code: number | null; signal: null }>;
  stream: () => AsyncIterable<string>;
  cancel: () => void;
  pid: undefined;
}

function fakeHandle(lines: string[], seen: string[]): FakeHandle {
  return {
    wait: async () => ({ code: 0, signal: null }),
    stream: async function* () {
      for (const line of lines) {
        seen.push(line);
        yield line;
      }
    },
    cancel: () => { seen.push("cancel"); },
    pid: undefined,
  };
}

const { db } = await import("../db.ts");
const { startClassroomRun, classroomProviderEnvironment, resolveClassroomProviderNames } =
  await import("./classroom_job.ts");
const { getRun, runSummary, listResponses, listProblems, listJudgments } = await import("../classroom/store.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP, { recursive: true, force: true });
});

function waitForStatus(
  runId: string,
  allowed: Array<"completed" | "failed" | "cancelled">,
  timeoutMs = 20000,
): Promise<void> {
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

describe("classroom_job — configuration réduite au périmètre du run", () => {
  it("écrit une config filtrée, en 0600, avec les budgets répartis 60/40", async () => {
    const repoRoot = buildFakeRepo("scoped-repo", FULL_CONFIG);
    const run = startClassroomRun({
      name: "config scopée",
      config: {
        teachers: ["claude"],
        judges: ["gemini"],
        budgetUsd: 2,
        nProblems: 2,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
    });
    await waitForStatus(run.id, ["completed"]);

    const scopedPath = join(repoRoot, "data", "classroom", "configs", `providers_${run.id}.json`);
    assert.equal(existsSync(scopedPath), true);
    assert.equal(statSync(scopedPath).mode & 0o777, 0o600);
    const scoped = JSON.parse(readFileSync(scopedPath, "utf8")) as typeof FULL_CONFIG;
    assert.deepEqual(scoped.teachers.providers, [{ name: "claude-opus-4.7" }]);
    assert.deepEqual(scoped.judges.providers, [{ name: "gemini-3.5-flash" }]);
    assert.equal(scoped.teachers.budget_usd, 1.2);
    assert.equal(scoped.judges.budget_usd, 0.8);
    // La config source du repo n'est jamais réécrite.
    const source = JSON.parse(
      readFileSync(join(repoRoot, "classroom", "configs", "providers.example.json"), "utf8"),
    ) as typeof FULL_CONFIG;
    assert.equal(source.teachers.providers.length, 2);
    assert.equal(source.teachers.budget_usd, 42);
  });

  it("stocke une réponse sans content en repliant sur answer puis sur vide", async () => {
    const repoRoot = buildFakeRepo("fallback-repo", FULL_CONFIG);
    const run = startClassroomRun({
      name: "repli contenu",
      config: {
        teachers: ["claude"],
        judges: ["gemini"],
        budgetUsd: 2,
        nProblems: 2,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
    });
    await waitForStatus(run.id, ["completed"]);
    const byId = new Map(listResponses(run.id).map((r) => [r.id, r.content]));
    assert.equal(byId.get("fallback-repo-r-content"), "reponse-content");
    assert.equal(byId.get("fallback-repo-r-answer"), "reponse-answer");
    const historicalId = createHash("sha256").update("fallback-repo-train-2\nclaude-opus-4.7").digest("hex").slice(0, 16);
    assert.equal(byId.get(`resp_${historicalId}`), "");
  });

  it("réutilise le corpus sur deux formations et conserve métadonnées et justifications", async () => {
    const repoRoot = buildFakeRepo("repeat", FULL_CONFIG);
    for (let attempt = 0; attempt < 2; attempt++) {
      const run = startClassroomRun({ name: `formation ${attempt}`, repoRoot, config: {
        teachers: ["claude"], judges: ["gemini"], budgetUsd: 2, nProblems: 4, skipTraining: true, skipEval: true,
      } });
      await waitForStatus(run.id, ["completed", "failed"]);
      assert.equal(getRun(run.id)?.status, "completed");
      const problems = listProblems(run.id, "train");
      assert.equal(problems.length, 3);
      assert.ok(problems.every((p) => p.source === "git_commit" && p.meta.commit === "sample-sha"));
      assert.equal(listProblems(run.id, "holdout")[0].source, "task");
      const answers = new Set(listResponses(run.id).map((response) => response.id));
      assert.equal(answers.size, 3);
      const notes = listJudgments(run.id);
      assert.equal(notes.length, 3);
      assert.ok(notes.every((note) => answers.has(note.responseId) && note.reasons === "critère vérifié" && note.raw.text === "texte du juge"));
    }
  });

  it("échoue si un enseignant demandé manque dans la configuration", async () => {
    const repoRoot = buildFakeRepo("missing-teacher-repo", FULL_CONFIG);
    const run = startClassroomRun({
      name: "enseignant absent",
      config: {
        teachers: ["deepseek"],
        judges: ["gemini"],
        budgetUsd: 1,
        nProblems: 2,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
    });
    await waitForStatus(run.id, ["failed"]);
    const sum = runSummary(run.id)!;
    assert.match(sum.run.error ?? "", /providers Classroom absents.*enseignants=deepseek-v3\.x/);
    assert.doesNotMatch(sum.run.error ?? "", /juges=/);
    assert.equal(sum.counts.responses, 0);
  });

  it("échoue si la configuration ne porte pas de listes de providers", async () => {
    const repoRoot = buildFakeRepo("bad-lists-repo", {
      teachers: { budget_usd: 1, providers: "claude-opus-4.7" },
      judges: { budget_usd: 1, providers: { name: "gemini-3.5-flash" } },
    });
    const run = startClassroomRun({
      name: "listes invalides",
      config: {
        teachers: ["claude"],
        judges: ["gemini"],
        budgetUsd: 1,
        nProblems: 2,
        skipTraining: true,
        skipEval: true,
      },
      repoRoot,
    });
    await waitForStatus(run.id, ["failed"]);
    const sum = runSummary(run.id)!;
    assert.match(sum.run.error ?? "", /configuration Classroom invalide : listes providers absentes/);
    assert.equal(sum.counts.responses, 0);
  });
});

describe("classroom_job — préflight GPU et phases distantes", () => {
  it("enchaîne entraînement et évaluation quand le pod répond au ping", async () => {
    const repoRoot = buildFakeRepo("pod-ok-repo", FULL_CONFIG);
    const seen: string[] = [];
    const evalTargets: string[] = [];
    const pod = {
      ping: async () => true,
      trainSft: () => fakeHandle(["sft-step"], seen),
      trainDpo: () => fakeHandle(["dpo-step"], seen),
      evalLocal: (holdoutPath: string, reportPath: string) => {
        evalTargets.push(holdoutPath, reportPath);
        return fakeHandle(["eval-step"], seen);
      },
    };
    const run = startClassroomRun({
      name: "pod joignable",
      config: {
        teachers: ["claude"],
        judges: ["gemini"],
        budgetUsd: 2,
        nProblems: 2,
        skipTraining: false,
        skipEval: false,
      },
      repoRoot,
      pod: pod as never,
    });
    await waitForStatus(run.id, ["completed"]);
    const sum = runSummary(run.id)!;
    assert.equal(sum.run.status, "completed");
    assert.equal(sum.run.phase, "done");
    assert.deepEqual(seen, ["sft-step", "dpo-step", "eval-step"]);
    // Le rapport d'éval est écrit sous data/classroom/reports, pas sous classroom/.
    assert.equal(evalTargets.length, 2);
    assert.equal(
      evalTargets[1],
      join(repoRoot, "data", "classroom", "reports", `eval_run_${run.id}.md`),
    );
  });

  it("échoue fermé si le ping du pod lève au lieu de répondre", async () => {
    const repoRoot = buildFakeRepo("pod-throw-repo", FULL_CONFIG);
    const run = startClassroomRun({
      name: "ping cassé",
      config: {
        teachers: ["claude"],
        judges: ["gemini"],
        budgetUsd: 1,
        nProblems: 2,
        skipTraining: false,
        skipEval: true,
      },
      repoRoot,
      pod: { ping: async () => { throw new Error("ssh: connect timeout"); } } as never,
    });
    await waitForStatus(run.id, ["failed"]);
    const sum = runSummary(run.id)!;
    assert.match(sum.run.error ?? "", /GPU distant indisponible/);
    assert.equal(sum.counts.problems, 0);
    assert.equal(sum.run.costUsd, 0);
  });
});

describe("classroom_job — noms de fournisseurs et environnement", () => {
  it("accepte un identifiant canonique déjà résolu et refuse un alias inconnu", () => {
    assert.deepEqual(
      resolveClassroomProviderNames(["gpt-5.5", "deepseek-v3.x", "claude"]),
      ["gpt-5.5", "deepseek-v3.x", "claude-opus-4.7"],
    );
    // La casse d'un alias est normalisée, pas celle d'un identifiant canonique.
    assert.deepEqual(resolveClassroomProviderNames([" Kimi "]), ["kimi-k2.6"]);
    assert.throws(() => resolveClassroomProviderNames(["GPT-5.5"]), /fournisseur Classroom inconnu/);
  });

  it("lit process.env par défaut et n'exporte la clé que si elle existe", () => {
    const previous = process.env.OPENROUTER_API_KEY;
    try {
      delete process.env.OPENROUTER_API_KEY;
      assert.deepEqual(classroomProviderEnvironment(), {});
      process.env.OPENROUTER_API_KEY = "lab-openrouter-placeholder";
      assert.deepEqual(classroomProviderEnvironment(), {
        OPENROUTER_API_KEY: "lab-openrouter-placeholder",
      });
    } finally {
      if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = previous;
    }
  });
});
