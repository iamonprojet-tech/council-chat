import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-health-contract-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const registry = await import("./registry.ts");
const breaker = await import("../health/circuit_breaker.ts");
const { db, getSetting, setSetting } = await import("../db.ts");
type Connector = import("./types.ts").Connector;

function connector(input: {
  id?: string;
  preflight?: Awaited<ReturnType<Connector["healthCheck"]>>;
  reply?: string;
  error?: unknown;
  waitForAbort?: boolean;
  failAfterReply?: boolean;
  onSend?: () => void;
} = {}): Connector {
  return {
    id: input.id ?? "probe-test",
    displayName: "Probe test",
    tier: 1,
    kind: "test",
    requiresManualLogin: () => false,
    supportsGroupDebate: () => true,
    supportsStreaming: () => true,
    healthCheck: async () => input.preflight ?? { ok: true, detail: "CLI disponible" },
    sendMessage: async (request) => {
      input.onSend?.();
      return {
        connectorId: input.id ?? "probe-test",
        internal: request.signal,
      };
    },
    async *fetchReply(handle) {
      const signal = handle.internal as AbortSignal;
      if (input.waitForAbort) {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
        throw new Error("aborted by user");
      }
      if (input.error) throw input.error;
      yield { delta: input.reply ?? "BOBY_HEALTH_OK" };
      if (input.failAfterReply) throw new Error("provider exit 1");
    },
  };
}

test.beforeEach(() => {
  registry._resetInferenceHealthForTest();
  breaker._resetAllForTest();
});

test("nouvelle connexion Codex : ancienne preuve persistée supprimée et ancienne sonde refusée", async () => {
  const c = connector({ id: "codex", onSend: () => registry.invalidateCodexInference() });
  registry.markConnectorInferenceSuccess(c);
  assert.equal(registry.isConnectorOperational(c), true);
  registry.invalidateCodexInference();
  assert.equal(registry.isConnectorOperational(c), false);
  assert.equal(JSON.parse(getSetting("connector_inference_health")!).codex, undefined);
  const stale = await registry.probeConnectorInference(c);
  assert.equal(stale.ok, false);
  assert.equal(registry.isConnectorOperational(c), false);
  const fresh = await registry.probeConnectorInference(connector({ id: "codex" }));
  assert.equal(fresh.ok, true);
});

test("l'empreinte distingue la configuration publique et uniquement la présence des clés", () => {
  assert.equal(registry.configFingerprint({ FIXTURE_CLI: undefined }), registry.configFingerprint({ FIXTURE_CLI: "  " }));
  assert.equal(registry.configFingerprint({ FIXTURE_API_KEY: undefined }), registry.configFingerprint({ FIXTURE_API_KEY: "" }));
  assert.equal(registry.configFingerprint({ FIXTURE_API_KEY: "fixture-one" }), registry.configFingerprint({ FIXTURE_API_KEY: "fixture-two" }));
  assert.notEqual(registry.configFingerprint({ FIXTURE_API_KEY: "fixture-one" }), registry.configFingerprint({ FIXTURE_API_KEY: "" }));
  assert.notEqual(registry.configFingerprint({ FIXTURE_CLI: "/fixture/one" }), registry.configFingerprint({ FIXTURE_CLI: "/fixture/two" }));
});

test("un cache illisible ne recharge aucun succès et une nouvelle mesure remplace son contenu invalide", () => {
  setSetting("connector_inference_health", "invalid-json");
  assert.equal(registry.loadPersistedInferenceHealth(), 0);
  assert.equal(getSetting("connector_inference_health"), "invalid-json", "une lecture refusée ne réécrit pas le stockage");
  const c = connector({ id: "claude" });
  registry.markConnectorInferenceSuccess(c);
  const persisted = JSON.parse(getSetting("connector_inference_health")!);
  assert.deepEqual(Object.keys(persisted), ["claude"]);
  assert.equal(persisted.claude.inference_tested, true);
  assert.equal(registry.isConnectorOperational(c), true);
});

