// Brief 1 v0.89.4 — tests filtre anti-leak mock dans flattenPrompt/toRoleMessages.
import { test } from "node:test";
import assert from "node:assert/strict";

import { flattenPrompt, toRoleMessages, buildAgencySection, _invalidateAgencyCache, _invalidateAgentsRulesCache } from "./prompt.ts";
import type { AskRequest, ChatTurn } from "./types.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import { db } from "../db.ts";

function buildReq(history: ChatTurn[]): AskRequest {
  return {
    prompt: "Continue.",
    system: "",
    mode: "group",
    history,
  } as AskRequest;
}

const turnReal: ChatTurn = {
  role: "assistant",
  name: "Claude",
  content: "Voici une analyse réelle de la situation.",
};
const turnMock: ChatTurn = {
  role: "assistant",
  name: "Mistral",
  content: "[Mistral (Mock)] Réponse simulée. (aucune clé API)",
};

test("flattenPrompt: exclut les turns mock de l'history", () => {
  const out = flattenPrompt(buildReq([turnReal, turnMock]));
  assert.match(out, /Claude:.*analyse réelle/);
  assert.doesNotMatch(out, /\(Mock\)/);
  assert.doesNotMatch(out, /Mistral:.*Réponse simulée/);
});

test("toRoleMessages: exclut les turns mock de l'history", () => {
  const msgs = toRoleMessages(buildReq([turnReal, turnMock]));
  const allContent = msgs.map((m) => m.content).join("\n");
  assert.match(allContent, /analyse réelle/);
  assert.doesNotMatch(allContent, /\(Mock\)/);
});

test("flattenPrompt: passe-through quand pas de mock dans history", () => {
  const out = flattenPrompt(buildReq([turnReal]));
  assert.match(out, /analyse réelle/);
});

test("toRoleMessages: history vide reste vide (juste user)", () => {
  const msgs = toRoleMessages(buildReq([]));
  // Au moins 1 message user, peut-être 1 system (constitution).
  const userMsgs = msgs.filter((m) => m.role === "user");
  assert.equal(userMsgs.length, 1);
  assert.equal(userMsgs[0]!.content, "Continue.");
});

