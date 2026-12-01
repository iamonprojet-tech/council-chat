// Spec 021 — GET/POST /api/settings/features : auth, liste fermée, types stricts,
// confirmation des réglages avancés, audit avant/après. App complète, DB jetable.

import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-features-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { auditSid, createAuthSession, db, getSetting } = await import("../db.ts");
const { isEngineEnabled } = await import("../engine/config.ts");
const { getGuardSettings } = await import("../guard/config.ts");
const { isCyberModeEnabled } = await import("../prompts/cyber_context.ts");
const { isWorkOrderPolicyEnabled } = await import("../policy/workorder_audit.ts");
const { isPacksEnabled } = await import("../packs/routes.ts");
const { isToolsCatalogEnabled } = await import("../tools_catalog/routes.ts");

const KEYS = [
  "engine.enabled", "engine.plan_approval.enabled", "engine.telegram.enabled", "agentic.loop.enabled",
  "autonomy.daemon.enabled", "council.fast_pool.enabled", "council.chatham_house.enabled",
  "brain.router.enabled", "answer.search_grounding.enabled", "cli_hooks.enabled", "cli_hooks.enforce",
  "guard.hard_stop", "cyber_mode.enabled", "workorder.policy.enabled", "day.screen.enabled",
  "packs.enabled", "tools.catalog.enabled", "ui.v2.enabled", "ui.v3.enabled", "ui.expert.enabled", "navigateur.enabled",
];
const ADVANCED = ["navigateur.enabled", "autonomy.daemon.enabled", "cli_hooks.enforce", "guard.hard_stop", "cyber_mode.enabled", "engine.enabled", "agentic.loop.enabled"];

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let sid: string;
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9974 });
  app = built.app;
  await app.ready();
  sid = createAuthSession(SESSION_TTL).id;
  cookie = `${SESSION_COOKIE}=${sid}`;
});

after(async () => {
  await app.close();
});

beforeEach(() => {
  for (const key of KEYS) db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  db.prepare("DELETE FROM settings WHERE key = 'not.listed'").run();
});

function post(payload: unknown, withCookie = true) {
  return app.inject({
    method: "POST",
    url: "/api/settings/features",
    headers: { ...(withCookie ? { cookie } : {}), "content-type": "application/json" },
    payload: JSON.stringify(payload),
  });
}

function auditCount(): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind='settings.features'").get() as { n: number }).n;
}

type Feature = { key: string; group: string; enabled: boolean; restart_required: boolean; restart_pending: boolean; requires: string | null; label: string; description: string };

describe("GET /api/settings/features", () => {
  it("401 sans session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/settings/features" });
    assert.equal(res.statusCode, 401);
  });

  it("liste exactement les 21 réglages, éteints par défaut sauf l'interface v2/v3, avancés signalés", async () => {
    const res = await app.inject({ method: "GET", url: "/api/settings/features", headers: { cookie } });
    assert.equal(res.statusCode, 200);
    const features = (res.json() as { features: Feature[] }).features;
    assert.deepEqual(features.map((f) => f.key).sort(), [...KEYS].sort());
    for (const f of features) {
      const allumee = f.key === "ui.v2.enabled" || f.key === "ui.v3.enabled";
      assert.equal(f.enabled, allumee, `${f.key} : ${allumee ? "allumée" : "OFF"} par défaut`);
      assert.equal(f.group, ADVANCED.includes(f.key) ? "avance" : "essentiel", f.key);
      assert.ok(f.label.length > 0 && f.description.length > 0, f.key);
    }
    const daemon = features.find((f) => f.key === "autonomy.daemon.enabled")!;
    assert.equal(daemon.restart_required, true);
    assert.equal(daemon.restart_pending, false);
    assert.equal(features.find((f) => f.key === "cli_hooks.enforce")!.requires, "cli_hooks.enabled");
  });
});

