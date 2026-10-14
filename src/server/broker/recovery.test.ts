// Spec 025 PR 6b : reprise sans nouvel appel, sur des workers enfants réels (SIGKILL, SIGSTOP) et un faux GitHub partagé par
// fichier ; T-CRASH-B1 à B6, T-DUO-2 et 3, T-HALT-2 et 4, T-REST-1 et 2, « Refaire ». Aucun appel ni jeton réel.
import { strict as assert } from "node:assert";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";

const tmp = mkdtempSync(join(tmpdir(), "boby-broker-recovery-")), file = join(tmp, "github.json");
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite") });
const { db, setSetting } = await import("../db.ts");
const { setSecret } = await import("../keychain.ts");
const ep = await import("./epochs.ts");
const b = await import("./broker.ts");
const w = await import("./worker.ts");
const { credential, fileGithub } = await import("./test_worker_child.ts");

let clock = Date.parse("2026-10-14T10:00:00.000Z");
let parentHook: (r: { method: string; path: string }, after: boolean) => void = () => {};
let afterRead: (r: { method: string; path: string }) => Promise<void> = async () => {}; // après la lecture, avant sa réponse
const github = fileGithub(file, (r, after) => parentHook(r, after));
const transport: typeof github = async (r) => { const res = await github(r); await afterRead(r); return res; };
b._setBrokerDepsForTest({ now: () => new Date(clock), masterKey: () => Buffer.alloc(32, 7), read: { get: (path) => transport({ token: "tr", method: "GET", path }) },
  account: () => ({ provider: "github", github_user_id: 42, login: "sami", credential_id: "cred_w", credential_version: 1 }) });
// Table des processus : vérifiée par gh_runner.test.ts ; ici, les faux `gh` des autres fichiers lancés en parallèle ne comptent pas.
let orphan = false; // `gh` d'écriture orphelin simulé
w.setWorkerDeps({ credential, transport, notify: () => {}, writeRunning: () => orphan });
ep.ensureInstanceId();
for (const key of ["broker.enabled", "broker.kind.github.pr_comment.enabled"]) setSetting(key, "1");

let n = 0;
const hash = (id: string) => (db.prepare("SELECT envelope_hash AS h FROM broker_effects WHERE id = ?").get(id) as { h: string }).h;
const decide = (effect_id: string) => b.decideEffect({ effect_id, approver: { user_id: "u1", session_id_hash: "s", channel: "web" },
  decision: "approve", shown_envelope_hash: hash(effect_id), render_version: 1 });
async function approved(): Promise<string> {
  writeFileSync(file, JSON.stringify({ now: clock, comments: [] }));
  const { effect_id } = await b.proposeEffect({ kind: "bot", user_id: "u1", bot_id: "b1", run_id: "r1", simulation: false, guard_level: "healthy" },
    { kind: "github.pr_comment", payload: { repo: "o/r", pr_number: 221, body: `Note ${++n}` } });
  decide(effect_id);
  return effect_id;
}
const posts = () => (JSON.parse(readFileSync(file, "utf8")) as { comments: unknown[] }).comments.length;
const effect = (id: string) => (db.prepare("SELECT status, status_reason FROM broker_effects WHERE id = ?").get(id) as { status: string }).status;
const execution = (id: string) => (db.prepare("SELECT state FROM broker_executions WHERE effect_id = ? ORDER BY reserved_at LIMIT 1").get(id) as { state: string }).state;
const children: Array<ReturnType<typeof spawn>> = [];
after(() => { for (const c of children) c.kill("SIGKILL"); }); // un test en échec ne laisse aucun enfant suspendu
const child = (stop: string) => track(spawn(process.execPath, [join(import.meta.dirname, "./test_worker_child.ts")],
  { env: { ...process.env, BROKER_CHILD: JSON.stringify({ file, stop, clock }) }, stdio: "inherit" }));
function track<C extends ReturnType<typeof spawn>>(c: C): C { children.push(c); return c; }
const exited = (c: ReturnType<typeof child>) => new Promise((r) => c.on("exit", (code, signal) => r(signal ?? code)));
const checked = (id: string) => (db.prepare("SELECT json_extract(post_check_json, '$.result') AS r FROM broker_executions WHERE effect_id = ? ORDER BY seq DESC LIMIT 1")
  .get(id) as { r: string | null }).r;
const refusal = (code: string) => (e: unknown) => e instanceof b.BrokerRefusal && e.code === code;

it("T-CRASH : worker tué à chaque point, reprise sans nouvel appel, « Refaire » par un nouvel accord bloqué 150 s, un POST au plus", async () => {
  const expected: Record<string, [string, string, number]> = { lecture: ["echec_sans_effet", "a_trancher", 0],
    avant_post: ["reconciliee_absente", "a_trancher", 0], apres_post: ["reconciliee_presente", "executee", 1],
    avant_b5a: ["reconciliee_presente", "executee", 1], apres_b5a: ["confirmee", "executee", 1] };
  for (const [stop, want] of Object.entries(expected)) {
    const id = await approved();
    assert.equal(await exited(child(stop)), "SIGKILL", stop);
    await w.tick(); // tout de suite : bail et appel encore vivants, rien n'est repris
    assert.equal(effect(id), "en_execution", stop);
    clock += 61_000;
    await w.tick(); // bail échu : seule la réservation sans appel est reprise
    if (stop === "lecture") assert.throws(() => decide(id), refusal("conflit")); // l'ancienne tentative date de 61 s
    clock += 90_000;
    await w.tick(); // 151 s : l'appel parti ne peut plus aboutir, résultat lu chez GitHub ou dans la réponse conservée
    assert.deepEqual([execution(id), effect(id), posts()], want, stop);
    if (want[1] !== "a_trancher") continue;
    decide(id);
    await w.tick();
    assert.deepEqual([effect(id), posts()], ["executee", 1], stop);
  }
});

it("T-DUO-2 : deux processus réels sur la même base → une exécution, un POST", async () => {
  const id = await approved();
  await Promise.all([exited(child("aucun")), exited(child("aucun"))]);
  const runs = (db.prepare("SELECT COUNT(*) AS c FROM broker_executions WHERE effect_id = ?").get(id) as { c: number }).c;
  assert.deepEqual([effect(id), runs, posts()], ["executee", 1, 1]);
});

it("T-DUO-3 et T-HALT-4 : worker suspendu après ses lectures, bail repris ou halt posé ailleurs (sans hook) → zéro POST", async () => {
  for (const scenario of ["bail", "halt"]) {
    const id = await approved();
    rmSync(`${file}.pause`, { force: true });
    const c = child("pause"), done = exited(c);
    while (!existsSync(`${file}.pause`)) await new Promise((r) => setTimeout(r, 10));
    if (scenario === "bail") { clock += 61_000; await w.tick(); } else setSetting("autonomy.halt", "1");
    c.kill("SIGCONT");
    assert.equal(await done, 0);
    setSetting("autonomy.halt", "0");
    assert.deepEqual([execution(id), posts()], [scenario === "bail" ? "echec_sans_effet" : "refusee", 0], scenario);
  }
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE kind = 'broker.execution.refused' AND payload_json LIKE '%bail_perdu%'").get());
});

it("T-HALT-2 : halt constaté au tic → époque de révocation ; sa levée ne ressuscite aucun accord", async () => {
  const id = await approved();
  setSetting("autonomy.halt", "1");
  await w.tick();
  setSetting("autonomy.halt", "0");
  await w.tick();
  assert.deepEqual([effect(id), posts()], ["revoquee", 0]);
});

