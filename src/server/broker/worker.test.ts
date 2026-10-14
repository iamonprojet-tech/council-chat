// Spec 025 PR 6a : B4 à B5b sur un faux GitHub (aucun appel réel, aucun jeton réel) ; T-TOCTOU-8 et 9, T-HALT-1, T-DUO-3.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const tmp = mkdtempSync(join(tmpdir(), "boby-broker-worker-")); // base et coffre propres
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite") });
const { db, setSetting } = await import("../db.ts");
const ep = await import("./epochs.ts");
const b = await import("./broker.ts");
const w = await import("./worker.ts");
const { GITHUB_PR_COMMENT: K } = await import("./kinds/github_pr_comment.ts");
type TransportResponse = import("./kinds/types.ts").TransportResponse;

type Req = { token: string; method: string; path: string; body?: any };
let clock = Date.parse("2026-10-14T10:00:00.000Z");
const fresh = () => ({ head: "a".repeat(40), user: 42, version: 1, comments: [] as any[], posts: 0, calls: [] as Req[],
  hook: (_r: Req): void | Promise<void> => {}, reply: null as null | TransportResponse | "jette" });
let gh = fresh();
const ok = (body: unknown) => ({ status: 200, headers: {}, body: body as never });
async function transport(r: Req): Promise<TransportResponse> { // faux GitHub : dépôt o/r, PR 221, commentaires
  gh.calls.push(r);
  await gh.hook(r);
  if (r.method === "POST") {
    const c = { id: 901 + gh.posts++, node_id: "IC_1", html_url: "https://github.com/o/r/pull/221#c", user: { id: 42 }, body: r.body.body,
      created_at: new Date(clock).toISOString() };
    gh.comments.push(c);
    if (gh.reply === "jette") throw new Error("délai dépassé");
    return gh.reply ?? { status: 201, headers: { "x-github-request-id": "REQ1" }, body: c };
  }
  if (r.path === "/user") return ok({ id: gh.user, login: "sami" });
  if (r.path === "/repos/o/r") return ok({ id: 9, full_name: "o/r", visibility: "private" });
  if (r.path === "/repos/o/r/pulls/221") return ok({ node_id: "PR_n1", number: 221, state: "open", locked: false, merged: false,
    head: { sha: gh.head }, base: { ref: "main" } });
  if (r.path.startsWith("/repos/o/r/issues/221/comments?")) return ok(r.path.endsWith("&page=1") ? gh.comments : []);
  throw new Error(r.path);
}
const notified: string[] = [];
b._setBrokerDepsForTest({ now: () => new Date(clock), masterKey: () => Buffer.alloc(32, 7), read: { get: (path) => transport({ token: "tr", method: "GET", path }) },
  account: () => ({ provider: "github", github_user_id: 42, login: "sami", credential_id: "cred_w", credential_version: 1 }) });
w.setWorkerDeps({ transport, notify: (n) => notified.push(n.tag), writeRunning: () => false, // aucun `gh` réel ici
  credential: (k) => ({ value: `t${k[0]}`, credential_id: `cred_${k[0]}`, version: k === "write" ? gh.version : 1 }) });
ep.ensureInstanceId();
for (const key of ["broker.enabled", "broker.kind.github.pr_comment.enabled"]) setSetting(key, "1");

let n = 0;
async function approved(): Promise<string> {
  gh = fresh();
  const { effect_id } = await b.proposeEffect({ kind: "bot", user_id: "u1", bot_id: "b1", run_id: "r1", simulation: false, guard_level: "healthy" },
    { kind: "github.pr_comment", payload: { repo: "o/r", pr_number: 221, body: `Note ${++n}` } });
  const { h } = db.prepare("SELECT envelope_hash AS h FROM broker_effects WHERE id = ?").get(effect_id) as { h: string };
  b.decideEffect({ effect_id, approver: { user_id: "u1", session_id_hash: "s", channel: "web" }, decision: "approve", shown_envelope_hash: h, render_version: 1 });
  return effect_id;
}
const state = (id: string) => ({ ...db.prepare(`SELECT e.status AS effect, x.state, x.refusal_code AS code, x.external_ref_json AS ref,
  json_extract(x.post_check_json, '$.result') AS post FROM broker_effects e LEFT JOIN broker_executions x ON x.effect_id = e.id WHERE e.id = ?`).get(id) });
