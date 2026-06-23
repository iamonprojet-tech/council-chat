// Tests du gateway d'injection d'auth Anthropic (P0 runner sandboxé).
// On simule l'upstream api.anthropic.com par un serveur http local (mock) et on
// prouve : clé réelle injectée, auth cliente strippée, /v1 only, corps relayé,
// refus sans clé. La VRAIE clé n'est jamais connue du client.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAuthGateway, startAuthGatewayFromEnv } from "./auth_gateway.ts";

const REAL_KEY = "sk-ant-REAL-secret-key";
const DUMMY_KEY = "sk-ant-DUMMY-from-container";

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)));
}
function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

interface CapturedReq {
  method: string;
  path: string;
  headers: NodeJS.Dict<string | string[]>;
  body: string;
}

/** Upstream mock : capture la requête reçue et renvoie une réponse connue. */
function startMockUpstream(): Promise<{ server: Server; port: number; last: () => CapturedReq | null }> {
  let last: CapturedReq | null = null;
  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => {
      last = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, echo: "upstream-hit" }));
    });
  });
  return listen(server).then((port) => ({ server, port, last: () => last }));
}

function call(
  port: number,
  path: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: opts.method ?? "GET", headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c as Buffer));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
      },
    );
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

test("refuse de démarrer sans clé réelle", () => {
  assert.throws(() => createAuthGateway({ apiKey: "" }), /apiKey manquante/);
  assert.throws(() => createAuthGateway({ apiKey: "   " }), /apiKey manquante/);
});

