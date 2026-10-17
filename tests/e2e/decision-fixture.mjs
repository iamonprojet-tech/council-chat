// Semis local signé : routes réelles, aucun fournisseur ni worker d'effet externe.
export async function seedDecisionFixture() {
  if (process.env.NODE_ENV !== "test") throw new Error("fixture réservée au laboratoire");
  // Le moteur peut consommer l'accord mais ne doit jamais lancer une CLI.
  process.env.BOBY_AGENTIC_DRIVER = "openrouter";
  const { createConversation, setSetting } = await import("../../src/server/db.ts");
  const { createEngineRun } = await import("../../src/server/engine/store.ts");
  const { createPlanConfirm } = await import("../../src/server/engine/plan_approval.ts");
  const { createRun, updateRun } = await import("../../src/server/agentic/store.ts");
  const { createPendingConfirm } = await import("../../src/server/mcp/gateway/human_confirm.ts");
  const { upsertEntry } = await import("../../src/server/mcp/gateway/tools_registry.ts");
  const { createApproval } = await import("../../src/server/telegram/approvals.ts");
  for (const key of ["engine.enabled", "broker.enabled", "broker.kind.github.pr_comment.enabled"]) setSetting(key, "1");
  const broker = await import("../../src/server/broker/broker.ts");
  broker.setBrokerDeps({ masterKey: () => Buffer.alloc(32, 7),
    account: () => ({ provider: "github", github_user_id: 42, login: "compte-fictif", credential_id: "fixture", credential_version: 1 }),
    read: { get: async (path) => ({ status: 200, headers: {}, body: path === "/repos/fixture/local" ? { id: 9, full_name: "fixture/local", visibility: "private" }
      : { node_id: "PR_fixture", number: 1, state: "open", locked: false, merged: false, head: { sha: "a".repeat(40) }, base: { ref: "main" } } }) } });
  (await import("../../src/server/broker/epochs.ts")).ensureInstanceId();
  upsertEntry({ tool_id: "fixture.l13_noop", server_id: "fixture", description: "Aucun adaptateur externe", capabilities: [] });
  for (const decision of ["approve", "deny"]) {
    const conv = createConversation(`L13 ${decision}`, "direct");
    const plan = createEngineRun({ id: `l13-plan-${decision}`, conversation_id: conv.id, goal: `Plan ${decision}`, test_mode: true, user_id: "bibi" });
    createPlanConfirm(plan, "Plan local sans fournisseur configuré", plan.goal, "bibi");
    const run = createRun({ user_id: "bibi", conversation_id: conv.id, goal: `Action ${decision}`, model: "simulation:local",
      driver_identity: { version: 1, provider: "simulation", model: "simulation:local" } });
    const confirmation = createPendingConfirm({ user_id: "bibi", tool_id: "fixture.l13_noop", args: {}, risk_level: "high", reason: "Décision locale",
      server: "fixture", conversationId: conv.id });
    updateRun(run.id, { status: "needs_confirm", confirm_id: confirmation.id, pending_tool_id: "fixture.l13_noop",
      pending: { queue: [{ id: "local", name: "fixture__l13_noop", arguments: "{}" }], iteration: 1, total_tool_calls: 0 } });
    await broker.proposeEffect({ kind: "chat", user_id: "bibi", conversation_id: conv.id, simulation: false, guard_level: "healthy" },
      { kind: "github.pr_comment", payload: { repo: "fixture/local", pr_number: 1, body: `Courtier ${decision}` } });
  }
  createApproval({ id: "l13-telegram", kind: "deploy", ref_id: "fixture-only", subject: "Décision réservée à Telegram" });
}