test("une panne de lecture persistée reste non vérifiée et n'empêche pas la mesure en mémoire", () => {
  const before = getSetting("connector_inference_health");
  const c = connector({ id: "claude" });
  const unavailable = mock.method(db, "prepare", () => { throw new Error("fixture database read failure"); });
  try {
    assert.equal(registry.loadPersistedInferenceHealth(), 0);
    assert.doesNotThrow(() => registry.markConnectorInferenceSuccess(c));
  } finally { unavailable.mock.restore(); }
  assert.equal(getSetting("connector_inference_health"), before);
  assert.equal(db.isTransaction, false);
  assert.equal(registry.isConnectorOperational(c), true);
});

test("un échec COMMIT annule l'écriture de santé sans perdre la mesure du processus", () => {
  const before = getSetting("connector_inference_health");
  const c = connector({ id: "claude" });
  const exec = db.exec.bind(db);
  const calls: string[] = [];
  const commitFault = mock.method(db, "exec", (sql: string) => {
    calls.push(sql);
    if (sql === "COMMIT") throw new Error("fixture commit failure");
    return exec(sql);
  });
  try { registry.markConnectorInferenceSuccess(c); }
  finally { commitFault.mock.restore(); }
  assert.deepEqual(calls, ["BEGIN IMMEDIATE", "COMMIT", "ROLLBACK"]);
  assert.equal(db.isTransaction, false);
  assert.equal(getSetting("connector_inference_health"), before);
  assert.equal(registry.isConnectorOperational(c), true);
});

test("la persistance ne valide jamais une transaction appartenant à l'appelant", () => {
  const c = connector({ id: "claude" });
  const before = getSetting("connector_inference_health");
  const exec = db.exec.bind(db);
  const calls: string[] = [];
  db.exec("BEGIN IMMEDIATE");
  const recorder = mock.method(db, "exec", (sql: string) => { calls.push(sql); return exec(sql); });
  try {
    registry.markConnectorInferenceSuccess(c);
    assert.deepEqual(calls, []);
    assert.equal(db.isTransaction, true);
    assert.equal(JSON.parse(getSetting("connector_inference_health")!).claude.ok, true);
  }
  finally {
    recorder.mock.restore();
    db.exec("ROLLBACK");
  }
  assert.equal(db.isTransaction, false);
  assert.equal(getSetting("connector_inference_health"), before);
});

test("Gemini désactivé : aucun préflight au listing, même après un succès mémorisé", async () => {
  const calls: string[] = [];
  const c = connector({ id: "gemini" });
  c.healthCheck = async () => { calls.push("healthCheck"); return { ok: true, detail: "fixture" }; };
  registry.markConnectorInferenceSuccess(c);
  registry.setKilled(c.id, true);
  try {
    for (const runHealth of [true, false]) {
      const info = await registry.connectorInfo(c, runHealth);
      assert.deepEqual(calls, []);
      assert.equal(info.enabled, false);
      assert.equal(info.health?.ok, false);
      assert.equal(info.health?.inference_tested, false);
      assert.equal(info.health?.detail, "Connecteur désactivé.");
    }
  } finally {
    registry.setKilled(c.id, false);
  }
});

test("Gemini désactivé : la sonde directe ne lance ni préflight ni inférence", async () => {
  const calls: string[] = [];
  const c = connector({ id: "gemini", onSend: () => { calls.push("sendMessage"); } });
  c.healthCheck = async () => { calls.push("healthCheck"); return { ok: true, detail: "fixture" }; };
  registry.setKilled(c.id, true);
  try {
    const health = await registry.probeConnectorInference(c);
    assert.deepEqual(calls, []);
    assert.equal(health.ok, false);
    assert.equal(health.inference_tested, false);
    assert.equal(health.detail, "Connecteur désactivé.");
  } finally {
    registry.setKilled(c.id, false);
  }
});

test("un killswitch activé pendant le préflight empêche l'inférence suivante", async () => {
  let sent = 0;
  let finishPreflight!: (health: { ok: boolean; detail: string }) => void;
  const c = connector({ id: "gemini", onSend: () => { sent += 1; } });
  c.healthCheck = () => new Promise((resolve) => { finishPreflight = resolve; });
  const pending = registry.probeConnectorInference(c);
  registry.setKilled(c.id, true);
  finishPreflight({ ok: true, detail: "fixture" });
  try {
    const health = await pending;
    assert.equal(sent, 0);
    assert.equal(health.ok, false);
    assert.equal(health.inference_tested, false);
  } finally {
    registry.setKilled(c.id, false);
  }
});

