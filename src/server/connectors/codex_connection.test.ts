import assert from "node:assert/strict";
import test from "node:test";
import { CodexConnection } from "./codex_connection.ts";

function fixture(options: { account?: unknown; login?: unknown; lifetimeMs?: number; error?: boolean; early?: boolean; cancelResult?: unknown; cancelWins?: boolean; isOwnerActive?: (owner: string) => boolean } = {}) {
  const calls: string[] = [];
  let notify: (method: string, data: unknown) => void = () => {};
  let account: unknown = options.account ?? null;
  let changes = 0;
  let closed = 0;
  const connection = new CodexConnection(() => { changes++; }, {
    lifetimeMs: options.lifetimeMs,
    isOwnerActive: options.isOwnerActive,
    open: (callback) => {
      notify = callback;
      return {
        close: () => { closed++; },
        request: async (method, params) => {
          calls.push(method);
          if (options.error) throw new Error("private-canary-provider-failure");
          if (method === "account/read") return { account };
          if (method === "account/login/start") {
            if (options.early) {
              account = { type: "chatgpt", email: "early@example.test", planType: "pro" };
              callback("account/login/completed", { loginId: "attempt-1", success: true });
            }
            assert.deepEqual(params, { type: "chatgptDeviceCode" });
            return options.login ?? { type: "chatgptDeviceCode", loginId: "attempt-1", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" };
          }
          assert.equal(method, "account/login/cancel");
          assert.deepEqual(params, { loginId: "attempt-1" });
          if (options.cancelWins) {
            account = { type: "chatgpt", email: "race@example.test", planType: "pro" };
            callback("account/login/completed", { loginId: "attempt-1", success: true });
            throw new Error("transport closed after completed");
          }
          return options.cancelResult ?? { status: "canceled" };
        },
      };
    },
  });
  return { connection, calls, changes: () => changes, closed: () => closed,
    setAccount: (v: unknown) => { account = v; },
    emit: (data: unknown) => notify("account/login/completed", data),
    transportDies: () => notify("boby/transportClosed", {}),
  };
}

test("status ne lance ni login ni inférence et projette seulement les données de compte admises", async () => {
  for (const [input, expected] of [
    [null, null],
    [{ type: "chatgpt", email: "boby@example.test", planType: "pro", token: "secret-canary" }, { type: "chatgpt", email: "boby@example.test", plan: "pro" }],
    [{ type: "chatgpt", email: null, planType: null }, { type: "chatgpt", email: undefined, plan: undefined }],
    [{ type: "apiKey", apiKey: "secret-canary" }, { type: "apiKey" }],
    [{ type: "amazonBedrock" }, { type: "amazonBedrock" }],
  ]) {
    const f = fixture({ account: input });
    assert.deepEqual((await f.connection.status("owner")).account, expected);
    assert.deepEqual(f.calls, ["account/read"]);
    assert.equal(f.closed(), 1);
    assert.equal(f.changes(), 0);
    f.connection.close();
  }
});

test("un compte présent n'est jamais remplacé par un clic Connecter", async () => {
  const f = fixture({ account: { type: "chatgpt", email: "test@example.test", planType: "pro" } });
  assert.equal((await f.connection.start("owner")).phase, "connected");
  assert.deepEqual(f.calls, ["account/read"]);
  f.connection.close();
});

test("double clic dédupliqué, code réservé à la session initiatrice, annulation sans logout", async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.connection.start("one"), f.connection.start("one")]);
  assert.deepEqual(a, b);
  assert.equal(a.phase, "pending");
  assert.equal(a.userCode, "ABCD-1234");
  assert.ok(Date.parse(a.expiresAt!) > Date.now());
  assert.deepEqual(await f.connection.status("one"), a);
  for (const action of ["status", "start", "cancel"] as const) {
    assert.deepEqual(await f.connection[action]("other"), { account: null, phase: "busy" });
  }
  assert.equal(f.calls.filter((x) => x === "account/login/start").length, 1);
  assert.equal((await f.connection.cancel("one")).phase, "cancelled");
  assert.equal((await f.connection.status("one")).phase, "cancelled");
  assert.equal(f.calls.includes("account/logout"), false);
  assert.equal(f.changes(), 1);
  f.connection.close();
});

test("succès/refus officiel et notifications étrangères ou tardives", async () => {
  for (const success of [false, true]) {
    const f = fixture();
    await f.connection.start("owner");
    f.emit({ loginId: "other", success });
    assert.equal((await f.connection.status("owner")).phase, "pending");
    f.emit({ loginId: "attempt-1", success, error: "secret-canary" });
    if (success) f.setAccount({ type: "chatgpt", email: "test@example.test", planType: "pro" });
    const result = await f.connection.status("owner");
    assert.equal(result.phase, success ? "connected" : "failed");
    assert.equal(JSON.stringify(result).includes("secret-canary"), false);
    assert.equal(result.userCode, undefined);
    assert.equal(f.changes(), success ? 3 : 2);
    f.emit({ loginId: "attempt-1", success: true });
    assert.equal(f.changes(), success ? 3 : 2);
    f.connection.close();
  }
});

