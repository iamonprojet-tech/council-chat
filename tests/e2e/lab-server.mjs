// Launcher E2E laboratoire : env figé AVANT tout import applicatif.
// buildApp + listen uniquement. Pas de .env, MCP bootstrap, Telegram,
// mémoire, pipeline, ni index.ts.

import { mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { dirname, isAbsolute, join } from "node:path";

const REQUIRED_ABS = [
  "HOME",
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
  if (process.argv.includes("--enable-classroom")) process.env.BOBY_CLASSROOM_ENABLED = "1";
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

// Opt-in réservé à ce lanceur de test : la frontière fournisseur reste locale.
if (process.argv.includes("--fixture-connector")) {
  const { getConnector, setKilled } = await import("../../src/server/connectors/registry.ts");
  const connector = getConnector("claude");
  if (!connector) throw new Error("connecteur de fixture absent");
  setKilled(connector.id, false);
  connector.healthCheck = async () => ({ ok: true, available: true, authenticated: true, detail: "Fournisseur simulé E2E" });
  connector.sendMessage = async (request) => ({ connectorId: connector.id, sentModel: request.prompt.startsWith("E2E_PROVENANCE_PROBE") ? "sonnet" : request.model, internal: request });
  connector.fetchReply = async function* (handle) {
    if (handle.internal.prompt.startsWith("E2E_ATELIER_PROBE")) {
      const atelier = handle.internal.atelierPath;
      if (!atelier || !readdirSync(join(atelier, "pieces")).some((name) => name.endsWith("-devis.pdf"))) throw new Error("pièce jointe absente de l'atelier");
      writeFileSync(join(atelier, "devis-corrige.pdf"), "%PDF-1.7 nouveau prix 250 EUR adresse 8 rue Neuve");
      yield { delta: "Voici le devis corrigé (fournisseur simulé)." };
      return;
    }
    if (handle.internal.prompt.startsWith("E2E_PROVENANCE_PROBE")) {
      yield { delta: "Réponse locale avec provenance simulée.", provenance: { returnedModel: "claude-sonnet-4-5-20250929", source: "claude-cli", usage: { input_tokens: 10, output_tokens: 4 }, providerEstimatedUsd: 0.002 } };
      return;
    }
    if (handle.internal.prompt.startsWith("E2E_ATTACHMENT_PROBE")) {
      const amount = /<fichier[^>]*>\nTotal facture : (\d+) euros\n<\/fichier>/.exec(handle.internal.prompt)?.[1];
      yield { delta: amount ? `Montant lu dans le document : ${amount} euros.` : "Document absent du prompt fournisseur." };
      return;
    }
    if (handle.internal.prompt.includes("E2E_SCROLL_PROBE")) {
      // Le scénario mesure la saisie pendant le flux, puis l’arrête depuis le bouton du navigateur.
      const { signal } = handle.internal;
      if (!signal) throw new Error("Signal d’arrêt de la fixture manquant");
      for (let i = 0; !signal.aborted; i++) {
        yield { delta: `Avancement du devis ${i}.\n\n` };
        await delay(1000, undefined, { signal });
      }
      return;
    }
    if (handle.internal.prompt.includes("E2E_STOP_PROBE")) {
      yield { delta: "Génération simulée en cours." };
      await delay(10000, undefined, { signal: handle.internal.signal });
    }
    yield { delta: "Réponse locale du fournisseur simulé." };
  };
}

const { buildApp } = await import("../../src/server/app.ts");
const { app } = await buildApp({
  port,
  labIsolated: true,
  staticRoot: process.env.BOBY_WEB_DIST_DIR,
});
if (process.argv.includes("--fixture-decisions")) await (await import("./decision-fixture.mjs")).seedDecisionFixture();
if (process.argv.includes("--fixture-missions")) await (await import("./mission-fixture.mjs")).seedMissionFixture();
await app.listen({ port, host: "127.0.0.1" });

async function shutdown() {
  await app.close();
  process.exit(0);
}
process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });
