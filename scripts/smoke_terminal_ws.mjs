#!/usr/bin/env node
// PR-UX-V2 — Smoke E2E du WebSocket terminal.
//
// Démarre un vrai serveur (listen) sur port aléatoire, ouvre une session via
// REST puis une WS sur /ws/terminal/:id, envoie `echo hello\r`, attend l'echo
// dans le PTY output, vérifie qu'un `rm -rf /\r` est bloqué.
//
// Exit 0 si OK, 1 sinon.

import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";

process.env.BOBY_TERMINAL_ENABLED = "1";
process.env.COUNCIL_PORT = "0"; // dynamic
process.env.BOBY_DB_PATH = "/tmp/boby-smoke-terminal-ws.sqlite";

const { buildApp } = await import("../src/server/app.ts");
const { ensureAuthToken } = await import("../src/server/auth.ts");
const { createAuthSession } = await import("../src/server/db.ts");

ensureAuthToken();
const { app } = await buildApp({ port: 0 });
await app.listen({ port: 0, host: "127.0.0.1" });
const addr = app.server.address();
const port = typeof addr === "object" && addr ? addr.port : 0;
const origin = `http://127.0.0.1:${port}`;
const session = createAuthSession(7 * 24 * 3600);
const cookie = `hermes_session=${session.id}`;

let exitCode = 0;
function check(label, cond) {
  if (cond) console.log(`  ✓ ${label}`);
  else {
    console.error(`  ✗ ${label}`);
    exitCode = 1;
  }
}

// 1) POST session
const createResp = await fetch(`${origin}/api/terminal/sessions`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie, origin },
  body: JSON.stringify({ cols: 80, rows: 24 }),
});
check("POST /api/terminal/sessions → 201", createResp.status === 201);
const { sessionId } = await createResp.json();

// 2) WS
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/terminal/${sessionId}`, {
  headers: { cookie, origin },
});

let receivedOutput = "";
let blockedFrame = null;

ws.on("message", (raw) => {
  let f;
  try { f = JSON.parse(raw.toString()); } catch { return; }
  if (f.type === "output" && typeof f.data === "string") {
    receivedOutput += f.data;
  } else if (f.type === "blocked") {
    blockedFrame = f;
  }
});

await new Promise((resolve, reject) => {
  ws.once("open", resolve);
  ws.once("error", reject);
  setTimeout(() => reject(new Error("WS open timeout")), 5000);
});

// Envoie une commande safe : echo XYZHELLO\n
ws.send(JSON.stringify({ type: "input", data: "echo XYZHELLO\n" }));
// Laisser bash répondre
for (let i = 0; i < 30 && !/XYZHELLO/.test(receivedOutput); i++) {
  await sleep(100);
}
check("echo XYZHELLO sortie reçue", /XYZHELLO/.test(receivedOutput));

// Envoie une commande dangereuse
ws.send(JSON.stringify({ type: "input", data: "sudo whoami\n" }));
for (let i = 0; i < 30 && !blockedFrame; i++) {
  await sleep(100);
}
check("sudo bloqué par sandbox", blockedFrame && blockedFrame.pattern === "sudo");

ws.close();
await app.close();
console.log(exitCode === 0 ? "\n  Terminal WS smoke OK\n" : "\n  Terminal WS smoke FAIL\n");
process.exit(exitCode);
