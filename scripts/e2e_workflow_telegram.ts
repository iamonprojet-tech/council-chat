#!/usr/bin/env tsx
// Brief 2 v0.91.0 — Test e2e workflow LIVE Telegram.
//
// Lance via doppler run -- tsx scripts/e2e_workflow_telegram.ts depuis le repo
// (utilise les mêmes secrets que boby et la même DB).
//
// Flow:
//   1. Seed telegram credentials (bot_token + default_chat_id) depuis env
//      vers le store chiffré (tools_credentials).
//   2. Plan + execute un workflow 1-step telegram.send_message.
//   3. Vérifie status=done. Bibi reçoit physiquement le message.
//
// SKIP propre si TELEGRAM_BOT_TOKEN absent.

import { storeFields } from "../src/server/integrations/service.ts";
import { createWorkflow } from "../src/server/workflows/store.ts";
import { execute } from "../src/server/workflows/executor.ts";
import { upsertEntry, getEntry } from "../src/server/mcp/gateway/tools_registry.ts";
import { bootstrapIntegrationsTools } from "../src/server/integrations/bootstrap.ts";

const USER = "bibi";

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const allowed = process.env.TELEGRAM_ALLOWED_CHAT_IDS ?? "";
  const chatId = allowed.split(",")[0]?.trim();

  if (!token || !chatId) {
    console.log("SKIP: TELEGRAM_BOT_TOKEN ou TELEGRAM_ALLOWED_CHAT_IDS absent");
    process.exit(0);
  }

  // 1. Seed credentials (idempotent — overwrite si déjà là)
  storeFields(USER, "telegram", {
    bot_token: token,
    default_chat_id: chatId,
  });
  console.log(`seeded telegram credentials for ${USER}`);

  // 2. S'assurer que le tool est dans le registry. Le bootstrap est normalement
  //    fait par boby au boot ; en script direct on force.
  bootstrapIntegrationsTools();
  const entry = getEntry("telegram.send_message");
  if (!entry) {
    // Fallback : upsert direct.
    upsertEntry({
      tool_id: "telegram.send_message",
      server_id: "telegram",
      description: "Telegram send",
      category: "comms",
      capabilities: ["external_write", "credential_required"],
      risk_level: "low",
    });
    console.log("upsert manual telegram.send_message");
  }

  // 3. Plan manuel (pas planGoal heuristique : on veut un cas précis).
  const wf = createWorkflow({
    id: `e2e-telegram-${Date.now()}`,
    user_id: USER,
    title: "e2e Brief 2 v0.91.0",
    goal: "envoyer un message Telegram via workflow live",
    dag: [
      {
        index: 0,
        tool_id: "telegram.send_message",
        args: {
          chat_id: Number(chatId),
          text: `🚀 boby Brief 2 — workflow LIVE e2e\nv0.91.0 executor branché sur callTool().\nTimestamp: ${new Date().toISOString()}`,
        },
        depends_on: [],
        description: "send live telegram message",
        requires_confirm: false,
      },
    ],
    test_mode: false,
  });
  console.log(`workflow planned: ${wf.id}`);

  // 4. Execute.
  const r = await execute(wf.id);
  console.log("execute result:", JSON.stringify({
    ok: r.ok,
    status: r.workflow?.status,
    error: r.error,
    needs_human: r.needs_human,
  }, null, 2));

  if (!r.ok || r.workflow?.status !== "done") {
    console.error("FAILED — Bibi n'a probablement pas reçu le message.");
    process.exit(1);
  }

  console.log("OK — Bibi devrait avoir reçu le message Telegram.");
  process.exit(0);
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
