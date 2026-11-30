// POST /api/engine/runs/:id/stop — arrêt effectif d'UNE mission.
//
// Chaque cas part d'un état réel (exécution en vol dans ce processus, plan en
// attente signé, orphelin, mission terminée) et vérifie ce que la base dit
// après l'arrêt : jamais un statut supposé.

import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import Fastify from "fastify";
import { Worker } from "node:worker_threads";
import { linuxOnly } from "../test_helpers/linux_only.ts";

// DB et racine de projets jetables AVANT tout import de db.ts ; aucun driver
// agentique réel disponible (openrouter sans clé).
const TMP = `/tmp/boby-engine-stop-${process.pid}`;
mkdirSync(resolve(TMP, "projects"), { recursive: true });
process.env.BOBY_DB_PATH = resolve(TMP, "db.sqlite");
process.env.BOBY_PROJECTS_ROOT = resolve(TMP, "projects");
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.BOBY_AGENTIC_DRIVER = "openrouter";
delete process.env.OPENROUTER_API_KEY;

const { registerEngineRoutes } = await import("./routes.ts");
const { db, createConversation, setSetting } = await import("../db.ts");
const { createEngineRun, getEngineRun, updateEngineRun } = await import("./store.ts");
const { createPlanConfirm } = await import("./plan_approval.ts");
const { getPendingConfirm, createPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
const { trackActiveRun, isRunActive } = await import("../agentic/active_runs.ts");
const { listConnectors, setKilled } = await import("../connectors/registry.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
const { runEngine } = await import("./run_engine.ts");
const { stopEngineRun, missionDoneActions } = await import("./stop.ts");
const { _setStopWaitForTest } = await import("../stop_report.ts");
const { getRun, createRun, updateRun, appendEvent } = await import("../agentic/store.ts");
const { runCostLedger } = await import("../guard/run_guard.ts");
const { missionCost } = await import("../billing/task_cost.ts");
const { beginEngineExecution } = await import("./runtime.ts");
const { insertAuditEvent, createPatchProposal } = await import("../db.ts");

type Opts = Parameters<typeof runEngine>[0];
type Driver = NonNullable<Opts["driver"]>;
type Resp = Awaited<ReturnType<Driver["complete"]>>;
type Participant = NonNullable<Opts["participants"]>[number];

const app = Fastify({ logger: false });
registerEngineRoutes(app, () => {});

before(async () => {
  for (const c of listConnectors()) setKilled(c.id, true);
  setSetting("engine.plan_approval.enabled", "false");
  setSetting("engine.verify.enabled", "false");
  setSetting("engine.review.enabled", "false");
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id,name,color,created_at,updated_at,slug,repo_path) VALUES (?,?,?,?,?,?,?)",
  ).run("stop-ws", "stop-ws", "#fff", now, now, "stop-ws", TMP);
  upsertEntry({
    tool_id: "tavily.search",
    server_id: "tavily",
    description: "Recherche web",
    install_status: "ready",
    risk_level: "low",
    requires_confirm: false,
  });
  await app.ready();
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

function stop(id: string) {
  return app.inject({ method: "POST", url: `/api/engine/runs/${id}/stop` });
}

function auditKinds(runId: string, kind: string): Array<Record<string, unknown>> {
  return (db.prepare(
    "SELECT payload_json FROM audit_events WHERE kind=? AND json_extract(payload_json,'$.run_id')=?",
  ).all(kind, runId) as { payload_json: string }[]).map((r) => JSON.parse(r.payload_json));
}

/** Driver : un appel d'outil réel, un refus de sécurité, puis attend l'arrêt. */
function toolThenWaitDriver(onWaiting: () => void): Driver {
  let calls = 0;
  return {
    model: "mock-stop",
    complete: async (_messages, _specs, signal) => {
      calls++;
      if (calls === 1) {
        return {
          content: "", thinking: "", finish_reason: "tool_calls",
          tool_calls: [{ id: "c1", name: "tavily__search", arguments: JSON.stringify({ args: { query: "x" } }) }],
        } as Resp;
      }
      onWaiting();
      return await new Promise<Resp>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  };
}

test("mission en vol : arrêt confirmé, statut final aborted non écrasé, actions réellement faites", async () => {
  const conv = createConversation("arrêt en vol", "projet", null);
  let waiting!: () => void;
  const atWait = new Promise<void>((r) => { waiting = r; });
  const pending = runEngine({
    goal: "cherche puis attends",
    conversationId: conv.id,
    emit: () => undefined,
    testMode: true,
    driver: toolThenWaitDriver(() => waiting()),
    workspaceProvider: async () => ({
      projectId: "stop-ws", slug: "stop-ws", repoPath: TMP, targetRepoPath: TMP, baseRef: "HEAD", created: true,
    }),
  });
  await atWait;
  const runId = (db.prepare("SELECT id FROM engine_runs WHERE conversation_id=?").get(conv.id) as { id: string }).id;

  const res = await stop(runId);
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.kind, "mission");
  assert.equal(body.id, runId);
  assert.equal(body.status, "aborted");
  assert.equal(body.confirmed, true);
  // Coût persisté par le run agentique de la mission (#255), le même que GET /api/engine/runs/:id.
  assert.ok(body.cost_usd > 0);
  assert.equal(body.cost_usd, missionCost(runId).cost_usd);
  const labels = (body.done_actions as Array<{ label: string; at: string | null; ok: boolean }>).map((a) => a.label);
  assert.ok(labels.includes("Mission démarrée"), labels.join(" | "));
  const tool = body.done_actions.find((a: { label: string }) => a.label.includes("tavily.search"));
  assert.ok(tool, "l'appel d'outil réellement fait figure dans le compte rendu");
  assert.equal(tool.ok, true);
  assert.ok(tool.at);

  const final = await pending;
  assert.equal(final.status, "aborted", "la fin de runEngine n'écrase pas l'arrêt en error");
  assert.equal(getEngineRun(runId)!.status, "aborted");
  assert.equal(getRun(final.agentic_run_id!)!.status, "aborted", "la boucle agentique enfant est arrêtée");
  const audits = auditKinds(runId, "engine.stop");
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.previous_status, "executing");
  assert.equal(audits[0]!.confirmed, true);
});

/** Participant council qui ne répond qu'à l'arrêt (ou jamais si ignoreSignal). */
function waitingParticipant(onAsked: () => void, release?: Promise<void>): Participant {
  return {
    id: "claude",
    displayName: "Claude",
    async sendMessage(req: { signal?: AbortSignal }) {
      onAsked();
      if (release) await release;
      else {
        await new Promise<void>((_r, reject) => {
          req.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      }
      throw new Error("aborted");
    },
    async *fetchReply() { yield { delta: "" }; },
  } as unknown as Participant;
}

test("arrêt pendant la planification : aucun workspace préparé ensuite", async () => {
  const conv = createConversation("arrêt plan", "projet", null);
  let asked!: () => void;
  const atAsk = new Promise<void>((r) => { asked = r; });
  let provisioned = false;
  const pending = runEngine({
    goal: "planifie longuement",
    conversationId: conv.id,
    emit: () => undefined,
    participants: [waitingParticipant(() => asked())],
    driver: toolThenWaitDriver(() => undefined),
    workspaceProvider: async () => {
      provisioned = true;
      throw new Error("ne doit pas être appelé");
    },
  });
  await atAsk;
  const runId = (db.prepare("SELECT id FROM engine_runs WHERE conversation_id=?").get(conv.id) as { id: string }).id;
  const res = await stop(runId);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "aborted");
  const final = await pending;
  assert.equal(final.status, "aborted");
  assert.equal(provisioned, false, "aucun workspace préparé après l'arrêt");
});

test("arrêt demandé mais non confirmé dans le délai : 202, puis aborted", async () => {
  const conv = createConversation("arrêt lent", "projet", null);
  let asked!: () => void;
  const atAsk = new Promise<void>((r) => { asked = r; });
  let release!: () => void;
  const released = new Promise<void>((r) => { release = r; });
  const pending = runEngine({
    goal: "planifie sans écouter",
    conversationId: conv.id,
    emit: () => undefined,
    participants: [waitingParticipant(() => asked(), released)],
    driver: toolThenWaitDriver(() => undefined),
    workspaceProvider: async () => { throw new Error("ne doit pas être appelé"); },
  });
  await atAsk;
  const runId = (db.prepare("SELECT id FROM engine_runs WHERE conversation_id=?").get(conv.id) as { id: string }).id;
  _setStopWaitForTest(20);
  const r = await stopEngineRun(runId).finally(() => _setStopWaitForTest(null));
  assert.equal(r.code, 202);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.confirmed, false);
  assert.equal(r.body.status, "planning");
  release();
  assert.equal((await pending).status, "aborted");
});

test("plan en attente : arrêt atomique en aborted, confirmation refusée, approve-plan impossible", async () => {
  setSetting("engine.enabled", "true");
  const conv = createConversation("plan en attente", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "objectif en attente", test_mode: true });
  const confirmId = createPlanConfirm(getEngineRun(run.id)!, "PLAN: 1) lire", run.goal, "bibi");
  assert.equal(getEngineRun(run.id)!.status, "awaiting_plan_approval");

  const res = await stop(run.id);
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.status, "aborted");
  assert.equal(body.confirmed, true);
  assert.equal(body.cost_usd, null, "aucun run mesuré pour cette mission");
  assert.equal(getPendingConfirm(confirmId)!.status, "denied");
  assert.match(getEngineRun(run.id)!.error ?? "", /arrêt demandé/);

  const approve = await app.inject({
    method: "POST",
    url: `/api/engine/runs/${run.id}/approve-plan`,
    headers: { "content-type": "application/json" },
    payload: { decision: "approved", confirm_id: confirmId },
  });
  assert.notEqual(approve.statusCode, 202);
  assert.equal(approve.json().ok, false);
  assert.equal(getEngineRun(run.id)!.status, "aborted");
  assert.equal(auditKinds(run.id, "engine.stop")[0]!.previous_status, "awaiting_plan_approval");
});

