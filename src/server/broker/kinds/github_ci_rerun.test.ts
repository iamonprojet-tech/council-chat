// Spec 025 PR 5 : `github.ci_rerun_failed` (§8.2, décision Q3) sur un faux GitHub ; T-CI-1 à 3, T-TOCTOU-6 et 7.
import "../../test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { it } from "node:test";
import type { JsonValue } from "../../continuity/canonical.ts";
import { setSetting } from "../../db.ts";
import { GITHUB_CI_RERUN_FAILED as K } from "./github_ci_rerun.ts";
import type { TransportResponse } from "./types.ts";
import { workflowRefusals } from "./workflow_policy.ts";

const H = "a".repeat(40), B = "b".repeat(40), BLOB = "c".repeat(40), PIN = "d".repeat(40);
const CLEAN = `name: CI\non: [pull_request]\npermissions:\n  contents: read\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n` +
  `      - uses: actions/checkout@${PIN}\n      - run: npm ci && npm test 2>&1\n        env:\n          TOKEN: \${{ secrets.GITHUB_TOKEN }}\n`;
const ok = (body: JsonValue): TransportResponse => ({ status: 200, headers: {}, body });
const nf: TransportResponse = { status: 404, headers: {} };
const run = (over: object = {}) => ({ id: 77, run_attempt: 1, workflow_id: 5, path: ".github/workflows/ci.yml", event: "pull_request",
  status: "completed", conclusion: "failure", head_sha: H, head_branch: "feat/x", repository: { id: 9 },
  pull_requests: [{ number: 221, base: { sha: B } }], ...over });
const file = (text = CLEAN, sha = BLOB) => ok({ type: "file", encoding: "base64", sha, content: Buffer.from(text).toString("base64") });
function gh(r: { repo?: TransportResponse; run?: TransportResponse; head?: TransportResponse; base?: TransportResponse;
  jobs?: TransportResponse; attempt?: TransportResponse } = {}) {
  const calls: string[] = [];
  const routes: Record<string, TransportResponse> = {
    "/repos/o/r": r.repo ?? ok({ id: 9, full_name: "o/r" }), "/repos/o/r/actions/runs/77": r.run ?? ok(run()),
    [`/repos/o/r/contents/.github/workflows/ci.yml?ref=${H}`]: r.head ?? file(), [`/repos/o/r/contents/.github/workflows/ci.yml?ref=${B}`]: r.base ?? file(),
    "/repos/o/r/actions/runs/77/attempts/1/jobs?per_page=100": r.jobs ?? ok({ total_count: 3, jobs: [{ name: "lint", conclusion: "success" },
      { name: "test", conclusion: "failure" }, { name: "deploy-preview", conclusion: "skipped" }] }),
    "/repos/o/r/actions/runs/77/attempts/2": r.attempt ?? nf };
  return { calls, read: { get: async (path: string) => { calls.push(path); return routes[path] ?? Promise.reject(new Error(path)); } } };
}
const qualify = (list: object[]) => setSetting("broker.github.qualified_workflows", JSON.stringify(list));
const QUALIFIED = { repo_id: 9, workflow_path: ".github/workflows/ci.yml", workflow_blob_sha: BLOB };
const p = K.parsePayload({ repo: "o/r", run_id: 77 });
const at = { since: "2026-10-14T10:00:00Z", actor_id: 42 };

it("T-CI-1 : environnement, secret, permissions d'écriture, pull_request_target, dépendance non épinglée → non qualifiable", () => {
  assert.deepEqual(workflowRefusals(CLEAN), []);
  const cases: Array<[string, string]> = [["environment: production", "environnement"], ["  token: ${{ secrets.NPM_TOKEN }}", "secret"],
    ["    secrets: inherit", "secret"], ["  contents: write", "permissions"], ["permissions: write-all", "permissions"],
    ["on: pull_request_target", "pull_request_target"], ["      - uses: actions/setup-node@v4", "dependance_non_epinglee"],
    ["      - uses: ./local-action", "dependance_non_epinglee"], [`    uses: o/r/.github/workflows/d.yml@${PIN}`, "dependance_non_epinglee"],
    ["      - uses: docker://alpine:3", "dependance_non_epinglee"], [`  "env\\u0069ronment": prod`, "syntaxe"], ["x: &a\n  y: *a", "syntaxe"],
    ["k: !!binary eA==", "syntaxe"], ["permissions:\n  contents: >-\n    write", "permissions"], ["    container: vendor/build:latest", "conteneur"],
    ["    services:\n      db:\n        image: postgres:latest", "conteneur"], ["    needs: test\n    if: always()", "needs"],
    ["      - ? uses # action\n        : actions/checkout@v4", "syntaxe"], ["    ? needs # dépendance\n    : test", "needs"],
    ["      - name: étape\n        { ? uses : a/b@v1 }", "dependance_non_epinglee"], ["  # ce job uses un cache", "dependance_non_epinglee"]];
  for (const [line, code] of cases) assert.ok(workflowRefusals(`${CLEAN}${line}\n`).includes(code), line);
  assert.deepEqual(workflowRefusals(CLEAN.replace("permissions:\n  contents: read\n", "")), ["permissions"]); // jeton par défaut : refus
  assert.deepEqual(workflowRefusals(`${CLEAN}      - uses: docker://alpine@sha256:${"e".repeat(64)}\n`), []);
});