const audits = (id: string) => (db.prepare("SELECT kind FROM audit_events WHERE payload_json LIKE ? ORDER BY rowid").all(`%${id}%`) as Array<{ kind: string }>)
  .map((r) => r.kind);

it("B4 à B5b : un POST avec le jeton d'écriture, GET /user avec ce jeton, lectures dans les gabarits, preuve et contrôle après envoi", async () => {
  const id = await approved();
  await w.tick();
  await w.tick();
  assert.deepEqual(state(id), { effect: "executee", state: "confirmee", code: null, post: "conforme",
    ref: JSON.stringify({ comment_id: 901, node_id: "IC_1", html_url: "https://github.com/o/r/pull/221#c" }) });
  assert.equal(gh.posts, 1);
  for (const r of gh.calls) {
    if (r.method === "POST") assert.ok(K.write.test(r.path) && r.token === "tw" && r.body.body === "Note 1", r.path);
    else assert.ok(r.path === "/user" ? r.token === "tw" : K.reads.some((re) => re.test(r.path)) && r.token === "tr", r.path);
  }
  assert.deepEqual(audits(id).filter((k) => k.startsWith("broker.execution")),
    ["broker.execution.reserved", "broker.execution.go", "broker.execution.response", "broker.execution.confirmed"]);
});

it("T-TOCTOU-8 : jeton remplacé (autre compte, ou nouvelle version du même credential) → compte_change, zéro POST", async () => {
  for (const change of [() => { gh.user = 43; }, () => { gh.version = 2; }]) {
    const id = await approved();
    change();
    await w.tick();
    assert.deepEqual([state(id).effect, state(id).state, state(id).code, gh.posts], ["refusee", "refusee", "compte_change", 0]);
  }
});

it("revalidation : cible modifiée → périmée ; commentaire identique déjà présent → déjà fait ; lecture impossible → nouvel essai", async () => {
  let id = await approved();
  gh.head = "b".repeat(40);
  await w.tick();
  assert.deepEqual([state(id).effect, state(id).code, gh.posts], ["perimee", "cible_modifiee", 0]);
  id = await approved();
  gh.comments.push({ id: 7, node_id: "IC_7", html_url: "https://github.com/c/7", user: { id: 42 }, body: `Note ${n}`, created_at: new Date(clock).toISOString() });
  await w.tick();
  assert.deepEqual([state(id).effect, state(id).state, state(id).code, gh.posts], ["executee", "confirmee", "deja_fait", 0]);
  id = await approved();
  gh.hook = (r) => { if (r.path === "/user") { gh.hook = () => {}; throw new Error("réseau"); } };
  await w.tick();
  assert.deepEqual([state(id).state, gh.posts], ["reservee", 0]);
  await w.tick();
  assert.deepEqual([state(id).state, gh.posts], ["confirmee", 1]);
});