test("orphelin actif sans exécution dans ce processus : aborted avec erreur explicite", async () => {
  const conv = createConversation("orphelin", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "orphelin" });
  updateEngineRun(run.id, { status: "executing", phase: "execute" });
  // Coût déjà persisté par le run agentique de la mission : rendu tel quel, même sans exécution ici.
  const ag = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "orphelin", model: "x" });
  updateRun(ag.id, { cost_usd: 0.12, cost_kind: "estimated" });
  const res = await stop(run.id);
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.status, "aborted");
  assert.equal(body.confirmed, true);
  assert.equal(body.cost_usd, 0.12);
  assert.match(getEngineRun(run.id)!.error ?? "", /aucune exécution en cours trouvée/);
});

test("mission déjà terminée : 409 ; mission inconnue : 404", async () => {
  const conv = createConversation("fini", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "fini" });
  updateEngineRun(run.id, { status: "done", finished_at: new Date().toISOString() });
  const res = await stop(run.id);
  assert.equal(res.statusCode, 409);
  assert.deepEqual(Object.keys(res.json()).sort(), ["error", "ok", "status"]);
  assert.equal(res.json().ok, false);
  assert.equal(res.json().status, "done");
  assert.equal(getEngineRun(run.id)!.status, "done");
  assert.equal((await stop("inconnue")).statusCode, 404);
});