test("un killswitch activé pendant sendMessage empêche fetchReply et tout succès", async () => {
  let sent!: () => void;
  const started = new Promise<void>((resolve) => { sent = resolve; });
  let finishSend!: (handle: { connectorId: string; internal: unknown }) => void;
  let fetched = 0;
  const c = connector({ id: "gemini" });
  c.sendMessage = () => new Promise((resolve) => { finishSend = resolve; sent(); });
  c.fetchReply = async function* () { fetched += 1; yield { delta: "BOBY_HEALTH_OK" }; };
  const pending = registry.probeConnectorInference(c);
  await started;
  registry.setKilled(c.id, true);
  finishSend({ connectorId: c.id, internal: null });
  try {
    const health = await pending;
    assert.equal(fetched, 0);
    assert.equal(health.ok, false);
    assert.equal(health.inference_tested, false);
  } finally {
    registry.setKilled(c.id, false);
  }
});

test("failedInference classe la région non supportée sans exposer la sortie fournisseur", () => {
  const health = registry.failedInference(
    { ok: true, detail: "préflight neutre", available: true, authenticated: null },
    new Error("User location is not supported: secret detail"),
    false,
  );
  assert.equal(health.detail, "Inférence testée : région réseau non prise en charge.");
  assert.doesNotMatch(health.detail, /secret/u);
});

