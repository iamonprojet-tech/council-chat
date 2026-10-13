// Spec 007 — POST /api/settings/guard (validation, audit) et exposition des
// paliers dans GET /api/agentic/runs. App complète montée via buildApp, DB jetable.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-guard-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, db } = await import("../db.ts");
const store = await import("../agentic/store.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9973 });
  app = built.app;
  await app.ready();
  const s = createAuthSession(SESSION_TTL);
  cookie = `${SESSION_COOKIE}=${s.id}`;
});

after(async () => {
  await app.close();
});

beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key LIKE 'guard.%'").run();
});

function post(payload: unknown) {
  return app.inject({
    method: "POST",
    url: "/api/settings/guard",
    headers: { cookie, "content-type": "application/json" },
    payload: payload as Record<string, unknown>,
  });
}

describe("POST /api/settings/guard", () => {
  it("400 sur ratio hors bornes, entier hors bornes, booléen mal typé, champ inconnu", async () => {
    for (const [body, pattern] of [
      [{ run_cost_soft_ratio: 1.5 }, /run_cost_soft_ratio/],
      [{ daily_budget_soft_ratio: 0.2 }, /daily_budget_soft_ratio/],
      [{ repeated_calls: 0 }, /repeated_calls/],
      [{ hard_stop: "oui" }, /hard_stop : booléen/],
      [{ job_max_usd: 101 }, /job_max_usd/],
      [{ inconnu: true }, /champ inconnu/],
    ] as Array<[unknown, RegExp]>) {
      const res = await post(body);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.match(res.json().error, pattern);
    }
    const audits = db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind='settings.guard'").get() as { n: number };
    assert.equal(audits.n, 0, "aucun audit sur refus");
  });

  it("200 + réglages effectifs + audit settings.guard (avant/après) sur un patch valide", async () => {
    const res = await post({ hard_stop: true, repeated_calls: 5, engine_max_usd_per_mission: 2.5 });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { ok: boolean; guard: Record<string, unknown> };
    assert.equal(body.ok, true);
    assert.equal(body.guard.hard_stop, true);
    assert.equal(body.guard.repeated_calls, 5);
    assert.equal(body.guard.engine_max_usd_per_mission, 2.5);
    assert.equal(body.guard.enabled, true, "les champs absents gardent leur défaut");
    const audit = db.prepare(
      "SELECT payload_json FROM audit_events WHERE kind='settings.guard' ORDER BY rowid DESC LIMIT 1",
    ).get() as { payload_json: string };
    const payload = JSON.parse(audit.payload_json) as { patch: Record<string, unknown>; before: Record<string, unknown>; after: Record<string, unknown> };
    assert.deepEqual(payload.patch, { hard_stop: true, repeated_calls: 5, engine_max_usd_per_mission: 2.5 });
    assert.equal(payload.before.hard_stop, false);
    assert.equal(payload.after.hard_stop, true);
  });

  it("patch vide → 200 sans changement ; enabled=false coupe le garde-fou dans les réglages exposés", async () => {
    const empty = await post({});
    assert.equal(empty.statusCode, 200);
    const off = await post({ enabled: false });
    assert.equal(off.statusCode, 200);
    assert.equal(off.json().guard.enabled, false);
  });
});

describe("GET /api/agentic/runs — exposition du garde-fou", () => {
  it("expose guard_level / guard_reason par run et guard_defaults effectifs", async () => {
    await post({ hard_stop: true });
    store._resetForTest();
    const run = store.createRun({ user_id: "bibi", conversation_id: "agentic:g1", goal: "objectif", model: "m" });
    store.updateRun(run.id, { status: "guard_stopped", guard_level: "stopped", guard_reason: "erreurs d'outil consécutives (6)" });
    const res = await app.inject({ method: "GET", url: "/api/agentic/runs", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as {
      runs: Array<{ id: string; status: string; guard_level: string | null; guard_reason: string | null }>;
      guard_defaults: Record<string, unknown>;
    };
    assert.equal(body.runs.length, 1);
    assert.equal(body.runs[0]!.status, "guard_stopped");
    assert.equal(body.runs[0]!.guard_level, "stopped");
    assert.equal(body.runs[0]!.guard_reason, "erreurs d'outil consécutives (6)");
    assert.equal(body.guard_defaults.hard_stop, true);
    assert.equal(body.guard_defaults.repeated_calls, 3);
    const detail = await app.inject({ method: "GET", url: `/api/agentic/runs/${run.id}`, headers: { cookie } });
    assert.equal(detail.json().run.guard_level, "stopped");
  });
});