// PR-AGENCY v0.93.0 — section AGENCY injectée
test("buildAgencySection: contient le titre Agency et le format workflow", () => {
  _invalidateAgencyCache();
  const out = buildAgencySection();
  assert.match(out, /## Agency/);
  assert.match(out, /```workflow/);
  assert.match(out, /"tool_id"/);
  assert.match(out, /"steps"/);
});

test("buildAgencySection: liste les tools du registry (ready uniquement)", () => {
  // Insère un tool test + un tool pending (qui doit être exclu)
  upsertEntry({
    tool_id: "test.agency.send",
    server_id: "test",
    description: "Test send message tool",
    category: "comms",
    risk_level: "low",
    install_status: "ready",
  });
  upsertEntry({
    tool_id: "test.agency.pending",
    server_id: "test",
    description: "Should not appear",
    install_status: "pending",
  });
  _invalidateAgencyCache();
  const out = buildAgencySection();
  assert.match(out, /test\.agency\.send/);
  assert.doesNotMatch(out, /test\.agency\.pending/);
  // cleanup
  db.prepare("DELETE FROM tools_registry WHERE tool_id LIKE 'test.agency.%'").run();
});

test("buildAgencySection: fallback gracieux si registry vide", () => {
  // Sauvegarde + clear registry temporairement
  const saved = db.prepare("SELECT * FROM tools_registry").all() as Record<string, unknown>[];
  db.prepare("DELETE FROM tools_registry").run();
  _invalidateAgencyCache();
  const out = buildAgencySection();
  assert.match(out, /## Agency/);
  assert.match(out, /aucun tool installé/);
  // restore
  for (const row of saved) {
    const cols = Object.keys(row).join(", ");
    const placeholders = Object.keys(row).map(() => "?").join(", ");
    const stmt = db.prepare(`INSERT INTO tools_registry (${cols}) VALUES (${placeholders})`);
    stmt.run(...(Object.values(row) as (string | number | null)[]));
  }
  _invalidateAgencyCache();
});

test("toRoleMessages: section AGENCY présente dans le system message", () => {
  const msgs = toRoleMessages(buildReq([]));
  const systemMsg = msgs.find((m) => m.role === "system");
  assert.ok(systemMsg, "expected a system message");
  assert.match(systemMsg!.content, /## Agency/);
  assert.match(systemMsg!.content, /```workflow/);
});

// PR-AGENTS-INJECT — règles cross-IA AGENTS.md §1+§2 dans le system prompt
test("toRoleMessages: AGENTS.md §1+§2 injecté dans le system message", () => {
  _invalidateAgentsRulesCache();
  const msgs = toRoleMessages(buildReq([]));
  const systemMsg = msgs.find((m) => m.role === "system");
  assert.ok(systemMsg, "expected a system message");
  const content = systemMsg!.content;
  assert.match(content, /AGENTS\.md — règles cross-IA/);
  assert.match(content, /## 1\. Conventions de code/);
  assert.match(content, /## 2\. Règles sécurité/);
  // Quelques règles précises qui doivent atteindre l'IA :
  assert.match(content, /timingSafeEqual/);
  assert.match(content, /Requêtes paramétrées/);
  assert.match(content, /curl.*\|\s*sh/);
  assert.match(content, /rm -rf/);
  // Le §3 (workflow CI) ne doit PAS être inclus (réservé Claude Code local) :
  assert.doesNotMatch(content, /## 3\. Workflow obligatoire/);
});

test("flattenPrompt: AGENTS.md §1+§2 injecté dans le prompt aplati", () => {
  _invalidateAgentsRulesCache();
  const out = flattenPrompt(buildReq([]));
  assert.match(out, /\[AGENTS\.md — règles cross-IA non négociables\]/);
  assert.match(out, /## 1\. Conventions de code/);
  assert.match(out, /## 2\. Règles sécurité/);
  // Pattern de clé live explicitement listé en §2 :
  assert.match(out, /sk_live_/);
});

// Session nuit 28-mai — anti-halluc tool_id explicitement présent
// Les 10 LLMs ne doivent JAMAIS inventer un tool_id absent du registry.
// Vérifie que la consigne anti-invention est bien dans le system prompt :
test("buildAgencySection: contient la consigne anti-invention de tool_id", () => {
  _invalidateAgencyCache();
  const out = buildAgencySection();
  // La ligne exacte (verrouillée — toute modif doit casser le test pour forcer revue) :
  assert.match(out, /N'invente pas de tool_id/);
  // Et la conséquence prescrite :
  assert.match(out, /si rien dans la liste ne convient/);
});

// 30-mai — injection d'identité : chaque IA doit savoir quel modèle elle est.
test("flattenPrompt: bloc [Identité] présent avec nom + modèle quand identity fourni", () => {
  const out = flattenPrompt(buildReq([]), { name: "MiniMax", model: "minimax/minimax-m2.7" });
  assert.match(out, /\[Identité\]/);
  assert.match(out, /tu es « MiniMax »/);
  assert.match(out, /minimax\/minimax-m2\.7/);
  assert.match(out, /Ne devine pas/);
});

test("toRoleMessages: bloc [Identité] dans le system message quand identity fourni", () => {
  const msgs = toRoleMessages(buildReq([]), { name: "Gemini", model: "google/gemini-3.1-pro-preview" });
  const systemMsg = msgs.find((m) => m.role === "system");
  assert.ok(systemMsg, "expected a system message");
  assert.match(systemMsg!.content, /\[Identité\]/);
  assert.match(systemMsg!.content, /tu es « Gemini »/);
  assert.match(systemMsg!.content, /google\/gemini-3\.1-pro-preview/);
});

test("flattenPrompt/toRoleMessages: PAS de bloc [Identité] si identity absent (rétrocompat)", () => {
  assert.doesNotMatch(flattenPrompt(buildReq([])), /\[Identité\]/);
  const msgs = toRoleMessages(buildReq([]));
  const sys = msgs.find((m) => m.role === "system");
  assert.ok(sys && !/\[Identité\]/.test(sys.content));
});

test("buildAgencySection: format JSON workflow figé (clés en anglais)", () => {
  _invalidateAgencyCache();
  const out = buildAgencySection();
  // Clés JSON immutables — verrouillées par le parser proposal.ts :
  assert.match(out, /"goal":/);
  assert.match(out, /"summary":/);
  assert.match(out, /"steps":/);
  assert.match(out, /"tool_id":/);
  assert.match(out, /"args":/);
  assert.match(out, /"depends_on":/);
  // Règle critique : tool_id doit exister dans la liste fournie :
  assert.match(out, /correspond(?:re)?\s+EXACTEMENT|tool_id exact/);
});
