import { strict as assert } from "node:assert";
import { test } from "node:test";
import { autoLogin, rotateIfDue, type LoginDeps } from "./local-login.ts";

function deps(over: Partial<LoginDeps> & { statuses?: number[]; tokens?: (string | null)[] }): LoginDeps & { posted: string[] } {
  const posted: string[] = [];
  const statuses = [...(over.statuses ?? [200])];
  const tokens = [...(over.tokens ?? ["jeton"])];
  return {
    posted,
    readToken: over.readToken ?? (async () => (tokens.length > 1 ? tokens.shift()! : tokens[0] ?? null)),
    whoami: over.whoami ?? (async () => ({ authenticated: false, ageDays: null })),
    login: over.login ?? (async (t) => (posted.push(t), statuses.length > 1 ? statuses.shift()! : statuses[0]!)),
    sleep: async () => {},
  };
}

test("jeton lu puis session ouverte", async () => {
  const d = deps({});
  assert.deepEqual(await autoLogin(d), { ok: true, already: false });
  assert.deepEqual(d.posted, ["jeton"]);
});

test("session déjà ouverte : le jeton n'est même pas lu", async () => {
  let read = 0;
  const d = deps({ whoami: async () => ({ authenticated: true, ageDays: 1 }), readToken: async () => (read++, "x") });
  assert.deepEqual(await autoLogin(d), { ok: true, already: true });
  assert.equal(read, 0);
});

test("jeton pas encore créé : réessaie puis réussit", async () => {
  const d = deps({ tokens: [null, null, "jeton"] });
  assert.deepEqual(await autoLogin(d), { ok: true, already: false });
});

test("jeton toujours absent : échec avec motif", async () => {
  const r = await autoLogin(deps({ tokens: [null] }));
  assert.deepEqual(r, { ok: false, reason: "jeton absent", refused: false });
});

test("jeton refusé : une seule tentative (pas de verrouillage), motif clair, jeton absent du motif", async () => {
  const d = deps({ statuses: [401] });
  const r = await autoLogin(d);
  assert.deepEqual(r, { ok: false, reason: "jeton refusé ou expiré", refused: true });
  assert.equal(d.posted.length, 1);
  assert.ok(!JSON.stringify(r).includes("jeton\""));
});

test("serveur injoignable : réessaie", async () => {
  const d = deps({ statuses: [0, 0, 200] });
  assert.deepEqual(await autoLogin(d), { ok: true, already: false });
  assert.equal(d.posted.length, 3);
});

const who = (ageDays: number | null, authenticated = true) => async () => ({ authenticated, ageDays });

test("rotation : pas avant 20 jours, ni sans session, ni sans âge connu", async () => {
  for (const w of [who(5), who(25, false), who(null)]) {
    let rotated = 0;
    assert.deepEqual(await rotateIfDue({ whoami: w, rotate: async () => (rotated++, "n"), save: async () => true }), { kind: "non" });
    assert.equal(rotated, 0);
  }
});

test("rotation due : le nouveau jeton est gardé", async () => {
  const saved: string[] = [];
  const r = await rotateIfDue({ whoami: who(21), rotate: async () => "nouveau", save: async (t) => (saved.push(t), true) });
  assert.deepEqual(r, { kind: "fait" });
  assert.deepEqual(saved, ["nouveau"]);
});

test("rotation refusée ou jeton non enregistré : échec avec motif, sans le jeton", async () => {
  assert.deepEqual(await rotateIfDue({ whoami: who(29), rotate: async () => null, save: async () => true }), { kind: "echec", reason: "rotation refusée par le serveur" });
  const r = await rotateIfDue({ whoami: who(29), rotate: async () => "secret", save: async () => false });
  assert.equal(r.kind, "echec");
  assert.ok(!JSON.stringify(r).includes("secret"));
});