test("mission avec un run Continuity actif : l'arrêt passe par Continuity (writer FAILED), plus de 409", async () => {
  const conv = createConversation("continuity", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "gouvernée" });
  updateEngineRun(run.id, { status: "executing" });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO continuity_mission_runs (run_id, mission_id, provider, cli, state, access_mode,
       worker_instance_id, worker_pid, worker_start_token, started_at, last_heartbeat_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(`cr-${run.id}`, run.id, "p", "c", "ACTIVE", "READ_ONLY", "w", 1, "t", now, now);
  const res = await stop(run.id);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "aborted");
  assert.equal(getEngineRun(run.id)!.status, "aborted");
  const writer = db.prepare("SELECT state, interruption_reason FROM continuity_mission_runs WHERE run_id=?")
    .get(`cr-${run.id}`) as { state: string; interruption_reason: string };
  assert.deepEqual({ ...writer }, { state: "FAILED", interruption_reason: "arrêt demandé" });
  assert.deepEqual(auditKinds(run.id, "engine.stop")[0]!.continuity,
    { stopped_runs: [`cr-${run.id}`], lease_released: false, quarantined_effects: 0, uncertain_effects: 0 });
});

test("Continuity : writer ACTIVE alors que le moteur a déjà écrit aborted/error → writer stoppé ; FINALIZING → 409 sans rien toucher", async () => {
  const { appendRunLifecycleTransition } = await import("../continuity/run-lifecycle.ts");
  const now = new Date().toISOString();
  const governed = (status: "aborted" | "error" | "executing", runState = "ACTIVE") => {
    const conv = createConversation("continuity", "projet", null);
    const run = createEngineRun({ conversation_id: conv.id, goal: "gouvernée" });
    updateEngineRun(run.id, { status });
    db.prepare(
      `INSERT INTO continuity_mission_runs (run_id, mission_id, provider, cli, state, access_mode,
         worker_instance_id, worker_pid, worker_start_token, started_at, last_heartbeat_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(`cr-${run.id}`, run.id, "p", "c", runState, "READ_ONLY", "w", 1, "t", now, now);
    return run.id;
  };
  const state = (id: string) =>
    (db.prepare("SELECT state FROM continuity_mission_runs WHERE run_id=?").get(`cr-${id}`) as { state: string }).state;
  const late = governed("aborted");
  const res = await stop(late);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "aborted");
  assert.equal(state(late), "FAILED");
  const failed = governed("error");
  const cleaned = await stop(failed);
  assert.equal(cleaned.statusCode, 200, "writer nettoyé : jamais de 409 après coup");
  assert.equal(cleaned.json().status, "error");
  assert.equal(state(failed), "FAILED");
  // Claim CREATED commité avant que le moteur n'écrive aborted : clos aussi, pas de 409.
  const lateClaim = governed("aborted", "CREATED");
  assert.equal((await stop(lateClaim)).statusCode, 200);
  assert.equal(state(lateClaim), "FAILED");
  // Course avec un claim : run CREATED, pas encore de bail.
  const claimed = governed("executing", "CREATED");
  assert.equal((await stop(claimed)).statusCode, 200);
  assert.equal(state(claimed), "FAILED");

  const finalizing = governed("executing");
  for (const to_state of ["ACTIVE_READ_ONLY", "ACTIVE_WRITE", "FINALIZING"] as const) {
    appendRunLifecycleTransition({ mission_id: finalizing, run_id: `cr-${finalizing}`, to_state, evidence: {}, created_at: now });
  }
  const refused = await stop(finalizing);
  assert.equal(refused.statusCode, 409);
  assert.match(refused.json().error, /finalisation Continuity/);
  assert.equal(getEngineRun(finalizing)!.status, "executing");
  assert.equal(state(finalizing), "ACTIVE");
});

test("done_actions : tiré des données (audit, outils des runs liés, patch), sans les refus", () => {
  const conv = createConversation("compte rendu", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "compte rendu" });
  const main = createRun({ user_id: "bibi", conversation_id: conv.id, goal: "g", model: "m" });
  const fix = createRun({ user_id: "bibi", conversation_id: conv.id, goal: "g", model: "m" });
  appendEvent(main.id, { iteration: 1, fn_name: "fs__write", tool_id: "filesystem.write_file", args: {}, ok: true, result_preview: "écrit" });
  appendEvent(main.id, { iteration: 1, fn_name: "danger__rm", tool_id: "danger.rm", args: {}, ok: false, blocked_by_safety: true });
  appendEvent(fix.id, { iteration: 1, fn_name: "fs__read", tool_id: null, args: {}, ok: false, error: "absent", result_preview: "absent" });
  insertAuditEvent("engine.start", "engine", { run_id: run.id });
  insertAuditEvent("engine.verify", "engine", { run_id: run.id, command: "npm test", ok: false });
  insertAuditEvent("engine.autofix", "engine", { run_id: run.id, attempt: 1, fix_status: "done", agentic_run_id: fix.id });
  insertAuditEvent("engine.error", "engine", { run_id: run.id, error: "non listé" });
  const patch = createPatchProposal({ projectId: "stop-ws", title: "t", diffText: "d" });
  updateEngineRun(run.id, { agentic_run_id: main.id, patch_proposal_id: patch.id });

  const actions = missionDoneActions(getEngineRun(run.id)!);
  const byLabel = new Map(actions.map((a) => [a.label, a]));
  assert.equal(byLabel.get("Mission démarrée")?.ok, true);
  assert.equal(byLabel.get("Tests lancés (npm test)")?.ok, false);
  assert.equal(byLabel.get("Correction automatique, tentative 1")?.ok, true);
  assert.equal(byLabel.get("filesystem.write_file")?.ok, true);
  assert.equal(byLabel.get("fs__read")?.ok, false, "outil du run d'auto-fix, nom de fonction à défaut d'identifiant");
  assert.equal(byLabel.get("Patch proposé (à approuver)")?.at, patch.created_at);
  assert.equal(actions.some((a) => a.label.includes("danger")), false, "les refus de sécurité ne sont pas des actions faites");
  assert.equal(actions.length, 6);
  assert.ok(actions.every((a, i) => i === 0 || (actions[i - 1]!.at ?? "") <= (a.at ?? "")), "ordre chronologique");

  // Auto-fix encore en cours (pas encore d'audit engine.autofix) : ses outils comptent déjà (constat Codex P2).
  const running = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "fix en cours", model: "m" });
  appendEvent(running.id, { iteration: 1, fn_name: "fs__edit", tool_id: "filesystem.edit_file", args: {}, ok: true, result_preview: "modifié" });
  const withRunning = missionDoneActions(getEngineRun(run.id)!);
  assert.equal(withRunning.filter((a) => a.label === "filesystem.edit_file").length, 1);
  assert.equal(withRunning.length, 7);
});

test("arrêt pendant la collecte du diff : ni patch ni livraison, statut aborted", async () => {
  const conv = createConversation("arrêt livraison", "projet", null);
  const controller = new AbortController();
  const events: Array<Record<string, unknown>> = [];
  const final = await runEngine({
    goal: "écris puis livre",
    conversationId: conv.id,
    signal: controller.signal,
    emit: (e) => events.push(e as unknown as Record<string, unknown>),
    participants: [],
    driver: {
      model: "mock-deliver",
      complete: async () => ({ content: "fait", thinking: "", tool_calls: [], finish_reason: "stop" }),
    },
    workspaceProvider: async () => ({
      projectId: "stop-ws", slug: "stop-ws", repoPath: TMP, targetRepoPath: TMP, baseRef: "HEAD", created: false,
    }),
    diffCollector: async () => {
      controller.abort();
      return "diff --git a/a.txt b/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+a\n";
    },
  });
  assert.equal(final.status, "aborted");
  assert.equal(final.patch_proposal_id, null, "aucun patch créé après l'arrêt");
  assert.equal(events.some((e) => e.type === "engine.phase" && e.phase === "deliver"), false);
  assert.equal(events.some((e) => e.type === "message.done" && e.status === "done"), false);
});

test("arrêt reçu pendant une collecte de diff qui bloque la boucle : traité avant le patch", async () => {
  const server = Fastify({ logger: false });
  registerEngineRoutes(server, () => {});
  await server.listen({ port: 0, host: "127.0.0.1" });
  const port = (server.server.address() as { port: number }).port;
  const flag = new Int32Array(new SharedArrayBuffer(4));
  // Le client tourne dans un autre thread : il peut envoyer l'arrêt pendant que
  // la boucle du serveur est bloquée, comme une requête réelle.
  const worker = new Worker(`
    const { parentPort, workerData } = require("node:worker_threads");
    const net = require("node:net");
    const socket = net.connect(workerData.port, "127.0.0.1", () => parentPort.postMessage("connecté"));
    let response = "";
    socket.on("data", (d) => { response += d; });
    socket.on("end", () => parentPort.postMessage(response));
    parentPort.on("message", (id) => {
      socket.write("POST /api/engine/runs/" + id + "/stop HTTP/1.1\\r\\nHost: x\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n", () => {
        Atomics.store(workerData.flag, 0, 1);
        Atomics.notify(workerData.flag, 0);
      });
    });
  `, { eval: true, workerData: { port, flag } });
  const messages: string[] = [];
  const next = () => new Promise<string>((r) => worker.once("message", (m: string) => { messages.push(m); r(m); }));
  try {
    assert.equal(await next(), "connecté");
    const responded = next();
    const conv = createConversation("arrêt collecte bloquante", "projet", null);
    const final = await runEngine({
      goal: "écris puis livre",
      conversationId: conv.id,
      emit: () => undefined,
      participants: [],
      driver: {
        model: "mock-collect",
        complete: async () => ({ content: "fait", thinking: "", tool_calls: [], finish_reason: "stop" }),
      },
      workspaceProvider: async () => ({
        projectId: "stop-ws", slug: "stop-ws", repoPath: TMP, targetRepoPath: TMP, baseRef: "HEAD", created: false,
      }),
      diffCollector: (() => {
        const runId = (db.prepare("SELECT id FROM engine_runs WHERE conversation_id=?").get(conv.id) as { id: string }).id;
        worker.postMessage(runId);
        Atomics.wait(flag, 0, 0, 5000);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        return Promise.resolve("diff --git a/b.txt b/b.txt\nnew file mode 100644\n--- /dev/null\n+++ b/b.txt\n@@ -0,0 +1 @@\n+b\n");
      }) as unknown as Opts["diffCollector"],
    });
    assert.equal(final.status, "aborted");
    assert.equal(final.patch_proposal_id, null, "aucun patch créé après l'arrêt reçu");
    assert.match(await responded, /^HTTP\/1\.1 200/);
  } finally {
    await worker.terminate();
    await server.close();
  }
});

test("arrêt et plafond $ de mission atteints ensemble : l'arrêt demandé reste aborted", async () => {
  const conv = createConversation("arrêt et plafond", "projet", null);
  const controller = new AbortController();
  const final = await runEngine({
    goal: "dépense puis arrêt",
    conversationId: conv.id,
    signal: controller.signal,
    emit: () => undefined,
    participants: [],
    driver: {
      model: "mock-cap",
      complete: async () => {
        const id = (db.prepare("SELECT id FROM engine_runs WHERE conversation_id=?").get(conv.id) as { id: string }).id;
        runCostLedger.note(`cap-${id}`, 1000, id);
        controller.abort();
        return { content: "fait", thinking: "", tool_calls: [], finish_reason: "stop" };
      },
    },
    workspaceProvider: async () => ({
      projectId: "stop-ws", slug: "stop-ws", repoPath: TMP, targetRepoPath: TMP, baseRef: "HEAD", created: false,
    }),
  });
  assert.equal(final.status, "aborted");
  assert.match(final.error ?? "", /plafond/);
});

test("statut aborted écrit mais exécution encore dans le registre : 202, non confirmé", async () => {
  const conv = createConversation("nettoyage lent", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "nettoyage lent" });
  updateEngineRun(run.id, { status: "executing" });
  const execution = beginEngineExecution();
  execution.bindRun(run.id);
  // Comme runEngine : le statut final est écrit, le nettoyage n'est pas fini.
  execution.signal.addEventListener("abort", () => updateEngineRun(run.id, { status: "aborted" }), { once: true });
  _setStopWaitForTest(20);
  try {
    const r = await stopEngineRun(run.id);
    assert.equal(r.code, 202);
    assert.equal(r.body.ok, true);
    if (r.body.ok) {
      assert.equal(r.body.status, "aborted");
      assert.equal(r.body.confirmed, false);
    }
    const again = await stopEngineRun(run.id);
    assert.equal(again.code, 202, "un nouvel arrêt suit l'exécution encore enregistrée, pas de 409");
    execution.release();
    const after = await stopEngineRun(run.id);
    assert.equal(after.code, 409);
  } finally {
    _setStopWaitForTest(null);
    execution.release();
  }
});

test("arrêt pendant le nettoyage après la pause d'approbation : plan annulé, confirmation refusée (constat Codex P2)", async () => {
  setSetting("engine.enabled", "true");
  const conv = createConversation("pause puis nettoyage", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "pause puis nettoyage", test_mode: true });
  const execution = beginEngineExecution();
  execution.bindRun(run.id);
  // Comme runEngine après finishPaused() : statut awaiting_plan_approval, exécution encore enregistrée.
  const confirmId = createPlanConfirm(getEngineRun(run.id)!, "PLAN: 1) lire", run.goal, "bibi");
  execution.signal.addEventListener("abort", () => execution.release(), { once: true });
  try {
    const r = await stopEngineRun(run.id);
    assert.equal(r.code, 200);
    assert.equal(r.body.ok, true);
    if (r.body.ok) {
      assert.equal(r.body.status, "aborted");
      assert.equal(r.body.confirmed, true);
    }
    assert.equal(getPendingConfirm(confirmId)!.status, "denied");
    const approve = await app.inject({
      method: "POST",
      url: `/api/engine/runs/${run.id}/approve-plan`,
      headers: { "content-type": "application/json" },
      payload: { decision: "approved", confirm_id: confirmId },
    });
    assert.equal(approve.json().ok, false);
    assert.equal(getEngineRun(run.id)!.status, "aborted");
    const audit = auditKinds(run.id, "engine.stop")[0]!;
    assert.equal(audit.path, "execution");
    assert.equal(audit.confirm_id, confirmId);
  } finally {
    execution.release();
  }
});

test("finalisation Continuity engagée par un autre processus pendant un arrêt ordinaire (constats Codex P1)", async () => {
  const { appendRunLifecycleTransition } = await import("../continuity/run-lifecycle.ts");
  const finalizingWriter = (id: string) => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO continuity_mission_runs (run_id, mission_id, provider, cli, state, access_mode,
         worker_instance_id, worker_pid, worker_start_token, started_at, last_heartbeat_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(`cr-${id}`, id, "p", "c", "ACTIVE", "READ_ONLY", "w", 1, "t", now, now);
    for (const to_state of ["ACTIVE_READ_ONLY", "ACTIVE_WRITE", "FINALIZING"] as const) {
      appendRunLifecycleTransition({ mission_id: id, run_id: `cr-${id}`, to_state, evidence: {}, created_at: now });
    }
  };
  const writerState = (id: string) =>
    (db.prepare("SELECT state FROM continuity_mission_runs WHERE run_id=?").get(`cr-${id}`) as { state: string }).state;
  // Exécution d'ici : le claim FINALIZING arrive pendant l'attente, runEngine écrit aborted.
  // Mission terminale : la finalisation ne peut plus aboutir, le writer est clos (sinon bloqué à jamais).
  const conv = createConversation("finalisation tardive", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "finalisation tardive" });
  updateEngineRun(run.id, { status: "executing" });
  const execution = beginEngineExecution();
  execution.bindRun(run.id);
  execution.signal.addEventListener("abort", () => {
    finalizingWriter(run.id);
    updateEngineRun(run.id, { status: "aborted" });
    execution.release();
  }, { once: true });
  const r = await stopEngineRun(run.id);
  assert.equal(r.code, 200);
  assert.equal(writerState(run.id), "FAILED");
  // Claim ACTIVE pendant l'attente et mission finie en erreur : le writer est clos, donc pas de 409 après coup.
  const run3 = createEngineRun({ conversation_id: conv.id, goal: "claim puis erreur" });
  updateEngineRun(run3.id, { status: "executing" });
  const execution3 = beginEngineExecution();
  execution3.bindRun(run3.id);
  execution3.signal.addEventListener("abort", () => {
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO continuity_mission_runs (run_id, mission_id, provider, cli, state, access_mode,
         worker_instance_id, worker_pid, worker_start_token, started_at, last_heartbeat_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(`cr-${run3.id}`, run3.id, "p", "c", "ACTIVE", "READ_ONLY", "w", 1, "t", now, now);
    updateEngineRun(run3.id, { status: "error" });
    execution3.release();
  }, { once: true });
  const r3 = await stopEngineRun(run3.id);
  assert.equal(r3.code, 200);
  assert.equal(writerState(run3.id), "FAILED");
  assert.equal(auditKinds(run3.id, "engine.stop").length, 1);
  // Plan en pause : le claim arrive avant l'annulation, qui ne doit plus terminaliser.
  const run2 = createEngineRun({ conversation_id: conv.id, goal: "plan puis finalisation", test_mode: true });
  const execution2 = beginEngineExecution();
  execution2.bindRun(run2.id);
  const confirmId = createPlanConfirm(getEngineRun(run2.id)!, "PLAN: 1) lire", run2.goal, "bibi");
  execution2.signal.addEventListener("abort", () => {
    finalizingWriter(run2.id);
    execution2.release();
  }, { once: true });
  const r2 = await stopEngineRun(run2.id);
  assert.equal(r2.code, 409);
  assert.equal(getEngineRun(run2.id)!.status, "awaiting_plan_approval");
  assert.equal(getPendingConfirm(confirmId)!.status, "pending");
  assert.equal(writerState(run2.id), "ACTIVE");
});

test("writer Continuity d'un autre processus vivant : arrêt non confirmé (202), son aborted jamais écrasé (constat Codex P1)", linuxOnly("/proc/<pid>/stat — identité de processus du bail continuity"), async () => {
  const { captureWorkerProcessIdentity } = await import("../continuity/lease.ts");
  const other = captureWorkerProcessIdentity(process.ppid);
  const conv = createConversation("writer ailleurs", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "writer ailleurs" });
  updateEngineRun(run.id, { status: "executing" });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO continuity_mission_runs (run_id, mission_id, provider, cli, state, access_mode,
       worker_instance_id, worker_pid, worker_start_token, started_at, last_heartbeat_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(`cr-${run.id}`, run.id, "p", "c", "ACTIVE", "READ_ONLY", "w", other.pid, other.start_token, now, now);
  const res = await stop(run.id);
  assert.equal(res.statusCode, 202, "son CLI peut encore tourner là-bas");
  assert.equal(res.json().status, "aborted");
  assert.equal(res.json().confirmed, false);

  // L'exécution distante tombe ensuite sur son fencing invalidé : son écriture finale n'écrase pas l'arrêt.
  const conv2 = createConversation("arrêt écrit ailleurs", "projet", null);
  const pending = runEngine({
    goal: "arrêtée ailleurs",
    conversationId: conv2.id,
    emit: () => undefined,
    testMode: true,
    driver: {
      model: "mock-stop",
      complete: async () => {
        const id = (db.prepare("SELECT id FROM engine_runs WHERE conversation_id=?").get(conv2.id) as { id: string }).id;
        updateEngineRun(id, { status: "aborted" });
        throw new Error("lease fencing: lease absent, expiré ou obsolète");
      },
    },
    workspaceProvider: async () => ({
      projectId: "stop-ws", slug: "stop-ws", repoPath: TMP, targetRepoPath: TMP, baseRef: "HEAD", created: true,
    }),
  });
  const final = await pending;
  assert.equal(getEngineRun(final.id)!.status, "aborted");
  updateEngineRun(final.id, { status: "awaiting_plan_approval" });
  assert.equal(getEngineRun(final.id)!.status, "aborted", "aucune écriture ne ressuscite une mission arrêtée");
});

test("runs agentiques de la mission : pause close et accord révoqué, run encore en vol arrêté (constat Codex P1)", async () => {
  const conv = createConversation("enfants", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "enfants" });
  updateEngineRun(run.id, { status: "executing" });
  const execution = beginEngineExecution();
  execution.bindRun(run.id);
  execution.signal.addEventListener("abort", () => {
    updateEngineRun(run.id, { status: "aborted" });
    execution.release();
  }, { once: true });
  // Pause d'un enfant persistée malgré l'arrêt, accord déjà donné : ne doit plus pouvoir reprendre.
  const paused = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "pause", model: "x" });
  const confirm = createPendingConfirm({ user_id: "bibi", tool_id: "fs.write", args: {}, risk_level: "high", reason: "test" });
  updateRun(paused.id, { status: "needs_confirm", confirm_id: confirm.id });
  db.prepare("UPDATE tools_pending_confirm SET status='approved' WHERE id=?").run(confirm.id);
  // Enfant repris après accord, qui tourne ici hors de l'exécution de la mission.
  const resumed = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "reprise", model: "x" });
  const tracked = trackActiveRun(resumed.id, undefined);
  tracked.signal!.addEventListener("abort", () => {
    updateRun(resumed.id, { status: "aborted" });
    tracked.release();
  }, { once: true });
  // Enfant `running` sans exécution nulle part (processus redémarré).
  const orphan = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "orphelin", model: "x" });

  const res = await stop(run.id);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().confirmed, true);
  assert.equal(getRun(paused.id)!.status, "aborted");
  assert.equal(getPendingConfirm(confirm.id)!.status, "denied", "accord déjà donné révoqué");
  assert.equal(getRun(resumed.id)!.status, "aborted");
  assert.equal(isRunActive(resumed.id), false);
  assert.equal(getRun(orphan.id)!.status, "aborted");
});

test("enfant sorti en pause après le délai d'arrêt (202) : clos et accord révoqué à sa sortie réelle (constat Codex P1)", async () => {
  const conv = createConversation("enfant lent", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "enfant lent" });
  updateEngineRun(run.id, { status: "executing" });
  const execution = beginEngineExecution();
  execution.bindRun(run.id);
  const child = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "outil lent", model: "x" });
  const tracked = trackActiveRun(child.id, execution.signal);
  _setStopWaitForTest(1);
  try {
    const first = await stopEngineRun(run.id);
    assert.equal(first.code, 202);
    // La boucle sort après le délai en persistant une pause (permise malgré l'abort).
    const confirm = createPendingConfirm({ user_id: "bibi", tool_id: "fs.write", args: {}, risk_level: "high", reason: "test" });
    updateRun(child.id, { status: "needs_confirm", confirm_id: confirm.id });
    tracked.release();
    updateEngineRun(run.id, { status: "aborted" });
    execution.release();
    await new Promise((r) => setImmediate(r));
    assert.equal(getRun(child.id)!.status, "aborted");
    assert.equal(getPendingConfirm(confirm.id)!.status, "denied");
  } finally {
    _setStopWaitForTest(null);
    tracked.release();
    execution.release();
  }
});

test("mission finie en erreur avec un run agentique encore en pause : arrêté, accord révoqué (constat Codex P1)", async () => {
  const conv = createConversation("fin avec pause", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "fin avec pause" });
  updateEngineRun(run.id, { status: "error" });
  const child = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "pause", model: "x" });
  const confirm = createPendingConfirm({ user_id: "bibi", tool_id: "fs.write", args: {}, risk_level: "high", reason: "test" });
  updateRun(child.id, { status: "needs_confirm", confirm_id: confirm.id });

  const res = await stop(run.id);
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "error", "le statut final de la mission n'est pas réécrit");
  assert.equal(res.json().confirmed, true);
  assert.equal(getRun(child.id)!.status, "aborted");
  assert.equal(getPendingConfirm(confirm.id)!.status, "denied");
  assert.equal(auditKinds(run.id, "engine.stop")[0]!.path, "children");
  assert.equal((await stop(run.id)).statusCode, 409, "plus rien d'ouvert : déjà terminée");
});

test("mission finie pendant l'attente de ses runs agentiques : compte rendu relu, arrêt confirmé (constat Codex P2)", async () => {
  const conv = createConversation("fin pendant enfants", "projet", null);
  const run = createEngineRun({ conversation_id: conv.id, goal: "fin pendant enfants" });
  updateEngineRun(run.id, { status: "executing" });
  const execution = beginEngineExecution();
  execution.bindRun(run.id);
  const child = createRun({ user_id: "bibi", conversation_id: `engine:${run.id}`, goal: "outil", model: "x" });
  const tracked = trackActiveRun(child.id, undefined);
  // Le moteur attend son run agentique : il ne finit qu'une fois celui-ci arrêté.
  tracked.signal!.addEventListener("abort", () => setTimeout(() => {
    updateRun(child.id, { status: "aborted" });
    tracked.release();
    updateEngineRun(run.id, { status: "aborted" });
    execution.release();
  }, 5), { once: true });
  _setStopWaitForTest(30);
  try {
    const r = await stopEngineRun(run.id);
    assert.equal(r.code, 200);
    if (r.body.ok) {
      assert.equal(r.body.status, "aborted");
      assert.equal(r.body.confirmed, true);
    }
  } finally {
    _setStopWaitForTest(null);
    tracked.release();
    execution.release();
  }
});