it("constat Codex P1 : `permissions` doit être la vraie clé racine, de valeur lisible ; toute lecture incertaine est refusée", () => {
  const rest = CLEAN.replace("name: CI\n", "").replace("permissions:\n  contents: read\n", "");
  // Ligne `permissions: read-all` qui n'est pas une clé racine (nom multiligne, flux ouvert, second document, document en bloc,
  // suite indentée) ou valeur nulle ou illisible : jeton par défaut possible, donc refus.
  for (const head of [`name: "CI\npermissions: read-all\n"\n`, `name: 'CI\npermissions: read-all\n'\n`, `name: [CI,\npermissions: read-all]\n`,
    `name: [CI, # ]\npermissions: read-all\n`, `name: CI\n---\npermissions: read-all\n`, `--- |\npermissions: read-all\n`,
    `name: CI\n  permissions: read-all\n`, "permissions:\n", "permissions: ~\n", "permissions: read\n", "permissions: read-all\npermissions:\n"])
    assert.ok(workflowRefusals(head + rest).includes("permissions"), head);
  for (const text of [CLEAN.replace("    runs-on", "\truns-on"), CLEAN.replace("\n", "\r"), CLEAN.replace("\n", "\u2028"),
    `${CLEAN}      - run: |2\n          echo\n`, `${CLEAN}      - run: |\n            a\n          b\n`, `${CLEAN}x: a: b\n`, `${CLEAN}x: [a"b, "c]\n`])
    assert.ok(workflowRefusals(text).includes("syntaxe"), JSON.stringify(text));
  for (const text of [`---\n${CLEAN}`, CLEAN.replaceAll("\n", "\r\n"), CLEAN.replace("on:", "'on':"),
    CLEAN.replace("permissions:\n  contents: read", "permissions: read-all # lecture seule"),
    CLEAN.replace("permissions:\n  contents: read", "permissions: { contents: read }"),
    `${CLEAN}      - run: |\n          echo "l'étape: [x, 'y\n\n        name: "fin"\n`]) // guillemets du bloc `|` = contenu
    assert.deepEqual(workflowRefusals(text), [], JSON.stringify(text));
});

it("résolution : workflow qualifié en version figée, run de PR en échec ; sinon refus (T-TOCTOU-7 : workflow modifié au même chemin)", async () => {
  for (const charge of [{ repo: "o/r" }, { repo: "o/r", run_id: 0 }, { repo: "o/r", run_id: 77, x: 1 }]) assert.throws(() => K.parsePayload(charge));
  qualify([]);
  await assert.rejects(K.resolveTarget(p, gh().read), /workflow_non_qualifie/);
  qualify([QUALIFIED]);
  const g = gh(), t = await K.resolveTarget(p, g.read);
  assert.deepEqual(K.frozenTarget(t), { repo_id: 9, full_name: "o/r", run_id: 77, workflow_id: 5, workflow_path: ".github/workflows/ci.yml",
    workflow_blob_sha: BLOB, event: "pull_request", head_sha: H, head_branch: "feat/x", run_attempt: 1, status: "completed",
    conclusion: "failure", pr_number: 221, failed_jobs: ["test"] }); // sans `needs`, rien d'autre n'est relancé
  for (const path of g.calls) assert.ok(K.reads.some((re) => re.test(path)), path);
  for (const [routes, why] of [[{ head: file(CLEAN + "# modifié\n", "f".repeat(40)) }, "workflow_non_qualifie"], // même chemin, autre version
    [{ base: file(CLEAN, "f".repeat(40)) }, "workflow_non_qualifie"], [{ head: file(CLEAN + "environment: prod\n") }, "workflow_non_qualifie"],
    [{ head: nf }, "workflow_non_qualifie"], [{ run: ok(run({ event: "push" })) }, "cible_modifiee"],
    [{ run: ok(run({ conclusion: "success" })) }, "cible_modifiee"], [{ run: ok(run({ pull_requests: [] })) }, "cible_modifiee"],
    [{ run: ok(run({ repository: { id: 8 } })) }, "cible_modifiee"], [{ jobs: ok({ total_count: 101, jobs: [] }) }, "cible_modifiee"], [{ jobs: ok({ total_count: 1, jobs: [{ name: "a", conclusion: "success" }] }) }, "cible_modifiee"],
    [{ run: nf }, "cible_modifiee"]] as const) await assert.rejects(K.resolveTarget(p, gh(routes).read), new RegExp(why), JSON.stringify(routes));
});

