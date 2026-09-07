// Launcher E2E laboratoire : env figé AVANT tout import applicatif.
// buildApp + listen uniquement. Pas de .env, MCP bootstrap, Telegram,
// mémoire, pipeline, ni index.ts.

import { mkdirSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

const REQUIRED_ABS = [
  "BOBY_DB_PATH",
  // BOBY-AUDIT-0009 : exigée au même titre que les autres racines, sinon le
  // laboratoire retombe sur `<cwd>/data`, c'est-à-dire les données de production.
  "BOBY_DATA_ROOT",
  "BOBY_KEYCHAIN_FILE",
  "BOBY_EDITOR_ROOT",
  "BOBY_LOG_DIR",
  "BOBY_AUDIT_JSONL_PATH",
  "BOBY_WORKFLOWS_DIR",
  "BOBY_MEDIA_DIR",
  "BOBY_PROJECTS_ROOT",
  "BOBY_WEB_DIST_DIR",
];

const FORBIDDEN = [
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_ALLOWED_CHAT_IDS",
  "OPENROUTER_API_KEY",
  "ANTHROPIC_API_KEY",
  "COMPOSIO_API_KEY",
  "TAVILY_API_KEY",
  "E2B_API_KEY",
  "FAL_KEY",
  "BOBY_GATEWAY_KEY",
];

const FILE_KEYS = new Set(["BOBY_KEYCHAIN_FILE", "BOBY_AUDIT_JSONL_PATH", "BOBY_DB_PATH"]);

function applyLabEnv() {
  if (process.env.NODE_ENV === "production") {
    throw new Error("launcher e2e interdit en NODE_ENV=production");
  }
  for (const name of FORBIDDEN) {
    if (process.env[name]) {
      throw new Error(`${name} interdit dans le launcher e2e`);
    }
  }
  for (const name of REQUIRED_ABS) {
    const value = process.env[name];
    if (typeof value !== "string" || value.length === 0 || !isAbsolute(value)) {
      throw new Error(`${name} doit être un chemin de fichier absolu`);
    }
  }
  const port = Number(process.env.COUNCIL_PORT);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error("COUNCIL_PORT invalide");
  }
  process.env.NODE_ENV = "test";
  process.env.COUNCIL_COOKIE_SECURE = "false";
  process.env.BOBY_MEMORY_V2_BOOT_INDEX = "0";
  process.env.BOBY_EVAL_MODE = "0";
  return port;
}

function prepareLabFilesystem() {
  for (const name of REQUIRED_ABS) {
    const value = process.env[name];
    const dir = FILE_KEYS.has(name) ? dirname(value) : value;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

const port = applyLabEnv();
prepareLabFilesystem();

const { buildApp } = await import("../../src/server/app.ts");
const { app } = await buildApp({
  port,
  labIsolated: true,
  staticRoot: process.env.BOBY_WEB_DIST_DIR,
});
await app.listen({ port, host: "127.0.0.1" });

async function shutdown() {
  await app.close();
  process.exit(0);
}
process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });
