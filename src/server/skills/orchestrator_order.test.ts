// Spec 009 — ordre du system prompt vu par un connecteur réel du council :
// [BOBY_CONTEXT] [MEMORY] [SKILLS] [Consigne], vérifié sur flattenPrompt et toRoleMessages.
import "../test_helpers/force_test_db.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { getConnector } from "../connectors/registry.ts";
import { flattenPrompt, toRoleMessages } from "../connectors/prompt.ts";
import type { AskRequest, ReplyChunk, ReplyHandle } from "../connectors/types.ts";
import { createConversation, createProject, setSetting } from "../db.ts";
import { createMemoryItem } from "../memory/items.ts";
import { runTurn } from "../orchestrator.ts";
import { SKILLS_SETTING_KEYS } from "./config.ts";
import { activateSkill, getSkill, upsertSkill } from "./store.ts";
import { validateSkill } from "./validate.ts";

process.env.BOBY_MEMORY_V2_ENABLED = "0";

function seedActive(name: string, extra = ""): void {
  const r = validateSkill(`---\nname: ${name}\ndescription: d\n${extra}\n---\ncorps de ${name}\n`, {});
  if (!r.ok) throw new Error(r.reason);
  upsertSkill(r.skill, { createdBy: "user" });
  activateSkill(name);
}

test("runTurn (direct, connecteur mock) : skills après BOBY_CONTEXT et la mémoire projet, jetons $ lus depuis le texte de Bibi", async () => {
  setSetting(SKILLS_SETTING_KEYS.enabled, "true");
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const captured: AskRequest[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { captured.push(req); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "ok" }; };
  try {
    seedActive("ord-always", "alwaysApply: true");
    seedActive("ord-manual");
    const project = createProject("ord-proj", null, undefined, "ord-proj", null);
    createMemoryItem({ projectId: project.id, kind: "decision", title: "Décision ORD", content: "Contenu mémoire ORD", sourceType: "manual" });
    const conv = createConversation("ordre", "direct", project.id);

    await runTurn(
      { type: "send", conversationId: conv.id, mode: "direct", text: "applique $ord-manual stp", participantIds: ["mock"] },
      () => {},
    );
    assert.equal(captured.length, 1);
    const system = captured[0]!.system ?? "";
    const iBoby = system.indexOf("Préambule système boby");
    const iMemory = system.indexOf("## Project Memory (boby)");
    const iSkills = system.indexOf('<skills source="boby"');
    assert.ok(iBoby >= 0 && iMemory > iBoby && iSkills > iMemory, `ordre inattendu : boby=${iBoby} memory=${iMemory} skills=${iSkills}`);
    assert.ok(system.includes("[skill:ord-always v1 trigger:always src:user]"));
    assert.ok(system.includes("[skill:ord-manual v1 trigger:manual src:user]"));
    assert.equal(getSkill("ord-manual")?.invoke_count, 1);

    // Les connecteurs CLI reçoivent ce system dans [Consigne], avant le message ; Ollama dans le message system.
    const flat = flattenPrompt(captured[0]!);
    assert.ok(flat.indexOf("[Consigne]") < flat.indexOf('<skills source="boby"'));
    assert.ok(flat.indexOf('<skills source="boby"') < flat.indexOf("[Message à traiter]"));
    const roles = toRoleMessages(captured[0]!);
    assert.equal(roles[0]!.role, "system");
    assert.ok(roles[0]!.content.includes('<skills source="boby"'));
    assert.ok(roles[0]!.content.indexOf("Préambule système boby") < roles[0]!.content.indexOf('<skills source="boby"'));
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
    setSetting(SKILLS_SETTING_KEYS.enabled, "false");
  }
});

test("gate OFF : le system prompt d'un tour est identique à celui sans skills", async () => {
  const mock = getConnector("mock")!;
  const originalSend = mock.sendMessage;
  const originalFetch = mock.fetchReply;
  const captured: AskRequest[] = [];
  mock.sendMessage = async (req: AskRequest): Promise<ReplyHandle> => { captured.push(req); return { connectorId: mock.id, internal: req }; };
  mock.fetchReply = async function* (): AsyncGenerator<ReplyChunk> { yield { delta: "ok" }; };
  try {
    const conv = createConversation("ordre-off", "direct");
    await runTurn({ type: "send", conversationId: conv.id, mode: "direct", text: "fais $ord-manual", participantIds: ["mock"] }, () => {});
    assert.equal(captured.length, 1);
    assert.equal((captured[0]!.system ?? "").includes("<skills"), false);
  } finally {
    mock.sendMessage = originalSend;
    mock.fetchReply = originalFetch;
  }
});