it("T-REST-1 et 2 : commentaire publié, supprimé, base restaurée ; crash entre compteur et transaction → aucun accord antérieur exécuté", async () => {
  const id = await approved();
  await w.tick();
  assert.equal(posts(), 1);
  writeFileSync(file, JSON.stringify({ now: clock, comments: [] })); // commentaire supprimé, puis sauvegarde antérieure restaurée :
  db.prepare("DELETE FROM broker_executions WHERE effect_id = ?").run(id);
  db.prepare("UPDATE broker_authorizations SET status = 'active', consumed_at = NULL WHERE effect_id = ?").run(id);
  db.prepare("UPDATE broker_effects SET status = 'approuvee' WHERE id = ?").run(id);
  const epoch = ep.readRestoreEpoch();
  await w.tick();
  assert.deepEqual([effect(id), posts(), ep.readRestoreEpoch()], ["revoquee", 0, epoch + 1]);
  assert.ok(db.prepare("SELECT 1 FROM audit_events WHERE kind = 'broker.restore_detected'").get());
  const before = await approved();
  ep.nextBrokerSeq(); // crash entre l'incrément du coffre et la transaction de réservation
  await w.tick();
  assert.deepEqual([effect(before), posts()], ["revoquee", 0]); // au pire un nouvel accord demandé
  const after = await approved();
  await w.tick();
  assert.deepEqual([effect(after), posts()], ["executee", 1]);
  setSecret("broker.seq", "0"); // coffre remis à zéro : constaté, puis le coffre remonte au niveau de la base
  await w.tick();
  const last = await approved();
  await w.tick();
  assert.deepEqual([effect(last), posts(), ep.readBrokerSeq(), ep.readRestoreEpoch()], ["executee", 1, ep.maxExecutionSeq(), epoch + 3]);
});

const paused = async (stop: string) => {
  rmSync(`${file}.pause`, { force: true });
  const c = child(stop), done = exited(c);
  while (!existsSync(`${file}.pause`)) await new Promise((r) => setTimeout(r, 10));
  return { c, done };
};

it("constat Codex P1 : « Refaire » refusé tant que l'ancien worker peut encore envoyer (suspendu, bail repris)", async () => {
  const id = await approved();
  const { c, done } = await paused("pause");
  clock += 61_000;
  await w.tick(); // bail échu : réservation reprise, effet à trancher
  assert.deepEqual([execution(id), effect(id)], ["echec_sans_effet", "a_trancher"]);
  clock += 90_000;
  assert.throws(() => decide(id), refusal("conflit")); // 151 s, mais l'ancien worker vit encore
  c.kill("SIGCONT");
  assert.equal(await done, 0);
  decide(id); // processus disparu : « Refaire » permis
  await w.tick();
  assert.deepEqual([effect(id), posts()], ["executee", 1]);
});

it("constat Codex P2 : absence jamais figée tant qu'un envoi peut aboutir ; succès tardif réconcilié, contrôle après envoi repris", async () => {
  const id = await approved();
  const { c, done } = await paused("pause_post");
  clock += 151_000;
  await w.tick(); // appel parti sans issue : incertaine ; absence constatée mais l'ancien worker vit, rien de figé
  assert.deepEqual([execution(id), effect(id)], ["incertaine", "incertaine"]);
  assert.throws(() => decide(id), refusal("conflit"));
  c.kill("SIGCONT");
  assert.equal(await done, 0); // son POST est parti, sa réponse n'est plus enregistrable
  await w.tick();
  assert.deepEqual([execution(id), effect(id), posts(), checked(id)], ["reconciliee_presente", "executee", 1, "conforme"]);
});

it("constat Codex P2 : worker tué après B5a → succès confirmé à la reprise et contrôle après envoi effectué", async () => {
  const id = await approved();
  assert.equal(await exited(child("apres_b5a")), "SIGKILL");
  clock += 151_000;
  await w.tick();
  assert.deepEqual([execution(id), effect(id), posts(), checked(id)], ["confirmee", "executee", 1, "conforme"]);
});

it("constat Codex P1 : halt constaté par un autre processus alors que l'accord est déjà réservé → époque, rien ne part après sa levée", async () => {
  const id = await approved();
  const { c, done } = await paused("pause");
  const epoch = ep.readRevocationEpoch();
  setSetting("autonomy.halt", "1");
  await w.tick();
  setSetting("autonomy.halt", "0");
  c.kill("SIGCONT");
  assert.equal(await done, 0);
  assert.deepEqual([execution(id), posts(), ep.readRevocationEpoch()], ["refusee", 0, epoch + 1]);
});

