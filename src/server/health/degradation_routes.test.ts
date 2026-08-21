// Exposition HTTP du signal de dégradation.
//
// Contrat vérifié, celui dont dépend la gate de bascule :
// - `/api/health` reste public et 200, mais porte `degraded` : un 200 ne suffit
//   plus à conclure « déploiement réussi » ;
// - `/api/health` ne fuit AUCUN détail (ni job, ni motif, ni compteur) ;
// - le détail est derrière l'authentification, et il reflète le CALCUL — donc
//   une quarantaine écrite en base apparaît sans qu'aucun code de publication
//   n'ait tourné.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-degradation-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.COUNCIL_COOKIE_SECURE = "false";
process.env.NODE_ENV = "test";
process.env.BOBY_KEYCHAIN_FILE ??= join(TMP, "keychain.json");

const { buildApp, SESSION_COOKIE } = await import("../app.ts");
const { ensureAuthToken } = await import("../auth.ts");
const { appendRunEvent, createJob } = await import("../jobs/store.ts");
const { QUARANTINE_VIA, ackQuarantine, revokeQuarantineAck } =
  await import("../jobs/quarantine.ts");
const { invalidateDegradationCache } = await import("./degradation.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let sessionId: string;

before(async () => {
  const token = ensureAuthToken().token;
  const built = await buildApp({ port: 0 });
  app = built.app;
  await app.ready();
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { token } });
  assert.equal(login.statusCode, 200, login.body);
  const raw = login.headers["set-cookie"];
  const header = Array.isArray(raw) ? raw.join("\n") : String(raw ?? "");
  const match = header.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  assert.ok(match, "cookie de session absent");
  sessionId = match[1]!;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

beforeEach(() => {
  invalidateDegradationCache();
});

// Les routes lisent l'horloge RÉELLE : un acquittement de test doit donc
// expirer dans le futur réel, sinon il est légitimement rejeté comme périmé.
const NOW_ISO = new Date().toISOString();
const LATER_ISO = new Date(Date.now() + 86_400_000).toISOString();

function quarantinedJob(reason: string): string {
  const { job } = createJob({ route: reason });
  appendRunEvent(job.id, "PARSED");
  appendRunEvent(job.id, "PREFLIGHT_ESTIMATED");
  appendRunEvent(job.id, "PLAN_READY");
  appendRunEvent(job.id, "AWAITING_APPROVAL");
  appendRunEvent(job.id, "FROZEN", {
    quarantine: true, reason, via: QUARANTINE_VIA, frozen_at: NOW_ISO,
  });
  return job.id;
}

function cleanup(jobId: string): void {
  appendRunEvent(jobId, "CANCELLED", { via: "fin-de-test" });
  revokeQuarantineAck(jobId);
  invalidateDegradationCache();
}

function authed(url: string) {
  return app.inject({ method: "GET", url, cookies: { [SESSION_COOKIE]: sessionId } });
}

describe("routes de santé — signal de dégradation", () => {
  it("/api/health reste public, 200, et annonce degraded:false à sain", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { ok: true, degraded: false });
  });

  it("/api/health bascule sur la seule écriture durable, sans rien divulguer", async () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    invalidateDegradationCache();
    const response = await app.inject({ method: "GET", url: "/api/health" });
    // Le code HTTP ne change pas : la liveness est vraie, c'est le corps qui
    // porte l'information. Une gate qui ne lit que le code se trompe.
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { ok: true, degraded: true });
    assert.doesNotMatch(response.body, new RegExp(jobId));
    assert.doesNotMatch(response.body, /receipt|quarantine|jobs\.pipeline/);
    cleanup(jobId);
  });

  it("/api/health/degradation exige une session", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/api/health/degradation" });
    assert.equal(anonymous.statusCode, 401);
  });

  it("/api/health/degradation détaille le calcul pour un opérateur", async () => {
    const jobId = quarantinedJob("deploy_advance_attempts_exhausted");
    invalidateDegradationCache();
    const response = await authed("/api/health/degradation");
    assert.equal(response.statusCode, 200);
    const body = response.json() as {
      ok: boolean; ts: string; degraded: boolean;
      quarantined: number; acknowledged: number; unacknowledged: number;
      entries: Array<{ code: string; jobId: string; reason: string; acknowledged: boolean }>;
    };
    assert.equal(body.ok, true);
    assert.equal(body.degraded, true);
    assert.equal(body.quarantined, 1);
    assert.equal(body.unacknowledged, 1);
    assert.equal(body.entries[0]!.jobId, jobId);
    assert.equal(body.entries[0]!.code, "jobs.quarantine.deploy_advance_attempts_exhausted");
    assert.match(body.ts, /^\d{4}-\d{2}-\d{2}T/);
    cleanup(jobId);
  });

  it("une quarantaine ACQUITTÉE laisse la gate passer, en restant visible", async () => {
    const jobId = quarantinedJob("deploy_receipt_v2_absent");
    ackQuarantine({
      jobId, reason: "deploy_receipt_v2_absent", ackedBy: "release:test",
      expiresAt: LATER_ISO, nowIso: NOW_ISO,
    });
    invalidateDegradationCache();
    const health = await app.inject({ method: "GET", url: "/api/health" });
    assert.deepEqual(health.json(), { ok: true, degraded: false });
    const detail = await authed("/api/health/degradation");
    const body = detail.json() as {
      quarantined: number; acknowledged: number; unacknowledged: number;
      entries: Array<{ acknowledged: boolean; ackExpiresAt: string }>;
    };
    // La gate passe, mais le gel reste COMPTÉ et visible : rien n'est masqué.
    assert.equal(body.quarantined, 1);
    assert.equal(body.acknowledged, 1);
    assert.equal(body.unacknowledged, 0);
    assert.equal(body.entries[0]!.acknowledged, true);
    assert.equal(body.entries[0]!.ackExpiresAt, LATER_ISO);
    cleanup(jobId);
  });
});
