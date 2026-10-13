// Spec 025 PR 4 : type `github.pr_comment` (§8.1) sur un faux GitHub en lecture ; T-TOCTOU-1 à 5, présence, contrat.
import { strict as assert } from "node:assert";
import { it } from "node:test";
import type { JsonValue } from "../../continuity/canonical.ts";
import { GITHUB_PR_COMMENT as K } from "./github_pr_comment.ts";
import type { TransportResponse } from "./types.ts";

const SHA = "a".repeat(40);
const repo = (over: object = {}) => ({ id: 9, full_name: "o/r", visibility: "private", ...over });
const pull = (over: object = {}) => ({ node_id: "PR_n1", number: 221, state: "open", locked: false, merged: false,
  head: { sha: SHA }, base: { ref: "main" }, ...over });
const comment = (id: number, user: number, body = "Bonjour", created_at = "2026-10-14T10:00:00Z") =>
  ({ id, node_id: `IC_${id}`, html_url: `https://github.com/c/${id}`, user: { id: user }, body, created_at });
const ok = (body: JsonValue): TransportResponse => ({ status: 200, headers: {}, body });
function gh(routes: { repo?: TransportResponse; pull?: TransportResponse; pages?: TransportResponse[] } = {}) {
  const calls: string[] = [];
  const read = { get: async (path: string): Promise<TransportResponse> => {
    calls.push(path);
    if (path === "/repos/o/r") return routes.repo ?? ok(repo());
    if (path === "/repos/o/r/pulls/221") return routes.pull ?? ok(pull());
    const page = /&page=(\d+)$/.exec(path);
    if (page) return routes.pages?.[Number(page[1]) - 1] ?? ok([]);
    throw new Error(`chemin inattendu ${path}`);
  } };
  return { read, calls };
}
const p = K.parsePayload({ repo: "o/r", pr_number: 221, body: "Bonjour" });
const at = { since: "2026-10-14T10:00:00.123Z", actor_id: 42 };

it("charge stricte ; cible résolue et figée ; PR fermée, fusionnée, verrouillée ou introuvable refusée à la proposition", async () => {
  for (const raw of [{ ...p, x: 1 }, { ...p, repo: "o/r/x" }, { ...p, repo: "-o r/x" }, { ...p, pr_number: 0 }, { ...p, pr_number: 1_000_001 },
    { ...p, pr_number: "221" }, { ...p, body: "" }, { repo: "o/r", pr_number: 221 }, null, []]) assert.throws(() => K.parsePayload(raw));
  const t = await K.resolveTarget(p, gh().read);
  assert.deepEqual(K.frozenTarget(t), { repo_id: 9, full_name: "o/r", visibility: "private", pr_node_id: "PR_n1", pr_number: 221,
    state: "open", locked: false, head_sha: SHA, base_ref: "main" });
  for (const over of [{ state: "closed" }, { merged: true }, { locked: true }]) await assert.rejects(K.resolveTarget(p, gh({ pull: ok(pull(over)) }).read));
  await assert.rejects(K.resolveTarget(p, gh({ repo: { status: 404, headers: {} } }).read));
  assert.equal(new Set([K.dedupKey(p, t), K.dedupKey({ ...p, body: "Bonjour!" }, t), K.dedupKey(p, { ...t, head_sha: "b".repeat(40) })]).size, 3);
});

it("T-TOCTOU-1 à 5 : nouveau head_sha, PR fermée ou fusionnée, dépôt renommé ou transféré, passé public → cible_modifiee", async () => {
  const t = await K.resolveTarget(p, gh().read);
  assert.deepEqual([await K.revalidate(p, t, gh().read, at), await K.postCheck(p, t, gh().read)], ["compatible", "conforme"]);
  for (const routes of [{ pull: ok(pull({ head: { sha: "b".repeat(40) } })) }, { pull: ok(pull({ state: "closed" })) },
    { pull: ok(pull({ state: "closed", merged: true })) }, { pull: ok(pull({ locked: true })) }, { pull: ok(pull({ base: { ref: "dev" } })) },
    { pull: ok(pull({ node_id: "PR_autre" })) }, { repo: ok(repo({ full_name: "o/r2" })) }, { repo: ok(repo({ full_name: "x/r" })) },
    { repo: ok(repo({ id: 10 })) }, { repo: ok(repo({ visibility: "public" })) }, { repo: { status: 404, headers: {} } }]) {
    assert.equal(await K.revalidate(p, t, gh(routes).read, at), "cible_modifiee", JSON.stringify(routes));
    assert.equal(await K.postCheck(p, t, gh(routes).read), "divergence"); // contrôle après envoi : relecture de la PR
  }
  for (const routes of [{ repo: { status: 502, headers: {} } }, { pull: ok({ node_id: "PR_n1" }) }, { pages: [{ status: 500, headers: {} }] }]) {
    assert.equal(await K.revalidate(p, t, gh(routes).read, at), "inconnu");
  }
  assert.deepEqual([await K.revalidate(p, t, { get: () => Promise.reject(new Error("réseau")) }, at),
    await K.postCheck(p, t, gh({ repo: { status: 502, headers: {} } }).read)], ["inconnu", "inconnu"]);
});