test("le GET de monitoring ne relance jamais les inférences payantes", () => {
  const source = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  const route = source.slice(
    source.indexOf('app.get("/api/health/agents"'),
    source.indexOf("// PR-HEALTH-MONITOR"),
  );
  assert.match(route, /connectorInfo\(connector, connector\.tier < 2\)/u);
  assert.doesNotMatch(route, /probeAllConnectorInfo\(\)/u);
  assert.doesNotMatch(route, /probeConnectorInference\(/u);
});

test("un préflight positif reste non opérationnel tant que l'inférence n'est pas testée", async () => {
  const info = await registry.connectorInfo(connector(), true);
  assert.deepEqual(info.health, {
    ok: false,
    available: true,
    authenticated: null,
    inference_tested: false,
    failed: false,
    detail: "Disponible, inférence non testée.",
  });
});

test("une réponse témoin par le vrai chemin rend le connecteur opérationnel", async () => {
  const c = connector();
  const health = await registry.probeConnectorInference(c, { timeoutMs: 100 });
  assert.equal(health.ok, true);
  assert.equal(health.available, true);
  assert.equal(health.authenticated, true);
  assert.equal(health.inference_tested, true);
  assert.equal(health.failed, false);
  assert.match(health.tested_at ?? "", /^\d{4}-\d{2}-\d{2}T/u);
  assert.equal(registry.isConnectorOperational(c), true);
});

test("le roster Direct réel passe de 8 à 7 dès qu'une inférence échoue", () => {
  const roster = registry.listConnectors().filter((c) => !c.hideFromCouncil);
  assert.equal(roster.length, 8);
  for (const c of roster) registry.markConnectorInferenceSuccess(c);
  assert.deepEqual(
    registry.getOperationalConnectors().map((c) => c.id),
    roster.map((c) => c.id),
  );

  const gemini = roster.find((c) => c.id === "gemini");
  assert.ok(gemini);
  registry.markConnectorInferenceFailure(gemini, new Error("provider failure"));
  assert.equal(registry.getOperationalConnectors().length, 7);
  assert.equal(registry.getOperationalConnectors().some((c) => c.id === "gemini"), false);
});

test("un succès expiré redevient non testé et non routable", async () => {
  const c = connector();
  const health = await registry.probeConnectorInference(c, { timeoutMs: 100 });
  health.tested_at = new Date(Date.now() - registry.INFERENCE_HEALTH_TTL_MS - 1).toISOString();
  assert.equal(registry.isConnectorOperational(c), false);
  const info = await registry.connectorInfo(c, true);
  assert.equal(info.health?.ok, false);
  assert.equal(info.health?.inference_tested, false);
  assert.equal(info.health?.failed, false);
});

test("un modèle invalide échoue au préflight sans prétendre avoir testé l'inférence", async () => {
  const health = await registry.probeConnectorInference(connector({
    preflight: {
      ok: false,
      available: true,
      authenticated: null,
      inference_tested: false,
      failed: true,
      detail: "Modèle configuré absent.",
    },
  }), { timeoutMs: 100 });
  assert.equal(health.ok, false);
  assert.equal(health.available, true);
  assert.equal(health.authenticated, null);
  assert.equal(health.inference_tested, false);
  assert.equal(health.failed, true);
  assert.match(health.detail, /Modèle configuré absent/u);
});

test("un échec d'inférence générique ne fabrique pas un diagnostic d'identité", async () => {
  const health = await registry.probeConnectorInference(connector({
    error: new Error("Agent execution terminated due to error."),
  }), { timeoutMs: 100 });
  assert.equal(health.ok, false);
  assert.equal(health.available, true);
  assert.equal(health.authenticated, null);
  assert.equal(health.inference_tested, true);
  assert.equal(health.failed, true);
});

test("un refus d'authentification explicite est distingué d'un modèle invalide", async () => {
  const health = await registry.probeConnectorInference(connector({
    error: new Error("not logged in"),
  }), { timeoutMs: 100 });
  assert.equal(health.authenticated, false);
  assert.equal(health.needsLogin, true);
  assert.equal(health.inference_tested, true);
  assert.equal(health.failed, true);
});

for (const marker of [
  "UNAUTHENTICATED",
  "invalid_grant",
  "session expired",
  "credentials revoked",
]) {
  test(`le marqueur explicite ${marker} invalide l'authentification sans exposer le détail`, async () => {
    const health = await registry.probeConnectorInference(connector({
      error: new Error(marker),
    }), { timeoutMs: 100 });
    assert.equal(health.authenticated, false);
    assert.equal(health.needsLogin, true);
    assert.equal(health.inference_tested, true);
    assert.equal(health.failed, true);
    assert.doesNotMatch(health.detail, new RegExp(marker, "iu"));
  });
}

test("un 403 générique ne prouve pas que la session appartient au mauvais compte", async () => {
  const health = await registry.probeConnectorInference(connector({
    error: new Error("HTTP 403 permission denied"),
  }), { timeoutMs: 100 });
  assert.equal(health.authenticated, null);
  assert.equal(health.needsLogin, undefined);
  assert.equal(health.inference_tested, true);
  assert.equal(health.failed, true);
});

test("la sonde est bornée et annule le vrai chemin", async () => {
  const started = Date.now();
  const health = await registry.probeConnectorInference(connector({ waitForAbort: true }), {
    timeoutMs: 20,
  });
  assert.equal(health.ok, false);
  assert.equal(health.inference_tested, true);
  assert.equal(health.failed, true);
  assert.ok(Date.now() - started < 500);
});

test("un échec runtime invalide immédiatement un succès de sonde en cache", async () => {
  const c = connector();
  await registry.probeConnectorInference(c, { timeoutMs: 100 });
  assert.equal(registry.isConnectorOperational(c), true);
  registry.markConnectorInferenceFailure(c, new Error("401 unauthorized"));
  assert.equal(registry.isConnectorOperational(c), false);
  const info = await registry.connectorInfo(c, false);
  assert.equal(info.health?.authenticated, false);
  assert.equal(info.health?.inference_tested, true);
  assert.equal(info.health?.failed, true);
});

test("un échec runtime générique invalide aussi l'ancienne preuve d'authentification", async () => {
  const c = connector();
  await registry.probeConnectorInference(c, { timeoutMs: 100 });
  registry.markConnectorInferenceFailure(c, new Error("provider failure"));
  const info = await registry.connectorInfo(c, false);
  assert.equal(info.health?.authenticated, null);
  assert.equal(info.health?.inference_tested, true);
  assert.equal(info.health?.failed, true);
});

test("un témoin partiel suivi d'un échec terminal ne vaut jamais succès", async () => {
  const health = await registry.probeConnectorInference(connector({ failAfterReply: true }), {
    timeoutMs: 100,
  });
  assert.equal(health.ok, false);
  assert.equal(health.inference_tested, true);
  assert.equal(health.failed, true);
});

test("la sonde exige la réponse témoin exacte, pas sa simple présence", async () => {
  const health = await registry.probeConnectorInference(connector({
    reply: "Erreur fournisseur autour de BOBY_HEALTH_OK",
  }), { timeoutMs: 100 });
  assert.equal(health.ok, false);
  assert.equal(health.inference_tested, true);
  assert.equal(health.failed, true);
});

test("deux demandes concurrentes partagent une seule inférence par connecteur", async () => {
  let sends = 0;
  const c = connector({ onSend: () => { sends++; } });
  const [first, second] = await Promise.all([
    registry.probeConnectorInference(c, { timeoutMs: 100 }),
    registry.probeConnectorInference(c, { timeoutMs: 100 }),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(sends, 1);
});

test("une sonde explicite réconcilie le cache avec le circuit breaker", async () => {
  const c = connector();
  await registry.probeConnectorInference(c, { timeoutMs: 100 });
  breaker.recordFailure(c.id, new Error("failure 1"));
  breaker.recordFailure(c.id, new Error("failure 2"));
  breaker.recordFailure(c.id, new Error("failure 3"));
  assert.equal(breaker.getBreakerState(c.id).state, "open");
  assert.equal(registry.isConnectorOperational(c), false);
  assert.equal((await registry.connectorInfo(c, false)).health?.ok, false);

  const recovered = await registry.probeConnectorInference(c, { timeoutMs: 100 });
  assert.equal(recovered.ok, true);
  assert.equal(breaker.getBreakerState(c.id).state, "closed");
  assert.equal(registry.isConnectorOperational(c), true);
});

test("un cooldown rend le cache réussi non opérationnel dans le registre et l'UI", async () => {
  const c = connector();
  await registry.probeConnectorInference(c, { timeoutMs: 100 });
  registry.setCooldown(c.id, Date.now() + 10_000);
  try {
    assert.equal(registry.isConnectorOperational(c), false);
    const info = await registry.connectorInfo(c, false);
    assert.equal(info.health?.ok, false);
    assert.equal(info.health?.failed, true);
    assert.ok((info.health?.cooldownUntil ?? 0) > Date.now());
  } finally {
    registry.clearCooldown(c.id);
  }
});

test("désactiver puis réactiver exige une nouvelle sonde", async () => {
  const c = connector();
  await registry.probeConnectorInference(c, { timeoutMs: 100 });
  registry.setKilled(c.id, true);
  registry.setKilled(c.id, false);
  assert.equal(registry.isConnectorOperational(c), false);
});

test("une erreur non-Error reste un échec fournisseur non catégorisé", async () => {
  const health = await registry.probeConnectorInference(connector({
    error: "provider exploded",
  }), { timeoutMs: 100 });
  assert.deepEqual({
    ok: health.ok,
    available: health.available,
    authenticated: health.authenticated,
    inference_tested: health.inference_tested,
    failed: health.failed,
    needsLogin: health.needsLogin,
    detail: health.detail,
  }, {
    ok: false,
    available: true,
    authenticated: null,
    inference_tested: true,
    failed: true,
    needsLogin: undefined,
    detail: "Inférence testée : échec fournisseur non catégorisé.",
  });
});

test("une exception de préflight est normalisée en état fermé", async () => {
  const c = connector();
  c.healthCheck = async () => { throw new Error("local preflight failure"); };
  const health = await registry.probeConnectorInference(c, { timeoutMs: 100 });
  assert.deepEqual(health, {
    ok: false,
    available: false,
    authenticated: null,
    inference_tested: false,
    failed: true,
    detail: "Préflight du connecteur en échec.",
  });
  assert.equal(registry.isConnectorOperational(c), false);
});

test("isFreshSuccessfulInference vérifie toutes les frontières temporelles", () => {
  const now = Date.parse("2026-09-03T12:00:00.000Z");
  const base = {
    ok: true,
    detail: "inférence fraîche",
    inference_tested: true,
    tested_at: new Date(now).toISOString(),
  };
  assert.equal(registry.isFreshSuccessfulInference(base, now), true);
  assert.equal(registry.isFreshSuccessfulInference({
    ...base,
    tested_at: new Date(now - registry.INFERENCE_HEALTH_TTL_MS).toISOString(),
  }, now), true);
  assert.equal(registry.isFreshSuccessfulInference({
    ...base,
    tested_at: new Date(now - registry.INFERENCE_HEALTH_TTL_MS - 1).toISOString(),
  }, now), false);
  assert.equal(registry.isFreshSuccessfulInference({
    ...base,
    tested_at: new Date(now + 1).toISOString(),
  }, now), false);
  assert.equal(registry.isFreshSuccessfulInference({ ...base, tested_at: "not-a-date" }, now), false);
  assert.equal(registry.isFreshSuccessfulInference({ ok: true, detail: "non testée", inference_tested: false }, now), false);
});

test("la sonde impose un timeout positif même si zéro est demandé", async () => {
  const started = Date.now();
  const health = await registry.probeConnectorInference(connector({ waitForAbort: true }), {
    timeoutMs: 0,
  });
  assert.equal(health.ok, false);
  assert.equal(health.detail, "Inférence testée : délai dépassé.");
  assert.ok(Date.now() - started < 500);
});

test("connectorInfo synthétise un état complet pendant un cooldown sans cache", async () => {
  const c = connector();
  const until = Date.now() + 10_000;
  registry.setCooldown(c.id, until);
  try {
    const info = await registry.connectorInfo(c, false);
    assert.deepEqual(info.health, {
      ok: false,
      available: false,
      authenticated: null,
      inference_tested: false,
      failed: true,
      detail: "Connecteur en cooldown.",
      cooldownUntil: until,
    });
  } finally {
    registry.clearCooldown(c.id);
  }
});

test("connectorInfo ferme proprement une exception de healthCheck", async () => {
  const c = connector();
  c.healthCheck = async () => { throw "preflight string failure"; };
  const info = await registry.connectorInfo(c, true);
  assert.deepEqual(info.health, {
    ok: false,
    available: false,
    authenticated: null,
    inference_tested: false,
    failed: true,
    detail: "Préflight du connecteur en échec.",
  });
});

test("probeAll parcourt tout le registre sans inférence si les préflights échouent", async () => {
  const connectors = registry.listConnectors();
  const originals = connectors.map((c) => c.healthCheck);
  try {
    for (const c of connectors) {
      c.healthCheck = async () => ({ ok: false, detail: "préflight fixture fermé" });
    }
    const infos = await registry.probeAllConnectorInfo();
    assert.equal(infos.length, connectors.length);
    assert.ok(infos.every((info) => info.health?.ok === false));
    assert.ok(infos.every((info) => info.health?.inference_tested === false));
  } finally {
    connectors.forEach((c, index) => { c.healthCheck = originals[index]!; });
  }
});

test("reconnexion : un préflight positif remplace le préflight négatif mémorisé", async () => {
  let connecté = false;
  const c = connector();
  c.healthCheck = async () => connecté
    ? { ok: true, available: true, authenticated: true, inference_tested: false, failed: false, detail: "connecté" }
    : { ok: false, available: true, authenticated: false, inference_tested: false, failed: true, needsLogin: true, detail: "à reconnecter" };
  const avant = await registry.connectorInfo(c, true);
  assert.equal(avant.health?.needsLogin, true);
  assert.equal(avant.request_ready, false);
  connecté = true;
  const après = await registry.connectorInfo(c, true);
  assert.equal(après.health?.needsLogin, undefined);
  assert.equal(après.health?.authenticated, true);
  assert.equal(après.health?.failed, false);
  assert.equal(après.request_ready, true);
  assert.notEqual((await registry.connectorInfo(c, false)).health?.needsLogin, true);
});

test("un préflight positif n'efface pas un vrai échec d'inférence", async () => {
  const c = connector();
  registry.markConnectorInferenceFailure(c, new Error("401 unauthorized"));
  const info = await registry.connectorInfo(c, true);
  assert.equal(info.health?.inference_tested, true);
  assert.equal(info.health?.failed, true);
  assert.equal(info.request_ready, false);
});

test("Kimi ne redevient pas prête après un échec réel malgré un CLI disponible", async () => {
  const kimi = connector({ id: "kimi", error: new Error("unknown option --print") });
  registry.markConnectorInferenceSuccess(kimi);
  const health = await registry.probeConnectorInference(kimi);
  assert.equal(health.ok, false);
  const info = await registry.connectorInfo(kimi);
  assert.equal(info.request_ready, false);
  assert.equal(info.health?.failed, true);
});