test("injecte la VRAIE clé, strippe l'auth cliente, relaie corps + réponse", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    const r = await call(gwPort, "/v1/messages", {
      method: "POST",
      headers: { "x-api-key": DUMMY_KEY, authorization: "Bearer leak-me", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude", messages: [] }),
    });
    assert.equal(r.status, 200);
    assert.match(r.body, /upstream-hit/);

    const seen = up.last();
    assert.ok(seen, "upstream a reçu la requête");
    // La vraie clé est injectée…
    assert.equal(seen!.headers["x-api-key"], REAL_KEY);
    // …et la clé factice / l'authorization du client n'arrivent JAMAIS à l'upstream.
    assert.notEqual(seen!.headers["x-api-key"], DUMMY_KEY);
    assert.equal(seen!.headers["authorization"], undefined);
    // anthropic-version injectée par défaut.
    assert.equal(seen!.headers["anthropic-version"], "2023-06-01");
    // corps + méthode + path relayés.
    assert.equal(seen!.method, "POST");
    assert.equal(seen!.path, "/v1/messages");
    assert.match(seen!.body, /"model":"claude"/);
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("runToken : 401 sans token, 200 avec, et le token ne fuit pas upstream", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    runToken: "run-secret-123",
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    // Sans token → 401, upstream jamais touché.
    const noTok = await call(gwPort, "/v1/messages", { method: "POST", body: "{}" });
    assert.equal(noTok.status, 401);
    assert.equal(up.last(), null);

    // Avec le bon token → 200, et le token n'est PAS relayé à l'upstream.
    const ok = await call(gwPort, "/v1/messages", {
      method: "POST",
      headers: { "x-boby-gateway-token": "run-secret-123" },
      body: "{}",
    });
    assert.equal(ok.status, 200);
    assert.equal(up.last()!.headers["x-boby-gateway-token"], undefined);
    assert.equal(up.last()!.headers["x-api-key"], REAL_KEY);
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("auth via x-api-key=runToken (compat claude natif) → 200 + vraie clé injectée", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    runToken: "rt-xyz",
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    // claude natif envoie x-api-key = le token run (la « clé factice » du container).
    const ok = await call(gwPort, "/v1/messages", {
      method: "POST",
      headers: { "x-api-key": "rt-xyz", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(ok.status, 200);
    // L'upstream reçoit la VRAIE clé (le token run a servi à authentifier, pas à appeler).
    assert.equal(up.last()!.headers["x-api-key"], REAL_KEY);

    // Mauvais token via x-api-key → 401.
    const bad = await call(gwPort, "/v1/messages", {
      method: "POST",
      headers: { "x-api-key": "wrong-token" },
      body: "{}",
    });
    assert.equal(bad.status, 401);
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("strippe les en-têtes de réponse sensibles (set-cookie, x-api-key)", async () => {
  const upstream = createServer((_req, res) => {
    res.setHeader("set-cookie", "sess=leak");
    res.setHeader("x-api-key", "ne-doit-pas-passer");
    res.setHeader("x-ok", "fine");
    res.writeHead(200);
    res.end("ok");
  });
  const upPort = await listen(upstream);
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    upstreamHost: "127.0.0.1",
    upstreamPort: upPort,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    const headers: NodeJS.Dict<string | string[]> = await new Promise((resolve) => {
      const r = request({ host: "127.0.0.1", port: gwPort, path: "/v1/x" }, (res) => {
        res.resume();
        resolve(res.headers);
      });
      r.end();
    });
    assert.equal(headers["set-cookie"], undefined);
    assert.equal(headers["x-api-key"], undefined);
    assert.equal(headers["x-ok"], "fine");
  } finally {
    await close(gw);
    await close(upstream);
  }
});

test("refuse upstreamInsecureHttp vers api.anthropic.com (clé en clair)", () => {
  assert.throws(() => createAuthGateway({ apiKey: REAL_KEY, upstreamInsecureHttp: true }), /clair/);
  assert.throws(
    () => createAuthGateway({ apiKey: REAL_KEY, upstreamHost: "api.anthropic.com", upstreamInsecureHttp: true }),
    /clair/,
  );
});

test("startAuthGatewayFromEnv exige le token run (fail-closed)", () => {
  assert.throws(() => startAuthGatewayFromEnv({ ANTHROPIC_API_KEY: REAL_KEY }), /BOBY_AUTH_GATEWAY_TOKEN/);
});

test("quota run-scopé : 429 au-delà de maxRequests", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    maxRequests: 2,
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    assert.equal((await call(gwPort, "/v1/messages", { method: "POST", body: "{}" })).status, 200);
    assert.equal((await call(gwPort, "/v1/messages", { method: "POST", body: "{}" })).status, 200);
    const third = await call(gwPort, "/v1/messages", { method: "POST", body: "{}" });
    assert.equal(third.status, 429); // quota dépassé
  } finally {
    await close(gw);
    await close(up.server);
  }
});

/** Upstream mock qui renvoie une SÉQUENCE de statuts (un par requête reçue). */
function startSeqUpstream(statuses: number[]): Promise<{ server: Server; port: number; count: () => number }> {
  let i = 0;
  const server = createServer((req: IncomingMessage, res) => {
    req.resume();
    req.on("end", () => {
      const st = statuses[Math.min(i, statuses.length - 1)];
      i++;
      res.writeHead(st, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: st < 400 }));
    });
  });
  return listen(server).then((port) => ({ server, port, count: () => i }));
}

test("retry : 500 transitoire rejoué → finit en 200", async () => {
  const up = await startSeqUpstream([500, 500, 200]);
  const gw = createAuthGateway({
    apiKey: REAL_KEY, maxRetries: 2, retryDelayMs: 1,
    upstreamHost: "127.0.0.1", upstreamPort: up.port, upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    const r = await call(gwPort, "/v1/messages", { method: "POST", body: "{}" });
    assert.equal(r.status, 200);
    assert.equal(up.count(), 3); // 2 retries puis succès
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("retry : épuisé sur 500 persistant → renvoie le 500", async () => {
  const up = await startSeqUpstream([500]);
  const gw = createAuthGateway({
    apiKey: REAL_KEY, maxRetries: 1, retryDelayMs: 1,
    upstreamHost: "127.0.0.1", upstreamPort: up.port, upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    const r = await call(gwPort, "/v1/messages", { method: "POST", body: "{}" });
    assert.equal(r.status, 500);
    assert.equal(up.count(), 2); // 1 essai + 1 retry
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("413 si le corps dépasse maxBodyBytes (upstream jamais touché)", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY, maxBodyBytes: 10,
    upstreamHost: "127.0.0.1", upstreamPort: up.port, upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    const r = await call(gwPort, "/v1/messages", { method: "POST", body: "x".repeat(100) });
    assert.equal(r.status, 413);
    assert.equal(up.last(), null);
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("startAuthGatewayFromEnv lit la clé depuis ANTHROPIC_API_KEY_FILE (hors docker inspect)", async () => {
  const f = join(mkdtempSync(join(tmpdir(), "gwkey-")), "key");
  writeFileSync(f, REAL_KEY + "\n");
  // Pas de ANTHROPIC_API_KEY en env → si la clé n'était pas lue du fichier,
  // createAuthGateway throw "apiKey manquante". On arrive ici => fichier lu.
  const srv = startAuthGatewayFromEnv({ ANTHROPIC_API_KEY_FILE: f, BOBY_AUTH_GATEWAY_TOKEN: "t", BOBY_AUTH_GATEWAY_PORT: "0" });
  assert.ok(srv);
  await close(srv);
});

test("403 hors /v1 — l'upstream n'est jamais touché", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    const r = await call(gwPort, "/admin/secrets", { method: "GET" });
    assert.equal(r.status, 403);
    assert.equal(up.last(), null, "upstream NON contacté pour un path hors /v1");
  } finally {
    await close(gw);
    await close(up.server);
  }
});

// ── Voie OpenAI / codex (authScheme bearer) ──────────────────────────────────

test("authScheme bearer : injecte Authorization Bearer, pas de x-api-key ni anthropic-version (codex)", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    authScheme: "bearer",
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    const r = await call(gwPort, "/v1/responses", {
      method: "POST",
      headers: { authorization: "Bearer dummy-cage-token", "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-5", input: "hi" }),
    });
    assert.equal(r.status, 200);
    const seen = up.last();
    assert.ok(seen, "upstream a reçu la requête");
    // La VRAIE clé est injectée en Bearer ; la clé factice du client n'arrive jamais.
    assert.equal(seen!.headers["authorization"], `Bearer ${REAL_KEY}`);
    assert.equal(seen!.headers["x-api-key"], undefined); // pas de x-api-key en mode bearer
    assert.equal(seen!.headers["anthropic-version"], undefined); // header Anthropic non envoyé à OpenAI
    assert.equal(seen!.path, "/v1/responses");
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("runToken via Authorization Bearer (codex natif) → 200 + vraie clé ; mauvais/sans préfixe → 401", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    runToken: "rt-codex",
    authScheme: "bearer",
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    // codex natif : OPENAI_API_KEY (= token run, clé factice) envoyé en Authorization: Bearer.
    const ok = await call(gwPort, "/v1/responses", {
      method: "POST",
      headers: { authorization: "Bearer rt-codex" },
      body: "{}",
    });
    assert.equal(ok.status, 200);
    assert.equal(up.last()!.headers["authorization"], `Bearer ${REAL_KEY}`);

    // Mauvais token → 401.
    const bad = await call(gwPort, "/v1/responses", {
      method: "POST",
      headers: { authorization: "Bearer wrong" },
      body: "{}",
    });
    assert.equal(bad.status, 401);

    // Token correct mais SANS préfixe "Bearer " → refus (pas de match laxiste).
    const noPrefix = await call(gwPort, "/v1/responses", {
      method: "POST",
      headers: { authorization: "rt-codex" },
      body: "{}",
    });
    assert.equal(noPrefix.status, 401);
  } finally {
    await close(gw);
    await close(up.server);
  }
});

test("startAuthGatewayFromEnv : upstream hors allow-list REFUSÉ (anti-SSRF/open-relay §9)", () => {
  assert.throws(
    () =>
      startAuthGatewayFromEnv({
        ANTHROPIC_API_KEY: REAL_KEY,
        BOBY_AUTH_GATEWAY_TOKEN: "t",
        BOBY_AUTH_GATEWAY_UPSTREAM_HOST: "evil.example.com",
      }),
    /non autorisé/,
  );
});

test("startAuthGatewayFromEnv : upstream api.openai.com + bearer accepté (allow-list) + clé via OPENAI_API_KEY", async () => {
  const srv = startAuthGatewayFromEnv({
    OPENAI_API_KEY: REAL_KEY,
    BOBY_AUTH_GATEWAY_TOKEN: "t",
    BOBY_AUTH_GATEWAY_PORT: "0",
    BOBY_AUTH_GATEWAY_UPSTREAM_HOST: "api.openai.com",
    BOBY_AUTH_GATEWAY_AUTH_SCHEME: "bearer",
  });
  assert.ok(srv);
  await close(srv);
});

test("createAuthGateway : refuse un upstream HTTPS hors allow-list (allow-list dans la primitive)", () => {
  // HTTPS vers un host arbitraire → refus (plus de relais ouvert au niveau constructeur).
  assert.throws(() => createAuthGateway({ apiKey: REAL_KEY, upstreamHost: "evil.example.com" }), /non autorisé/);
  // Un host de TEST reste possible via le chemin http-clair (cantonné aux tests locaux).
  const gw = createAuthGateway({ apiKey: REAL_KEY, upstreamHost: "127.0.0.1", upstreamInsecureHttp: true });
  assert.ok(gw);
  gw.close();
});

test("authScheme bearer : route restreinte à /v1/responses (codex) — autre /v1/* → 403 sans toucher l'upstream", async () => {
  const up = await startMockUpstream();
  const gw = createAuthGateway({
    apiKey: REAL_KEY,
    authScheme: "bearer",
    upstreamHost: "127.0.0.1",
    upstreamPort: up.port,
    upstreamInsecureHttp: true,
  });
  const gwPort = await listen(gw);
  try {
    // Blast-radius borné : une cage codex compromise ne peut PAS taper /v1/files, /v1/models…
    const blocked = await call(gwPort, "/v1/chat/completions", { method: "POST", body: "{}" });
    assert.equal(blocked.status, 403);
    assert.equal(up.last(), null, "upstream NON touché pour une route hors allow-list bearer");
    // La route legit de codex (responses) passe.
    assert.equal((await call(gwPort, "/v1/responses", { method: "POST", body: "{}" })).status, 200);
    assert.equal(up.last()!.path, "/v1/responses");
  } finally {
    await close(gw);
    await close(up.server);
  }
});
