// Spec 025 PR 7b : jeton de LECTURE branché par `bootBroker` (résolution des propositions, compte de l'enveloppe, outils
// `github_read.*`), jamais le jeton d'écriture ; T-LEAK-1 avec deux jetons sentinelles ; T-BOUND-1 (portée `broker:github:read`
// refusée hors du courtier). Faux `gh` qui note le jeton reçu ; aucun appel ni jeton réel.
import { strict as assert } from "node:assert";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "boby-broker-read-")));
const READ = "github_pat_LECTURE_SENTINELLE_00000000000000000000000000000";
const WRITE = "github_pat_ECRITURE_SENTINELLE_0000000000000000000000000000";
const calls = join(tmp, "calls");
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite"), BOBY_BROKER_GH_PATH: join(tmp, "gh") });
const ok = (json: object) => `printf 'HTTP/2.0 200 OK\\r\\n\\r\\n%s' '${JSON.stringify(json)}'`;
writeFileSync(join(tmp, "gh"), `#!/bin/sh\necho "$GH_TOKEN $4" >> "${calls}"\ncase "$4" in
/user) ${ok({ id: 42, login: "sami" })} ;;
/repos/o/r) ${ok({ id: 9, full_name: "o/r", visibility: "private" })} ;;
/repos/o/r/pulls/221) ${ok({ node_id: "PR_n1", number: 221, state: "open", locked: false, merged: false, head: { sha: "a".repeat(40) }, base: { ref: "main" } })} ;;
/repos/o/r/actions/jobs/5/logs) printf 'HTTP/2.0 200 OK\\r\\nContent-Type: text/plain\\r\\n\\r\\nlog 1\\nlog 2' ;;
*) echo "gh: échec pour $GH_TOKEN" >&2; exit 1 ;;
esac\n`);
chmodSync(join(tmp, "gh"), 0o755);
const { createConversation, db, setSetting } = await import("../db.ts");
const { dataPath } = await import("../data_root.ts");
const { getCredentialValue, storeCredential } = await import("../mcp/gateway/credentials.ts");
const { callTool, setServerStateForConv } = await import("../mcp/gateway/gateway.ts");
const { bootBroker } = await import("./boot.ts");

const store = (kind: "read" | "write", value: string) => storeCredential({ user_id: "instance", service_name: "broker",
  field_name: `github:${kind}`, value, scopes: [`broker:github:${kind}`] });
const conv = createConversation("c", "direct", null).id;
for (const server of ["github_read", "broker"]) setServerStateForConv(conv, server as never, { enabled: true, grantedScopes: ["gh:read"] });
const origin = { kind: "chat", user_id: "bibi", conversation_id: conv, simulation: false, guard_level: "healthy" } as const;
const outputs: unknown[] = [], logs: unknown[] = [];
const call = async (server: string, tool: string, args: object) => {
  const r = await callTool({ server: server as never, tool, args: args as Record<string, unknown>, conversationId: conv, origin });
  outputs.push(r);
  return r.body;
};
const pr = { repo: "o/r", pr_number: 221 };
const tokensSeen = () => readFileSync(calls, "utf8").trim().split("\n").map((l) => l.split(" ")[0]);
const writeRow = store("write", WRITE);
for (const key of ["broker.enabled", "broker.kind.github.pr_comment.enabled"]) setSetting(key, "1");
assert.equal(await bootBroker((msg, err) => logs.push(msg, String(err))), true);

it("jeton de lecture absent : refus, aucun repli sur le jeton d'écriture, gh jamais lancé", async () => {
  assert.equal((await call("github_read", "github_read.pr_view", pr)).error, "jeton_lecture_absent");
  assert.equal((await call("broker", "broker.propose_pr_comment", { ...pr, body: "Le lint échoue." })).error, "proposition_refusee");
  assert.throws(() => readFileSync(calls), /ENOENT/);
});

it("jeton de lecture : outils github_read, cible et compte de la proposition ; jeton d'écriture jamais transmis", async () => {
  store("read", READ);
  assert.equal(((await call("github_read", "github_read.pr_view", pr)).data as { number: number }).number, 221);
  assert.equal(((await call("github_read", "github_read.run_log_excerpt", { repo: "o/r", job_id: 5 })).data as { excerpt: string }).excerpt,
    "log 1\nlog 2");
  const { effect_id } = (await call("broker", "broker.propose_pr_comment", { ...pr, body: "Le lint échoue." })).data as { effect_id: string };
  const row = db.prepare("SELECT account_json, target_json FROM broker_effects WHERE id = ?").get(effect_id) as Record<string, string>;
  // Compte : identité lue par le jeton de lecture, identifiant et version du jeton d'écriture (revérifiés en B4 par ce dernier).
  assert.deepEqual(JSON.parse(row.account_json), { provider: "github", github_user_id: 42, login: "sami", credential_id: writeRow.id, credential_version: 1 });
  assert.equal(JSON.parse(row.target_json).pr_node_id, "PR_n1");
  assert.deepEqual([...new Set(tokensSeen())], [READ]);
  assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n").map((l) => l.split(" ")[1]),
    ["/repos/o/r/pulls/221", "/repos/o/r/actions/jobs/5/logs", "/repos/o/r", "/repos/o/r/pulls/221", "/user"]);
});

it("T-LEAK-1 : aucune occurrence des jetons dans les résultats d'outil, erreurs, journaux, audit et base", async () => {
  assert.equal((await call("github_read", "github_read.pr_view", { repo: "o/r", pr_number: 500 })).error, "lecture_impossible"); // stderr avec jeton
  await new Promise((r) => setTimeout(r, 50)); // premier passage du worker terminé
  const files = readdirSync(dataPath(), { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), "utf8"));
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
    .map(({ name }) => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()));
  const haystack = JSON.stringify([outputs, logs, files, tables]);
  assert.ok(haystack.includes("broker.effect.proposed"), "l'audit est bien dans le périmètre lu");
  for (const needle of [READ, WRITE, "SENTINELLE"]) assert.ok(!haystack.includes(needle), needle);
});

it("T-BOUND-1 : portée broker:github:read refusée hors du courtier ; l'adaptateur n'importe ni jeton ni transport", () => {
  assert.equal(getCredentialValue("instance", "broker", "github:read"), null);
  const adapter = resolve(dirname(fileURLToPath(import.meta.url)), "..", "mcp", "gateway", "adapters", "github_read.ts");
  assert.doesNotMatch(readFileSync(adapter, "utf8"), /credentials|secrets|gh_runner|process\.env/);
});
