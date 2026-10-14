// Spec 025 PR 7a : outils de proposition du courtier (§5.1) par la gateway ; contexte d'origine posé par le serveur (§5.2),
// jamais lu des arguments ; T-PROV-1 à 3 ; gate OFF. Faux GitHub en lecture, aucun appel ni jeton réel.
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";

const tmp = mkdtempSync(join(tmpdir(), "boby-gateway-broker-"));
Object.assign(process.env, { BOBY_KEYCHAIN_FILE: join(tmp, "vault.json"), BOBY_DB_PATH: join(tmp, "t.sqlite") });
const { createConversation, db, setSetting } = await import("../../db.ts");
const { bootstrapServerPolicy } = await import("./bootstrap.ts");
const { callTool, listKnownServers, setServerStateForConv } = await import("./gateway.ts");
const b = await import("../../broker/broker.ts");
const { ensureInstanceId } = await import("../../broker/epochs.ts");

const ok = (body: unknown) => ({ status: 200, headers: {}, body: body as never });
b._setBrokerDepsForTest({ masterKey: () => Buffer.alloc(32, 7),
  account: () => ({ provider: "github", github_user_id: 42, login: "sami", credential_id: "cred_w", credential_version: 1 }),
  read: { get: async (path) => (path === "/repos/o/r" ? ok({ id: 9, full_name: "o/r", visibility: "private" })
    : ok({ node_id: "PR_n1", number: 221, state: "open", locked: false, merged: false, head: { sha: "a".repeat(40) }, base: { ref: "main" } })) } });
ensureInstanceId();
const conv = createConversation("c", "direct", null).id;
setServerStateForConv(conv, "broker", { enabled: true, grantedScopes: [] });
type Origin = NonNullable<Parameters<typeof callTool>[0]["origin"]>;
const chat: Origin = { kind: "chat", user_id: "bibi", conversation_id: conv, simulation: false, guard_level: "healthy" };
const propose = (body: string, origin: Origin | null = chat, extra: object = {}) => callTool({ server: "broker",
  tool: "broker.propose_pr_comment", args: { repo: "o/r", pr_number: 221, body, ...extra }, conversationId: conv, origin: origin ?? undefined });
const status = (effect_id: unknown, origin: Origin = chat) =>
  callTool({ server: "broker", tool: "broker.effect_status", args: { effect_id }, conversationId: conv, origin });
const field = (id: string, column: string) => (db.prepare(`SELECT ${column} AS v FROM broker_effects WHERE id = ?`).get(id) as { v: unknown }).v;

it("serveur connu, sans confirmation ; capacité effect_proposal ; gate OFF → appel refusé, rien de proposé", async () => {
  assert.ok(listKnownServers().includes("broker"));
  assert.deepEqual([bootstrapServerPolicy("broker").requiresConfirm, bootstrapServerPolicy("broker").extraCapabilities], [false, ["effect_proposal"]]);
  const r = await propose("Le lint échoue.");
  assert.deepEqual([r.status, r.body.ok], [502, false]);
  for (const key of ["broker.enabled", "broker.kind.github.pr_comment.enabled"]) setSetting(key, "1");
});

it("proposition : identifiant, statut et message statique seulement ; contexte absent ou fourni par le modèle → refus", async () => {
  const r = await propose("Le lint échoue sur main.");
  const data = r.body.data as Record<string, string>;
  assert.deepEqual([r.status, Object.keys(data).sort(), data.status], [200, ["effect_id", "message", "status"], "proposee"]);
  assert.equal(data.message, "Proposition déposée dans À valider. Rien n'est envoyé sans accord.");
  assert.deepEqual(JSON.parse(field(data.effect_id, "origin_json") as string), { kind: "chat", user_id: "bibi", conversation_id: conv, guard_level: "healthy" });
  for (const forged of [await propose("forgé", null), await propose("forgé", null, { origin: chat })]) assert.equal(forged.body.error, "contexte");
  assert.equal((await propose("<b>gras</b>")).body.error, "texte_refuse"); // sans détail exploitable (§7.3)
});

it("T-PROV-1 et 2 : contexte de simulation → jamais approuvable ; palier constrained ou stopped → refusé", async () => {
  const sim = (await propose("Simulation", { ...chat, simulation: true })).body.data as { effect_id: string };
  assert.equal(field(sim.effect_id, "simulation"), 1);
  assert.throws(() => b.decideEffect({ effect_id: sim.effect_id, approver: { user_id: "bibi", session_id_hash: "s", channel: "web" }, decision: "approve",
    shown_envelope_hash: field(sim.effect_id, "envelope_hash") as string, render_version: 1 }), (e) => e instanceof b.BrokerRefusal && e.code === "simulation");
  for (const guard_level of ["constrained", "stopped"] as const) assert.equal((await propose("Palier", { ...chat, guard_level })).body.error, "contexte");
});

it("effect_status : même utilisateur et même conversation seulement, sinon introuvable", async () => {
  const { effect_id } = (await propose("Statut ?")).body.data as { effect_id: string };
  assert.deepEqual((await status(effect_id)).body.data, { status: "proposee", status_reason: null });
  for (const r of [await status(effect_id, { ...chat, conversation_id: "autre" }), await status(effect_id, { ...chat, user_id: "autre" }),
    await status(effect_id, { kind: "bot", user_id: "bibi", bot_id: "b1", run_id: "r1", simulation: false, guard_level: "healthy" }),
    await status("eff_inconnu"), await status(42)]) assert.equal(r.body.error, "introuvable");
});

it("constat Codex P2 : même proposition depuis une autre conversation → conflit explicite, jamais l'identifiant d'une autre origine", async () => {
  const { effect_id } = (await propose("Doublon inter-conversations")).body.data as { effect_id: string };
  const other: Origin = { ...chat, conversation_id: createConversation("c2", "direct", null).id };
  const again = await propose("Doublon inter-conversations", other);
  assert.deepEqual([again.body.ok, again.body.error, again.body.data], [false, "conflit", undefined]);
  assert.deepEqual((await propose("Doublon inter-conversations")).body.data, { effect_id, status: "proposee",
    message: "Proposition déposée dans À valider. Rien n'est envoyé sans accord." }); // même conversation : même effet
  assert.deepEqual((await status(effect_id)).body.data, { status: "proposee", status_reason: null });
});

it("constat Codex P2 : propose_ci_rerun atteint le type github.ci_rerun_failed (gate du type lue), jamais « introuvable »", async () => {
  setSetting("broker.kind.github.ci_rerun_failed.enabled", "0");
  const r = await callTool({ server: "broker", tool: "broker.propose_ci_rerun", args: { repo: "o/r", run_id: 77 }, conversationId: conv, origin: chat });
  assert.deepEqual([r.body.ok, r.body.error], [false, "gate"]);
});