describe("POST /api/settings/features — refus", () => {
  it("401 sans session, sans écriture", async () => {
    const res = await post({ key: "council.fast_pool.enabled", value: true }, false);
    assert.equal(res.statusCode, 401);
    assert.equal(getSetting("council.fast_pool.enabled"), null);
  });

  it("400 sur clé hors liste, clé de prototype, champ en trop, type faux, confirmation manquante", async () => {
    for (const [body, pattern] of [
      [{ key: "not.listed", value: true }, /réglage inconnu/],
      [{ key: "audit.chain.hmac_active", value: false }, /réglage inconnu/],
      [{ key: "__proto__", value: true }, /réglage inconnu/],
      [{ key: "constructor", value: true }, /réglage inconnu/],
      [{ key: ["council.fast_pool.enabled"], value: true }, /réglage inconnu/],
      [{ value: true }, /réglage inconnu/],
      [{ key: "council.fast_pool.enabled", value: "true" }, /value : booléen/],
      [{ key: "council.fast_pool.enabled", value: 1 }, /value : booléen/],
      [{ key: "council.fast_pool.enabled" }, /value : booléen/],
      [{ key: "council.fast_pool.enabled", value: true, extra: 1 }, /champ inconnu : extra/],
      [{ key: "council.fast_pool.enabled", value: true, confirm: "oui" }, /confirm : booléen/],
      [{ key: "cyber_mode.enabled", value: true }, /confirmation explicite/],
      [{ key: "guard.hard_stop", value: true, confirm: false }, /confirmation explicite/],
      [[{ key: "council.fast_pool.enabled", value: true }], /corps JSON objet/],
      [null, /corps JSON objet/],
    ] as Array<[unknown, RegExp]>) {
      const res = await post(body);
      assert.equal(res.statusCode, 400, JSON.stringify(body));
      assert.match(res.json().error, pattern, JSON.stringify(body));
    }
    for (const key of [...KEYS, "not.listed"]) assert.equal(getSetting(key), null, `${key} non écrit`);
    assert.equal(auditCount(), 0, "aucun audit sur refus");
  });

  it("chaque réglage avancé exige confirm: true", async () => {
    for (const key of ADVANCED) {
      const res = await post({ key, value: true });
      assert.equal(res.statusCode, 400, key);
      assert.equal(getSetting(key), null, key);
    }
  });
});

