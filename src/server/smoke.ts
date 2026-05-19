// Test end-to-end du backend, sans réseau : utilise le connecteur mock.
// Lancer : npm run smoke
import { createConversation, listMessages } from "./db.ts";
import { runTurn } from "./orchestrator.ts";
import { generateWorkOrder, validateWorkOrder } from "./workorder.ts";
import type { ServerEvent } from "./protocol.ts";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean): void {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}`);
  }
}

const events: ServerEvent[] = [];
const emit = (e: ServerEvent): void => {
  events.push(e);
};

console.log("\n[1] Mode direct (mock)");
const c1 = createConversation("smoke-direct", "direct");
await runTurn(
  { type: "send", conversationId: c1.id, mode: "direct", text: "Bonjour le conseil", participantIds: ["mock"] },
  emit,
);
const m1 = listMessages(c1.id);
check("message utilisateur persisté", m1.some((m) => m.role === "user"));
check(
  "réponse mock reçue et terminée",
  m1.some((m) => m.role === "assistant" && m.status === "done" && m.content.length > 0),
);
check("événements de streaming émis", events.some((e) => e.type === "message.chunk"));

console.log("\n[2] Mode débat (mock comme participant + juge)");
events.length = 0;
const c2 = createConversation("smoke-debate", "debate");
await runTurn(
  {
    type: "send",
    conversationId: c2.id,
    mode: "debate",
    text: "Faut-il livrer un MVP honnête plutôt qu'une démo ?",
    participantIds: ["mock"],
    judgeId: "mock",
  },
  emit,
);
const m2 = listMessages(c2.id);
check("round 1 présent", m2.some((m) => m.round === 1));
check("round 2 présent", m2.some((m) => m.round === 2));
check("round 3 — synthèse du juge", m2.some((m) => m.round === 3 && m.role === "judge"));

console.log("\n[3] Génération + validation du work order");
const wo = await generateWorkOrder(c2.id, {
  connectorId: "mock",
  projectPath: "/tmp/council-demo",
  executor: "claude-code",
});
check("work order généré", wo.ok === true);
check("work order conforme au schéma", wo.workOrder ? validateWorkOrder(wo.workOrder).ok : false);
check("project_path injecté", wo.workOrder?.project_path === "/tmp/council-demo");
check("requires_human_approval = true", wo.workOrder?.requires_human_approval === true);

console.log(`\n  ${pass} PASS / ${fail} FAIL\n`);
process.exit(fail > 0 ? 1 : 0);