it("constat Codex P2 : après un rembobinage, une ancienne tentative ne touche plus l'effet relancé par « Refaire »", async () => {
  const id = await approved();
  assert.equal(await exited(child("lecture")), "SIGKILL"); // ancienne exécution réservée, bail vivant
  ep.nextBrokerSeq(); // écart de compteur : rembobinage constaté au passage suivant
  await w.tick();
  assert.equal(effect(id), "a_trancher");
  clock += 151_000;
  decide(id);
  let failed = false;
  parentHook = (r) => { if (!failed && r.path === "/user") { failed = true; throw new Error("réseau"); } };
  await w.tick(); // nouvelle tentative réservée, première lecture impossible
  parentHook = () => {};
  await w.tick(); // l'ancienne réservation, au bail échu, ne remet pas l'effet à trancher
  assert.deepEqual([effect(id), posts()], ["executee", 1]);
});

it("constat Codex P2 : rembobinage → anciennes réservations closes ; la révocation de la tentative relancée aboutit", async () => {
  const id = await approved();
  assert.equal(await exited(child("lecture")), "SIGKILL"); // ancienne exécution réservée
  ep.nextBrokerSeq();
  await w.tick(); // rembobinage constaté
  assert.deepEqual([execution(id), effect(id)], ["refusee", "a_trancher"]);
  clock += 151_000;
  decide(id);
  parentHook = (r) => { if (r.path === "/user") throw new Error("réseau"); };
  await w.tick(); // nouvelle tentative réservée, lecture impossible
  b.revokeEffect(id, "halt");
  parentHook = () => {};
  await w.tick();
  assert.deepEqual([effect(id), posts()], ["revoquee", 0]);
});

it("constat Codex P2 : contrôle après envoi jamais figé tant qu'un gh d'écriture orphelin peut encore aboutir", async () => {
  const id = await approved();
  assert.equal(await exited(child("avant_post")), "SIGKILL");
  orphan = true;
  clock += 151_000;
  await w.tick();
  assert.deepEqual([execution(id), effect(id), checked(id)], ["incertaine", "incertaine", null]);
  orphan = false;
});

it("constat Codex P2 : contrôle après envoi aussi après une absence réconciliée (POST accepté puis commentaire supprimé)", async () => {
  const id = await approved();
  assert.equal(await exited(child("apres_post")), "SIGKILL");
  writeFileSync(file, JSON.stringify({ now: clock, comments: [] })); // commentaire supprimé avant la reprise
  clock += 151_000;
  await w.tick();
  assert.deepEqual([execution(id), effect(id), checked(id)], ["reconciliee_absente", "a_trancher", "conforme"]);
});

it("constat Codex P2 : pid d'un ancien worker réutilisé par ce processus → incarnation distincte, reprise et « Refaire » possibles", async () => {
  const id = await approved();
  const auth = (db.prepare("SELECT id FROM broker_authorizations WHERE effect_id = ? AND status = 'active'").get(id) as { id: string }).id;
  assert.ok(b.reserveExecution(auth, `wkr_${process.pid}_Thu-Jan-1-00:00:00-1970_0123456789abcdef`)); // ancien serveur, même pid
  clock += 61_000;
  await w.tick();
  assert.deepEqual([execution(id), effect(id)], ["echec_sans_effet", "a_trancher"]);
  clock += 90_000;
  decide(id);
  await w.tick();
  assert.deepEqual([effect(id), posts()], ["executee", 1]);
});

it("constat Codex P2 : arrêt établi avant la lecture d'absence ; un succès tardif pendant cette lecture n'est jamais figé absent", async () => {
  const id = await approved();
  const { c, done } = await paused("pause_post");
  clock += 151_000;
  afterRead = async (r) => { if (r.path.includes("/comments?")) { afterRead = async () => {}; c.kill("SIGCONT"); await done; } };
  await w.tick(); // absence lue, puis l'ancien worker publie et s'arrête avant la conclusion
  afterRead = async () => {};
  await w.tick();
  assert.deepEqual([execution(id), effect(id), posts()], ["reconciliee_presente", "executee", 1]);
});

it("constat Codex P2 : rembobinage après un crash post-B5a → contrôle après envoi repris, effet laissé à trancher", async () => {
  const id = await approved();
  assert.equal(await exited(child("apres_b5a")), "SIGKILL");
  ep.nextBrokerSeq();
  clock += 151_000;
  await w.tick();
  assert.deepEqual([execution(id), effect(id), checked(id)], ["reponse_recue", "a_trancher", "conforme"]);
});
