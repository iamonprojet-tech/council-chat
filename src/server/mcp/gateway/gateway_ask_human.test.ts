import "../../test_helpers/force_test_db.ts";

// Spec 006 — câblage gateway de `ask_human` : serveur connu, politique bootstrap,
// conversation_id imposé par le gateway, refus quand le réglage est OFF.

import { strict as assert } from "node:assert";
import { beforeEach, test } from "node:test";
import { createConversation, setSetting } from "../../db.ts";
import { getApproval } from "../../telegram/approvals.ts";
import { _resetQuestionsRuntimeForTest } from "../../questions/store.ts";
import { bootstrapServerPolicy } from "./bootstrap.ts";
import { callTool, getServerStatus, listKnownServers, setServerStateForConv } from "./gateway.ts";

beforeEach(() => {
  _resetQuestionsRuntimeForTest();
  setSetting("ask_human.enabled", "false");
});

test("ask_human est un serveur built-in connu, risque faible, sans confirmation ni capability", () => {
  assert.ok(listKnownServers().includes("ask_human"));
  const policy = bootstrapServerPolicy("ask_human");
  assert.equal(policy.requiresConfirm, false);
  assert.deepEqual(policy.extraCapabilities, []);
  assert.equal(policy.initialInstallStatus, "pending");
  assert.equal(policy.connectProvesCallable, true, "connect() ok ⟺ réglage ON : la preuve suffit");
  assert.equal(policy.shouldAttemptConnect, true);
  const row = getServerStatus("conv-ask-status").find((s) => s.id === "ask_human");
  assert.ok(row);
  assert.equal(row.connected, false, "réglage OFF : non callable");
});

test("réglage OFF : l'appel est refusé en 502 sans écrire de question", async () => {
  const conv = createConversation("c", "direct", null);
  setServerStateForConv(conv.id, "ask_human", { enabled: true, grantedScopes: [] });
  const r = await callTool({ server: "ask_human", tool: "ask_human", args: { question: "q" }, conversationId: conv.id });
  assert.equal(r.status, 502);
  assert.match(r.body.error ?? "", /ask_human désactivé/);
});

test("serveur non activé pour la conversation : 403 par la safety layer", async () => {
  setSetting("ask_human.enabled", "true");
  const conv = createConversation("c", "direct", null);
  const r = await callTool({ server: "ask_human", tool: "ask_human", args: { question: "q" }, conversationId: conv.id });
  assert.equal(r.status, 403);
  assert.match(r.body.error ?? "", /not enabled for conversation/);
});

test("réglage ON : la question est liée à la conversation de l'appel, pas à l'id fourni par le modèle", async () => {
  setSetting("ask_human.enabled", "true");
  const conv = createConversation("c", "direct", null);
  setServerStateForConv(conv.id, "ask_human", { enabled: true, grantedScopes: [] });
  const r = await callTool({
    server: "ask_human",
    tool: "ask_human",
    args: { question: "Quel ton ?", options: ["sobre"], conversation_id: "forgée-par-le-modèle" },
    conversationId: conv.id,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data as { question_id: string; status: string };
  assert.equal(data.status, "asked");
  const approval = getApproval(data.question_id)!;
  assert.equal(approval.ref_id, conv.id);
  assert.equal(approval.payload.conversation_id, conv.id);
  assert.deepEqual(approval.payload.options, ["sobre"]);
  const row = getServerStatus(conv.id).find((s) => s.id === "ask_human");
  assert.equal(row?.enabledForConv, true);
});