it("T-TOCTOU-6 : CI relancée par un humain → effet déjà observé, attribuée à un tiers ; qualification retirée → workflow_non_qualifie", async () => {
  qualify([QUALIFIED]);
  const t = await K.resolveTarget(p, gh().read);
  assert.deepEqual([await K.revalidate(p, t, gh().read, at), await K.postCheck(p, t, gh().read)], ["compatible", "conforme"]);
  const human = { attempt: ok({ run_attempt: 2, triggering_actor: { id: 7 }, run_started_at: "2026-10-14T11:00:00Z" }), run: ok(run({ run_attempt: 2, status: "queued" })) };
  assert.equal(await K.revalidate(p, t, gh(human).read, at), "effet_deja_observe");
  assert.deepEqual(await K.presence(p, t, at, gh(human).read), { kind: "present_avec_preuve", attribution: "tiers",
    ref: { run_id: 77, run_attempt: 2, triggering_actor_id: 7 } });
  const ours = (started: string) => gh({ attempt: ok({ run_attempt: 2, triggering_actor: { id: 42 }, run_started_at: started }) }).read;
  assert.equal((await K.presence(p, t, at, ours("2026-10-14T11:00:00Z")) as { attribution: string }).attribution, "notre_tentative");
  assert.equal((await K.presence(p, t, at, ours("2026-10-14T09:00:00Z")) as { attribution: string }).attribution, "indice");
  assert.deepEqual(await K.presence(p, t, at, gh().read), { kind: "absence_observee" });
  for (const attempt of [{ status: 502, headers: {} }, ok({ run_attempt: 2 })]) assert.deepEqual(await K.presence(p, t, at, gh({ attempt }).read), { kind: "inconnu" });
  for (const routes of [{ run: nf }, { repo: ok({ id: 9, full_name: "o/r2" }) }, { run: ok(run({ workflow_id: 6 })) }, { run: ok(run({ head_sha: B })) },
    { run: ok(run({ status: "in_progress" })) }]) assert.equal(await K.revalidate(p, t, gh(routes).read, at), "cible_modifiee", JSON.stringify(routes));
  assert.equal(await K.postCheck(p, t, gh({ run: ok(run({ head_sha: B })) }).read), "divergence");
  assert.deepEqual([await K.revalidate(p, t, gh({ run: { status: 502, headers: {} } }).read, at),
    await K.postCheck(p, t, gh({ repo: { status: 500, headers: {} } }).read)], ["inconnu", "inconnu"]);
  qualify([]);
  assert.deepEqual([await K.revalidate(p, t, gh().read, at), await K.postCheck(p, t, gh().read)], ["workflow_non_qualifie", "divergence"]);
});

it("T-CI-2 et 3 : jobs dépendants dans l'aperçu, irréversible, coût inconnu, jamais par règle permanente ; contrat 201 sans corps", async () => {
  qualify([QUALIFIED]);
  const t = await K.resolveTarget(p, gh().read);
  const view = K.preview(p, { ...t, run_attempt: 2 }) as Record<string, any>;
  assert.deepEqual([view.jobs_relances, view.jobs_dependants, view.combien, view.cout, view.alertes.map((a: any) => a.code)],
    [["test"], "aucun : le workflow qualifié n'a pas de `needs`", "1 job", "inconnu", ["relance_deja_tentee"]]);
  assert.match(view.reversible, /^Non/);
  assert.deepEqual([K.standingRuleEligible, K.capabilities.includes("irreversible"), K.operationClass], [false, true, "DESTRUCTIVE"]);
  const posts: string[] = [];
  await K.execute(p, t, { post: async (path) => { posts.push(path); return { status: 201, headers: {} }; } });
  assert.deepEqual([posts, K.write.test(posts[0])], [["/repos/o/r/actions/runs/77/rerun-failed-jobs"], true]);
  assert.deepEqual([201, 202, 403, 404, 422, 500].map((status) => K.interpret({ status, headers: {} })),
    ["succes", "incertain", "incertain", "incertain", "incertain", "incertain"]);
});
