// Test end-to-end du backend, sans réseau : utilise le connecteur mock.
// Lancer : npm run smoke
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  _testAuditTriggersBlock,
  completeClientCommand,
  consumeAndCreateRun,
  createConversation,
  decideWorkOrder,
  getClientCommand,
  getWorkOrder,
  insertAuditEvent,
  insertClientCommand,
  insertWorkOrder,
  listAuditEvents,
  listMessages,
  reserveClientCommand,
} from "./db.ts";
import { log } from "./logger.ts";
import { runTurn } from "./orchestrator.ts";
import { redact } from "./redact.ts";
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

console.log("\n[4] Redactor central");
const sample = "voici sk-ant-API0123456789ABCDEFGHIJ et ghp_AABBCCDDEEFFGGHHIIJJKKLLMMNNOOPPQQRR";
const r = redact(sample);
check("clé Anthropic masquée", r.text.includes("[REDACTED:anthropic-key]"));
check("token GitHub masqué", r.text.includes("[REDACTED:github-token]"));
check("texte original absent", !r.text.includes("API0123456789ABCDEFGHIJ"));
check("au moins 2 hits", r.hits >= 2);

// Vérifie que le secret n'arrive jamais dans le fichier JSONL après log().
const fakeSecret = "sk-ant-SMOKE" + Math.random().toString(36).slice(2, 18).padEnd(20, "x");
log("event", { test: "fuite-secret", value: fakeSecret });
const today = new Date().toISOString().slice(0, 10);
const logFile = resolve(process.cwd(), "data/logs/" + today + ".jsonl");
const content = readFileSync(logFile, "utf8");
check("le secret n'apparaît PAS dans le JSONL", !content.includes(fakeSecret));

console.log("\n[5] Approval one-shot (transaction atomique)");
const convOne = createConversation("smoke-oneshot", "direct");
const woRow = insertWorkOrder(convOne.id, {
  project_name: "oneshot",
  project_path: "/tmp",
  goal: "test",
  executor: "claude-code",
  tasks: ["t"],
  constraints: [],
  files_to_create: [],
  files_to_modify: [],
  acceptance_criteria: ["ok"],
  risk_level: "low",
  requires_human_approval: true,
});
decideWorkOrder(woRow.id, "approved");
const firstRun = consumeAndCreateRun(woRow.id, "claude-code", "/tmp");
check("1ère consommation crée un run", firstRun !== null && firstRun.status === "queued");
const secondRun = consumeAndCreateRun(woRow.id, "claude-code", "/tmp");
check("2e consommation refusée (null)", secondRun === null);
const finalWo = getWorkOrder(woRow.id);
check("statut WO = 'consumed'", finalWo?.status === "consumed");
check("consumed_by_run_id renseigné", finalWo?.consumed_by_run_id === firstRun?.id);

console.log("\n[6] Audit append-only + idempotency storage");
const ev = insertAuditEvent("smoke.test", "smoke", { foo: "bar" });
check("événement créé avec id", typeof ev.id === "string" && ev.id.length > 0);
check("event visible dans listAuditEvents", listAuditEvents(20).some((e) => e.id === ev.id));
check("trigger SQL rejette les UPDATE", _testAuditTriggersBlock());

insertClientCommand({
  idempotency_key: "smk-key-" + Date.now(),
  body_hash: "deadbeef",
  status_code: 200,
  response_json: '{"ok":true}',
  ttlSeconds: 60,
});
const got = getClientCommand("smk-key-" + (Date.now() - 1));
check("clé inconnue retourne null", got === null);

// Miroir JSONL de l'audit (audit Codex v0.2.0).
const auditMirror = resolve(process.cwd(), "data/audit.jsonl");
const mirrorContent = readFileSync(auditMirror, "utf8");
check("miroir audit JSONL contient l'événement smoke.test", mirrorContent.includes("smoke.test"));

console.log("\n[7] Idempotency atomique scoped (audit Codex v0.2.0)");
const idemKey = "atomic-" + Date.now();
const sess = "session-test";
const a1 = reserveClientCommand({
  idempotency_key: idemKey,
  body_hash: "hashA",
  route: "POST /api/x",
  session_id: sess,
});
check("1ère réservation = fresh", a1.kind === "fresh");
const a2 = reserveClientCommand({
  idempotency_key: idemKey,
  body_hash: "hashA",
  route: "POST /api/x",
  session_id: sess,
});
check("même clé pendant pending = in-flight", a2.kind === "in-flight");
completeClientCommand(idemKey, 200, '{"ok":true}');
const a3 = reserveClientCommand({
  idempotency_key: idemKey,
  body_hash: "hashA",
  route: "POST /api/x",
  session_id: sess,
});
check("après completion = replay même statut", a3.kind === "replay" && a3.statusCode === 200);
const a4 = reserveClientCommand({
  idempotency_key: idemKey,
  body_hash: "hashB",
  route: "POST /api/x",
  session_id: sess,
});
check("même clé body différent = conflict", a4.kind === "conflict");
const a5 = reserveClientCommand({
  idempotency_key: idemKey,
  body_hash: "hashA",
  route: "POST /api/x",
  session_id: "session-other",
});
check("même clé session différente = conflict (scope)", a5.kind === "conflict");

console.log(`\n  ${pass} PASS / ${fail} FAIL\n`);
process.exit(fail > 0 ? 1 : 0);