describe("POST /api/settings/features — écriture", () => {
  it("200 + audit avant/après + empreinte de session (jamais le cookie)", async () => {
    const before = auditCount();
    const res = await post({ key: "council.fast_pool.enabled", value: true });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json() as { ok: boolean; changed: boolean; feature: Feature };
    assert.equal(body.ok, true);
    assert.equal(body.changed, true);
    assert.equal(body.feature.enabled, true);
    assert.equal(getSetting("council.fast_pool.enabled"), "true");
    assert.equal(auditCount(), before + 1);
    const row = db.prepare(
      "SELECT actor, payload_json FROM audit_events WHERE kind='settings.features' ORDER BY rowid DESC LIMIT 1",
    ).get() as { actor: string; payload_json: string };
    assert.equal(row.actor, "user");
    assert.deepEqual(JSON.parse(row.payload_json), {
      key: "council.fast_pool.enabled", before: false, after: true, session: auditSid(sid),
    });
    assert.ok(!row.payload_json.includes(sid), "le cookie de session n'est jamais audité");
  });

  it("sans changement → changed:false, aucun audit", async () => {
    await post({ key: "brain.router.enabled", value: true });
    const before = auditCount();
    const res = await post({ key: "brain.router.enabled", value: true });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().changed, false);
    assert.equal(auditCount(), before);
  });

  it("l'état écrit est celui que lit le code (moteur, garde-fou, cyber)", async () => {
    for (const key of ["engine.enabled", "guard.hard_stop", "cyber_mode.enabled"]) {
      const res = await post({ key, value: true, confirm: true });
      assert.equal(res.statusCode, 200, `${key} ${res.body}`);
    }
    assert.equal(isEngineEnabled(), true);
    assert.equal(getGuardSettings().hard_stop, true);
    assert.equal(isCyberModeEnabled(), true);
    const off = await post({ key: "cyber_mode.enabled", value: false, confirm: true });
    assert.equal(off.json().feature.enabled, false);
    assert.equal(isCyberModeEnabled(), false);
  });

  it("avis de la politique de sécurité : réglage essentiel, sans confirmation, lu par le code", async () => {
    const on = await post({ key: "workorder.policy.enabled", value: true });
    assert.equal(on.statusCode, 200, on.body);
    assert.equal((on.json().feature as Feature).group, "essentiel");
    assert.equal(isWorkOrderPolicyEnabled(), true);
    const off = await post({ key: "workorder.policy.enabled", value: false });
    assert.equal(off.json().feature.enabled, false);
    assert.equal(isWorkOrderPolicyEnabled(), false);
  });

  it("packs et catalogue d'outils : réglages essentiels, sans confirmation, lus par le code", async () => {
    for (const [key, read] of [["packs.enabled", isPacksEnabled], ["tools.catalog.enabled", isToolsCatalogEnabled]] as const) {
      const on = await post({ key, value: true });
      assert.equal(on.statusCode, 200, on.body);
      assert.equal((on.json().feature as Feature).group, "essentiel");
      assert.equal(read(), true, key);
      assert.equal((await post({ key, value: false })).json().feature.enabled, false);
      assert.equal(read(), false, key);
    }
  });

  it("nouvelle interface : réglage essentiel, sans confirmation, relu après écriture", async () => {
    const on = await post({ key: "ui.v2.enabled", value: true });
    assert.equal(on.statusCode, 200, on.body);
    const feature = on.json().feature as Feature;
    assert.equal(feature.group, "essentiel");
    assert.equal(feature.label, "Nouvelle interface");
    assert.equal(feature.enabled, true);
    assert.notEqual(getSetting("ui.v2.enabled"), "false", "allumée (par défaut ou écrite)");
    assert.equal((await post({ key: "ui.v2.enabled", value: false })).json().feature.enabled, false);
    assert.equal(getSetting("ui.v2.enabled"), "false");
  });

  it("interface v3 : réglage essentiel posé sur la v2, sans confirmation, réversible", async () => {
    const on = await post({ key: "ui.v3.enabled", value: true });
    assert.equal(on.statusCode, 200, on.body);
    const feature = on.json().feature as Feature;
    assert.equal(feature.group, "essentiel");
    assert.equal(feature.requires, "ui.v2.enabled");
    assert.equal(feature.enabled, true);
    assert.notEqual(getSetting("ui.v3.enabled"), "false", "allumée (par défaut ou écrite)");
    assert.equal((await post({ key: "ui.v3.enabled", value: false })).json().feature.enabled, false);
    assert.equal(getSetting("ui.v3.enabled"), "false");
  });

  it("mode Expert : réglage essentiel posé sur la v3, sans confirmation, réversible", async () => {
    const on = await post({ key: "ui.expert.enabled", value: true });
    assert.equal(on.statusCode, 200, on.body);
    const feature = on.json().feature as Feature;
    assert.equal(feature.group, "essentiel");
    assert.equal(feature.requires, "ui.v3.enabled");
    assert.equal(getSetting("ui.expert.enabled"), "true");
    assert.equal((await post({ key: "ui.expert.enabled", value: false })).json().feature.enabled, false);
  });

  it("surveillance autonome : redémarrage en attente tant que le démon ne tourne pas", async () => {
    const on = await post({ key: "autonomy.daemon.enabled", value: true, confirm: true });
    assert.equal(on.statusCode, 200);
    const feature = on.json().feature as Feature;
    assert.equal(feature.enabled, true);
    assert.equal(feature.restart_required, true);
    assert.equal(feature.restart_pending, true);
    const off = await post({ key: "autonomy.daemon.enabled", value: false, confirm: true });
    assert.equal((off.json().feature as Feature).restart_pending, false);
  });
});
