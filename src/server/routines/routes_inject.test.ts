// Routines (spec 002) — tests inject des routes /api/routines.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-routines-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession } = await import("../db.ts");
const sched = await import("./scheduler.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9981 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  cookie = `${SESSION_COOKIE}=${s.id}`;
  sched.stopRoutinesScheduler();
});
after(async () => {
  sched.stopRoutinesScheduler();
  await app.close();
});

function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>) {
  return app.inject({
    method,
    url,
    headers: payload ? { cookie, "content-type": "application/json" } : { cookie },
    payload,
  });
}

const VALID = {
  name: "Point du matin",
  cron: "0 8 * * 1-5",
  action: { kind: "notify", text: "Bonjour Bibi" },
  deliver: { telegram: false, push: false },
};

describe("/api/routines", () => {
  it("GET liste vide + gate OFF par défaut", async () => {
    const res = await call("GET", "/api/routines");
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.enabled, false);
    assert.deepEqual(body.routines, []);
  });

  it("401 sans session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/routines" });
    assert.equal(res.statusCode, 401);
  });

  it("POST 400 : cron invalide, nom manquant, action inconnue, agent inconnu, tz inconnue", async () => {
    assert.equal((await call("POST", "/api/routines", { ...VALID, cron: "0 8 * *" })).statusCode, 400);
    assert.equal((await call("POST", "/api/routines", { ...VALID, name: "" })).statusCode, 400);
    assert.equal((await call("POST", "/api/routines", { ...VALID, action: { kind: "shell", cmd: "rm" } })).statusCode, 400);
    assert.equal(
      (await call("POST", "/api/routines", { ...VALID, action: { kind: "council_prompt", prompt: "x", agents: ["gpt"] } })).statusCode,
      400,
    );
    assert.equal((await call("POST", "/api/routines", { ...VALID, tz: "Mars/Olympus" })).statusCode, 400);
    const msg = (await call("POST", "/api/routines", { ...VALID, cron: "61 * * * *" })).json();
    assert.equal(msg.ok, false);
    assert.match(msg.error, /minute/);
  });

  it("POST 201 : routine créée avec échéance et agents par défaut", async () => {
    const res = await call("POST", "/api/routines", {
      ...VALID,
      name: "Council matin",
      action: { kind: "council_prompt", prompt: "Quoi de neuf ?" },
    });
    assert.equal(res.statusCode, 201);
    const { routine } = res.json();
    assert.equal(routine.tz, "Europe/Paris");
    assert.equal(routine.enabled, true);
    assert.ok(routine.nextRunAt, "échéance calculée à la création");
    assert.deepEqual(routine.action.agents, ["claude", "codex"]);
    assert.equal(routine.deliverTelegram, false);
  });

  it("POST preview renvoie 3 occurrences", async () => {
    const res = await call("POST", "/api/routines/preview", { cron: "*/20 * * * *" });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().next.length, 3);
    assert.equal((await call("POST", "/api/routines/preview", { cron: "x" })).statusCode, 400);
  });

  it("run : 404 inconnu, 403 gate OFF, 200 une fois le gate ON", async () => {
    const created = (await call("POST", "/api/routines", VALID)).json().routine;
    assert.equal((await call("POST", "/api/routines/inconnu/run")).statusCode, 404);
    assert.equal((await call("POST", `/api/routines/${created.id}/run`)).statusCode, 403);

    assert.equal((await call("POST", "/api/routines/enabled", { enabled: "oui" })).statusCode, 400);
    const on = await call("POST", "/api/routines/enabled", { enabled: true });
    assert.equal(on.json().enabled, true);

    const run = await call("POST", `/api/routines/${created.id}/run`);
    assert.equal(run.statusCode, 200);
    assert.equal(run.json().run.status, "ok");
    assert.equal(run.json().run.trigger, "manual");
    assert.equal(run.json().run.output, "Bonjour Bibi");

    const runs = await call("GET", `/api/routines/${created.id}/runs`);
    assert.equal(runs.json().runs.length, 1);
    assert.equal((await call("GET", "/api/routines/inconnu/runs")).statusCode, 404);
    await call("POST", "/api/routines/enabled", { enabled: false });
  });

  it("PATCH : désactivation annule l'échéance, cron invalide refusé, 404 inconnu", async () => {
    const created = (await call("POST", "/api/routines", VALID)).json().routine;
    const off = await call("PATCH", `/api/routines/${created.id}`, { enabled: false });
    assert.equal(off.statusCode, 200);
    assert.equal(off.json().routine.enabled, false);
    assert.equal(off.json().routine.nextRunAt, null);
    const on = await call("PATCH", `/api/routines/${created.id}`, { enabled: true, cron: "30 7 * * *" });
    assert.equal(on.json().routine.cron, "30 7 * * *");
    assert.ok(on.json().routine.nextRunAt);
    assert.equal((await call("PATCH", `/api/routines/${created.id}`, { cron: "nope" })).statusCode, 400);
    assert.equal((await call("PATCH", "/api/routines/inconnu", { name: "x" })).statusCode, 404);
  });

  it("DELETE : 200 puis 404", async () => {
    const created = (await call("POST", "/api/routines", VALID)).json().routine;
    assert.equal((await call("DELETE", `/api/routines/${created.id}`)).statusCode, 200);
    assert.equal((await call("DELETE", `/api/routines/${created.id}`)).statusCode, 404);
  });
});