it("constat Codex P2 : effet déjà observé confirmé seulement si l'autorisation tient encore (empreinte, signature, halt)", async () => {
  let id = await approved(); // lecture inconnue, puis charge substituée en base : jamais approuvée, donc jamais confirmée
  gh.hook = (r) => { if (r.path === "/user") { gh.hook = () => {}; throw new Error("réseau"); } };
  await w.tick();
  assert.equal(state(id).state, "reservee");
  db.prepare("UPDATE broker_effects SET payload_json = ? WHERE id = ?").run(JSON.stringify({ repo: "o/r", pr_number: 221, body: "Autre" }), id);
  gh.comments.push({ id: 8, node_id: "IC_8", html_url: "https://github.com/c/8", user: { id: 42 }, body: "Autre", created_at: new Date(clock).toISOString() });
  await w.tick();
  assert.deepEqual([state(id).effect, state(id).state, state(id).code, gh.posts], ["refusee", "refusee", "enveloppe", 0]);
  id = await approved(); // halt posé pendant la lecture de la présence : pas de confirmation hors des invariants du feu vert
  gh.comments.push({ id: 9, node_id: "IC_9", html_url: "https://github.com/c/9", user: { id: 42 }, body: `Note ${n}`, created_at: new Date(clock).toISOString() });
  let reads = 0;
  gh.hook = (r) => { if (r.path.includes("/comments?") && ++reads === 2) setSetting("autonomy.halt", "1"); };
  await w.tick();
  setSetting("autonomy.halt", "0");
  assert.deepEqual([state(id).effect, state(id).state, state(id).code, gh.posts], ["revoquee", "refusee", "halt", 0]);
});

it("constat Codex P1 : le feu vert borne l'âge de la cible relue, pas seulement l'attente du verrou", async () => {
  let id = await approved(); // cible modifiée pendant une recherche de commentaires de 5 s : jamais de POST sur une cible périmée
  gh.hook = (r) => { if (r.path.includes("/comments?") && r.path.endsWith("&page=1")) { clock += 5_000; gh.head = "d".repeat(40); } };
  await w.tick();
  assert.deepEqual([state(id).effect, state(id).state, state(id).code, gh.posts], ["perimee", "refusee", "cible_modifiee", 0]);
  id = await approved(); // dernière relecture de la PR lente (5 s) : observation trop ancienne, lectures refaites au tic suivant
  let prReads = 0;
  gh.hook = (r) => { if (r.path === "/repos/o/r/pulls/221" && ++prReads === 2) clock += 5_000; };
  await w.tick();
  assert.deepEqual([state(id).state, gh.posts], ["reservee", 0]);
  gh.hook = () => {};
  await w.tick();
  assert.deepEqual([state(id).state, gh.posts], ["confirmee", 1]);
});

it("constat Codex P2 : borne revérifiée après le commit du feu vert ; dépassée → aucun envoi, tentative incertaine, jamais rejouée", async () => {
  const id = await approved(); // commit du feu vert et miroir d'audit lents (5 s) : l'heure lue après le commit dépasse la borne
  const go = () => db.prepare("SELECT 1 FROM broker_executions WHERE effect_id = ? AND state <> 'reservee'").get(id) !== undefined;
  b._setBrokerDepsForTest({ now: () => new Date(go() ? clock + 5_000 : clock) });
  await w.tick();
  b._setBrokerDepsForTest({ now: () => new Date(clock) });
  assert.deepEqual([state(id).effect, state(id).state, state(id).code, gh.posts], ["incertaine", "incertaine", "arret_avant_appel", 0]);
  await w.tick(); // 6b : réconciliée au passage suivant, absence constatée, à trancher par un humain
  assert.deepEqual([state(id).effect, state(id).state, gh.posts], ["a_trancher", "reconciliee_absente", 0]);
});

it("constat Codex P2 : contrôle après envoi aussi après un résultat incertain (réponse perdue, 502), sans nouvel appel", async () => {
  for (const reply of ["jette", { status: 502, headers: {} }] as const) {
    notified.length = 0;
    const id = await approved();
    gh.reply = reply;
    gh.hook = (r) => { if (r.method === "POST") gh.head = "e".repeat(40); }; // un collaborateur pousse pendant l'envoi
    await w.tick();
    assert.deepEqual([state(id).effect, state(id).state, state(id).post, gh.posts], ["incertaine", "incertaine", "divergence", 1]);
    assert.ok(audits(id).includes("broker.execution.post_check_mismatch"));
    assert.deepEqual(notified, [`effect-${id}`]);
  }
  notified.length = 0;
});