it("effet déjà observé : commentaire identique du même auteur, même après un nouveau commit ; un autre auteur ne compte pas", async () => {
  const t = await K.resolveTarget(p, gh().read);
  const g = gh({ pages: [ok([comment(1, 7), comment(2, 42, "Autre"), comment(4, 42, "Bonjour", "2026-10-01T00:00:00Z")])] }); // ancien, modifié depuis
  assert.equal(await K.revalidate(p, t, g.read, at), "compatible");
  assert.ok(g.calls.includes("/repos/o/r/issues/221/comments?since=2026-10-14T10:00:00Z&per_page=100&page=1"));
  const moved = gh({ pull: ok(pull({ head: { sha: "c".repeat(40) } })), pages: [ok([comment(3, 42)])] });
  assert.equal(await K.revalidate(p, t, moved.read, at), "effet_deja_observe");
  for (const path of [...g.calls, ...moved.calls]) assert.ok(K.reads.some((re) => re.test(path)), path);
});

it("présence sans marqueur : preuve par l'identifiant reçu, indice sinon, absence après la liste complète, inconnu si illisible", async () => {
  const t = await K.resolveTarget(p, gh().read), full = ok(Array.from({ length: 100 }, (_, i) => comment(100 + i, 7)));
  assert.deepEqual(await K.presence(p, t, { ...at, ref: { comment_id: 5 } }, gh({ pages: [full, ok([comment(5, 42)])] }).read),
    { kind: "present_avec_preuve", attribution: "notre_tentative", ref: { comment_id: 5, node_id: "IC_5", html_url: "https://github.com/c/5" } });
  assert.equal((await K.presence(p, t, at, gh({ pages: [ok([comment(5, 42)])] }).read) as { attribution: string }).attribution, "indice");
  assert.deepEqual(await K.presence(p, t, at, gh({ pages: [full, ok([])] }).read), { kind: "absence_observee" });
  assert.deepEqual(await K.presence(p, t, at, gh({ pages: [full, { status: 502, headers: {} }] }).read), { kind: "inconnu" });
  const seen = ok([comment(5, 42), ...Array.from({ length: 99 }, (_, i) => comment(100 + i, 7))]); // indice lu, puis page illisible
  for (const next of [{ status: 502, headers: {} }, ok([{}])]) {
    assert.equal((await K.presence(p, t, at, gh({ pages: [seen, next] }).read) as { attribution: string }).attribution, "indice");
  }
  for (const bad of [{}, null, { ...comment(5, 42), created_at: "bad" }, { ...comment(5, 42), user: null }, { ...comment(5, 7), body: 1 }]) {
    assert.deepEqual(await K.presence(p, t, at, gh({ pages: [ok([bad])] }).read), { kind: "inconnu" }); // illisible ≠ absent
  }
  assert.deepEqual(await K.presence(p, t, at, gh({ pages: Array(10).fill(full) }).read), { kind: "inconnu" }); // liste non bornée
});

it("exécution : un seul POST sur le gabarit déclaré ; contrat 201 + id = succès, 422 = refus certain, le reste incertain", async () => {
  const t = await K.resolveTarget(p, gh().read), posts: Array<[string, JsonValue]> = [];
  await K.execute(p, t, { post: async (path, body) => { posts.push([path, body]); return { status: 201, headers: {}, body: { id: 1 } }; } });
  assert.deepEqual([posts, K.write.test(posts[0][0])], [[["/repos/o/r/issues/221/comments", { body: "Bonjour" }]], true]);
  const r = (status: number, body?: JsonValue): TransportResponse => ({ status, headers: {}, ...(body === undefined ? {} : { body }) });
  assert.deepEqual([r(201, { id: 5 }), r(201), r(201, { id: "5" }), r(422, {}), r(403), r(404), r(410), r(500), r(200, { id: 5 })].map((x) => K.interpret(x)),
    ["succes", "incertain", "incertain", "refus_certain", "incertain", "incertain", "incertain", "incertain", "incertain"]);
});

it("aperçu : texte brut intégral, dépôt public signalé, domaine réel des liens et destinataires listés", async () => {
  const body = "Voir [github.com](https://evil.example/x) cc @bibi\n" + "x".repeat(8_000 - 52), q = K.parsePayload({ ...p, body });
  const t = await K.resolveTarget(q, gh({ repo: ok(repo({ visibility: "public" })) }).read);
  const view = K.preview(q, t) as Record<string, any>;
  assert.deepEqual([view.texte, view.public, view.combien], [body, true, `1 commentaire, ${[...body].length} caractères`]);
  assert.deepEqual([view.alertes.map((a: any) => a.detail ?? a.code).sort(), view.notifies], [["@bibi", "PUBLIC : lisible par tous",
    "evil.example", "evil.example (texte : github.com)", "long"], ["auteur de la PR", "abonnés de la PR", "@bibi"]]);
  assert.deepEqual(K.textChecks(K.parsePayload({ ...p, body: "/deploy" }), t).map((f) => f.code), ["commande_bot"]);
});
