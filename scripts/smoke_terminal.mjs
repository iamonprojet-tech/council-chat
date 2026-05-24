#!/usr/bin/env node
// PR-UX-V2 — Smoke test runtime du terminal intégré.
//
// 1. Démarre app.inject() (pas de listen réseau)
// 2. Crée une session via POST /api/terminal/sessions
// 3. Vérifie GET /api/terminal/status
// 4. Skip WS test (app.inject ne supporte pas le upgrade) — voir test
//    unitaire séparé pour le bridge stdio.
//
// Exit 0 si OK, exit 1 sinon.

process.env.BOBY_TERMINAL_ENABLED = "1";
process.env.COUNCIL_PORT = "8788"; // évite collision avec le service prod
process.env.BOBY_DB_PATH = "/tmp/boby-smoke-terminal.sqlite";

const { buildApp } = await import("../src/server/app.ts");
const { ensureAuthToken } = await import("../src/server/auth.ts");

const authBoot = ensureAuthToken();
const { app } = await buildApp({ port: 8788 });

// Auth : crée une session ad-hoc.
const { createAuthSession } = await import("../src/server/db.ts");
const session = createAuthSession(7 * 24 * 3600);

async function check(label, cond, detail = "") {
  if (cond) {
    console.log(`  ✓ ${label}`);
    return true;
  } else {
    console.error(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
    process.exitCode = 1;
    return false;
  }
}

const origin = `http://127.0.0.1:8788`;
const headers = {
  cookie: `hermes_session=${session.id}`,
  origin,
};

// 1) GET status
const status = await app.inject({ method: "GET", url: "/api/terminal/status", headers });
check("GET /api/terminal/status → 200", status.statusCode === 200, `status=${status.statusCode}`);
const statusJson = JSON.parse(status.payload);
check("status.enabled = true", statusJson.enabled === true);
check("status.dangerousAllowed = false", statusJson.dangerousAllowed === false);

// 2) POST sessions
const create = await app.inject({
  method: "POST",
  url: "/api/terminal/sessions",
  headers: { ...headers, "content-type": "application/json" },
  payload: { cols: 80, rows: 24 },
});
check("POST /api/terminal/sessions → 201", create.statusCode === 201, `status=${create.statusCode} body=${create.payload}`);
const createJson = create.statusCode === 201 ? JSON.parse(create.payload) : {};
check("réponse contient sessionId", typeof createJson.sessionId === "string" && createJson.sessionId.length > 0);
check("réponse contient startCwd", typeof createJson.startCwd === "string" && createJson.startCwd.length > 0);

// 3) Cleanup : ferme la session pty (sinon /bin/bash zombi).
if (createJson.sessionId) {
  const { closeTerminalSession } = await import("../src/server/services/terminal_pty.ts");
  closeTerminalSession(createJson.sessionId, "smoke", "smoke-cleanup");
}

await app.close();
console.log("\n  Terminal smoke OK\n");