it("contrat de l'endpoint : 422 → échec sans effet ; 502 ou délai dépassé après le départ → incertaine, réconciliée, jamais rejouée", async () => {
  for (const [reply, effect, st, code] of [[{ status: 422, headers: {} }, "refusee", "echec_sans_effet", "refus_service"],
    [{ status: 502, headers: {} }, "executee", "reconciliee_presente", null], ["jette", "executee", "reconciliee_presente", null]] as const) {
    const id = await approved();
    gh.reply = reply;
    await w.tick();
    await w.tick();
    assert.deepEqual([state(id).effect, state(id).state, state(id).code, gh.posts], [effect, st, code, 1]);
  }
});

it("T-HALT-1 et T-DUO-3 : halt, gate coupée, époque, révocation, échéance ou bail repris pendant chaque lecture → zéro POST", async () => {
  const cases: Array<[string, () => void, () => void]> = [
    ["halt", () => setSetting("autonomy.halt", "1"), () => setSetting("autonomy.halt", "0")],
    ["gate", () => setSetting("broker.kind.github.pr_comment.enabled", "0"), () => setSetting("broker.kind.github.pr_comment.enabled", "1")],
    ["epoque", () => { ep.bumpRevocationEpoch(); }, () => {}], ["revocation", () => {}, () => {}],
    ["expiree", () => { clock += 16 * 60_000; }, () => {}],
    ["bail", () => { db.prepare("UPDATE broker_executions SET worker_id = 'w2', lease_gen = lease_gen + 1 WHERE state = 'reservee'").run(); }, () => {}]];
  for (const [name, apply, undo] of cases) {
    for (let k = 0; k < 6; k++) { // /user, dépôt, PR, commentaires, puis relecture finale du dépôt et de la PR
      const id = await approved();
      let seen = 0;
      gh.hook = (r) => { if (r.method === "GET" && seen++ === k) name === "revocation" ? b.revokeEffect(id, "halt") : apply(); };
      await w.tick();
      undo();
      const expected = { halt: ["refusee", "halt"], gate: ["refusee", "gate"], epoque: ["refusee", "epoque"], revocation: ["refusee", "halt"],
        expiree: ["reservee", null], bail: ["reservee", null] }[name]; // bail perdu : laissée au worker qui l'a reprise
      assert.deepEqual([state(id).state, state(id).code, gh.posts], [...expected!, 0], `${name} pendant la lecture ${k}`);
    }
  }
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE kind = 'broker.execution.refused' AND payload_json LIKE '%bail_perdu%'").get());
});

it("feu vert borné à 2 s après la dernière lecture (verrou tenu par un autre processus) ; T-TOCTOU-9 : incident, alerte, audit", async () => {
  let id = await approved();
  const start = Date.now(), base = clock;
  b._setBrokerDepsForTest({ now: () => new Date(base + Date.now() - start) }); // heure réelle : le feu vert attend le verrou
  gh.hook = async (r) => { // pendant la dernière lecture, un autre processus prend le verrou d'écriture pour 2,3 s
    if (!r.path.includes("/comments?")) return;
    gh.hook = () => {};
    const holder = spawn(process.execPath, ["-e", `const d = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(process.env.BOBY_DB_PATH)});
      d.exec("BEGIN IMMEDIATE"); process.stdout.write("1"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2300); d.exec("COMMIT");`]);
    await new Promise((r) => holder.stdout.once("data", r));
  };
  await w.tick();
  clock = base + Date.now() - start;
  b._setBrokerDepsForTest({ now: () => new Date(clock) });
  assert.deepEqual([state(id).state, gh.posts], ["reservee", 0]);
  await w.tick();
  assert.deepEqual([state(id).state, gh.posts], ["confirmee", 1]);
  id = await approved();
  gh.hook = (r) => { if (r.method === "POST") gh.head = "c".repeat(40); }; // un collaborateur pousse pendant l'envoi
  await w.tick();
  assert.deepEqual([state(id).effect, state(id).post, gh.posts], ["executee", "divergence", 1]);
  assert.ok(audits(id).includes("broker.execution.post_check_mismatch"));
  assert.deepEqual(notified, [`effect-${id}`]);
});