test("compte changé ou supprimé hors de Boby : invalidation et statut actuel", async () => {
  const f = fixture({ account: { type: "chatgpt", email: "a@example.test", planType: "pro" } });
  await f.connection.status("owner");
  f.setAccount({ type: "chatgpt", email: "b@example.test", planType: "pro" });
  assert.equal((await f.connection.status("owner")).account?.email, "b@example.test");
  assert.equal(f.changes(), 1);
  f.setAccount(null);
  assert.notEqual((await f.connection.status("owner")).phase, "connected");
  assert.equal(f.changes(), 2);
  f.connection.close();
});

test("révocation de session, mort du CLI, succès précoce et course avec annulation", async () => {
  const early = fixture({ early: true });
  assert.equal((await early.connection.start("owner")).phase, "connected");
  assert.equal((await early.connection.cancel("owner")).phase, "connected");
  early.setAccount(null);
  assert.equal((await early.connection.status("owner")).phase, "idle");
  early.connection.close();
  const race = fixture({ cancelWins: true });
  await race.connection.start("owner");
  assert.equal((await race.connection.cancel("owner")).phase, "connected");
  race.connection.close();
  const dead = fixture();
  await dead.connection.start("owner");
  dead.transportDies();
  assert.equal((await dead.connection.status("owner")).phase, "failed");
  dead.connection.close();
  const revoked = fixture({ lifetimeMs: 10, isOwnerActive: () => false });
  await revoked.connection.start("owner");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await revoked.connection.status("owner")).phase, "cancelled");
  revoked.connection.close();
  const completedRevoked = fixture({ isOwnerActive: () => false });
  await completedRevoked.connection.start("owner");
  completedRevoked.emit({ loginId: "attempt-1", success: true });
  assert.equal((await completedRevoked.connection.status("owner")).phase, "cancelled");
  completedRevoked.connection.close();
});

test("annulation exige un acquittement connu et réconcilie une tentative disparue", async () => {
  for (const cancelResult of [{}, { status: "unknown" }, { status: "notFound" }]) {
    const f = fixture({ cancelResult });
    await f.connection.start("owner");
    if (cancelResult.status === "notFound") assert.equal((await f.connection.cancel("owner")).phase, "idle");
    else await assert.rejects(f.connection.cancel("owner"), /non confirmée/);
    f.connection.close();
  }
});

test("expiration ferme le dialogue et efface le code ; arrêt empêche toute relance", async () => {
  const f = fixture({ lifetimeMs: 5 });
  await f.connection.start("owner");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal((await f.connection.status("owner")).phase, "expired");
  assert.ok(f.closed() >= 1);
  f.connection.close();
  await assert.rejects(f.connection.start("owner"), /arrêtée/);
});

test("contrats externes et URL non officielles refusés ; session nettoyée", async () => {
  const base = { type: "chatgptDeviceCode", loginId: "id", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-1234" };
  for (const login of [null, [], "bad", {}, { ...base, type: "apiKey" }, { ...base, loginId: 1 }, { ...base, loginId: "a".repeat(201) }, { ...base, userCode: "<script>" }, { ...base, userCode: 1 }, { ...base, verificationUrl: 1 }, ...[
    "http://auth.openai.com/codex/device", "https://auth.openai.com.evil.test/codex/device", "https://auth.openai.com/other", "https://auth.openai.com/codex/device?code=private", "https://auth.openai.com/codex/device#private", "https://name@auth.openai.com/codex/device", "broken",
  ].map((verificationUrl) => ({ ...base, verificationUrl }))]) {
    const f = fixture({ login: login === null ? { type: null } : login });
    await assert.rejects(f.connection.start("owner"));
    assert.equal((await f.connection.status("owner")).phase, "failed");
    f.connection.close();
  }
  for (const account of [[], "invalid", { type: "unknown" }]) {
    const f = fixture({ account });
    await assert.rejects(f.connection.status("owner"));
    f.connection.close();
  }
});

test("annuler sans tentative reste idempotent ; erreur CLI ferme le processus", async () => {
  const idle = fixture();
  assert.equal((await idle.connection.cancel("owner")).phase, "cancelled");
  assert.deepEqual(idle.calls, ["account/read", "account/read"]);
  idle.connection.close();
  const broken = fixture({ error: true });
  await assert.rejects(broken.connection.status("owner"));
  assert.equal(broken.closed(), 1);
  broken.connection.close();
});

test("reconnexion explicite d'un compte enregistré ; annuler préserve l'ancien compte", async () => {
  const account = { type: "chatgpt", email: "owner@example.test", planType: "pro" };
  const f = fixture({ account });
  assert.equal((await f.connection.start("owner", true)).phase, "pending");
  const cancelled = await f.connection.cancel("owner");
  assert.equal(cancelled.phase, "connected");
  assert.equal(cancelled.account?.email, account.email);
  assert.equal(f.calls.includes("account/logout"), false);
  f.connection.close();
});

test("la surveillance conserve une tentative valide puis l'expire à son échéance", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const f = fixture({ lifetimeMs: 5000 });
  try {
    await f.connection.start("owner");
    t.mock.timers.tick(2000);
    assert.equal((await f.connection.status("owner")).phase, "pending");
    t.mock.timers.tick(3000);
    assert.equal((await f.connection.status("owner")).phase, "expired");
  } finally { f.connection.close(); t.mock.timers.reset(); }
});
