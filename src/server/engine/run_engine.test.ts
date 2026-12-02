import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Connector } from "../connectors/types.ts";
import type { ToolDriver } from "../agentic/driver.ts";
import type { VerifyResult } from "./verify_step.ts";

process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? "/tmp/boby-engine-run-test.sqlite";
process.env.BOBY_LOG_DIR = "/tmp";

const { runEngine } = await import("./run_engine.ts");
const { workspaceContentIdentity } = await import("./verify_step.ts");
const { getEngineContinuityMode, resolveEngineContinuityPolicy } = await import("../continuity/policy.ts");
const { _resetForTest, getEngineRun, createEngineRun, updateEngineRun } = await import("./store.ts");
const {
  createConversation,
  db,
  getConversation,
  getProject,
  setSetting,
} = await import("../db.ts");
import type { ServerEvent } from "../protocol.ts";
import { engineConvId, type EngineWorkspace } from "./workspace_context.ts";
import { getConvServerState } from "../mcp/gateway/state.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";

const mockDriver = {
  model: "mock-opus",
  complete: async () => ({ content: "travail terminé.", thinking: "", tool_calls: [], finish_reason: "stop" }),
};
const ws: EngineWorkspace = {
  projectId: "proj-x",
  slug: "proj-x",
  repoPath: "/tmp/none-engine",
  targetRepoPath: "/tmp/none-engine-target",
  baseRef: "0000000000000000000000000000000000000000",
  created: true,
};

function wsFor(projectId: string, created = false): EngineWorkspace {
  return {
    ...ws,
    projectId,
    slug: projectId,
    created,
  };
}

beforeEach(() => {
  _resetForTest();
  const ts = new Date().toISOString();
  for (const id of [
    "proj-x",
    "test-mode",
    "P",
    "dirty-project",
    "project-preprovisioned",
    "project-shadow",
    "project-a",
    "project-b",
    "auto-project",
  ]) {
    db.prepare(
      `INSERT OR IGNORE INTO projects
         (id,name,root_path,color,created_at,updated_at,archived_at,slug,repo_path)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(id, id, null, "#fff", ts, ts, null, id, `/tmp/${id}`);
  }
  delete process.env.BOBY_CONTINUITY_MODE;
  delete process.env.BOBY_CONTINUITY_CANARY_PROJECTS;
  delete process.env.BOBY_CONTINUITY_CANARY_MISSIONS;
  db.prepare("DELETE FROM settings WHERE key=?").run("engine.continuity_guard.enabled");
});

test("engine continuity mode est strictement off par défaut ou pour une valeur inconnue", () => {
  setSetting("engine.continuity_guard.enabled", "true");
  assert.equal(getEngineContinuityMode(), "off", "l'ancien toggle DB ne peut plus activer le guard");
  process.env.BOBY_CONTINUITY_MODE = "ENFORCE";
  assert.equal(getEngineContinuityMode(), "off");
  process.env.BOBY_CONTINUITY_MODE = "enforce ";
  assert.equal(getEngineContinuityMode(), "off");
  for (const mode of ["off", "shadow", "enforce", "canary"] as const) {
    process.env.BOBY_CONTINUITY_MODE = mode;
    assert.equal(getEngineContinuityMode(), mode);
  }
});

test("runEngine P1 : exécute la boucle, persiste done + project_id", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "crée un fichier",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => ws,
  });
  assert.equal(run.status, "done");
  assert.equal(run.project_id, "proj-x");
  assert.equal(getConversation(conv.id)?.project_id, "proj-x");
  assert.ok(run.agentic_run_id, "agentic_run_id lié");
  assert.ok(events.some((e) => e.type === "message.created"));
  const createdEvent = events.find((e) => e.type === "message.created");
  assert.equal(
    createdEvent?.type === "message.created" ? createdEvent.message.meta.engine_run_id : null,
    run.id,
    "la bulle durable permet au Projet de retrouver le log exact de sa Mission",
  );
  assert.ok(events.some((e) => e.type === "engine.phase" && e.phase === "execute" && e.status === "started"));
  assert.ok(events.some((e) => e.type === "message.done" && e.status === "done"));
  assert.ok(events.some((e) =>
    e.type === "conversation.project_bound" &&
    e.conversationId === conv.id &&
    e.projectId === "proj-x",
  ));
  // Fix review #1/#3 : pas de patch (testMode) → phase 'execute', PAS 'deliver'.
  assert.equal(run.phase, "execute");
  const start = db.prepare(
    `SELECT payload_json FROM audit_events
     WHERE kind='engine.start' AND json_extract(payload_json, '$.run_id')=?
     ORDER BY rowid DESC LIMIT 1`,
  ).get(run.id) as { payload_json: string };
  const startPayload = JSON.parse(start.payload_json) as Record<string, unknown>;
  assert.equal("continuity_mode" in startPayload, false);
  assert.equal("continuity_guard" in startPayload, false);

  const second = await runEngine({
    goal: "continue dans le même projet",
    conversationId: conv.id,
    projectId: "proj-x",
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => wsFor("proj-x", false),
  });
  assert.equal(second.status, "done");
  assert.equal(second.project_id, "proj-x", "le second tour réutilise la cible liée");
});

test("runEngine marque error si le diff ne peut pas être figé", async () => {
  setSetting("engine.plan_approval.enabled", "false");
  const conv = createConversation("diff failure", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "crée un fichier",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    driver: mockDriver,
    workspaceProvider: async () => ({
      ...ws,
      projectId: "auto-project",
      slug: "auto-project",
      baseRef: "1111111111111111111111111111111111111111",
    }),
    diffCollector: async () => {
      throw new Error("gel déterministe impossible");
    },
  });
  assert.equal(run.status, "error");
  assert.equal(run.phase, "execute");
  assert.equal(run.patch_proposal_id, null);
  assert.match(run.error ?? "", /gel déterministe impossible/);
  assert.ok(events.some((e) => e.type === "message.done" && e.status === "error"));
});

test("runEngine fige par défaut le diff complet et livre le patch", async () => {
  setSetting("engine.plan_approval.enabled", "false");
  setSetting("engine.review.enabled", "false");
  const root = mkdtempSync(join(tmpdir(), "boby-engine-default-diff-"));
  try {
    execFileSync("git", ["init", "-q", "-b", "main", root]);
    execFileSync("git", ["-C", root, "config", "user.email", "test@boby.local"]);
    execFileSync("git", ["-C", root, "config", "user.name", "boby-test"]);
    execFileSync("git", ["-C", root, "config", "core.ignoreCase", "false"]);
    writeFileSync(join(root, "README.md"), "base\n");
    execFileSync("git", ["-C", root, "add", "README.md"]);
    execFileSync("git", ["-C", root, "commit", "-qm", "base"]);
    const baseRef = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    writeFileSync(join(root, "index.html"), "<main>jeu</main>\n");
    const conv = createConversation("default diff", "projet", null);
    const events: ServerEvent[] = [];
    const run = await runEngine({
      goal: "crée le jeu",
      conversationId: conv.id,
      emit: (e) => events.push(e),
      driver: { ...mockDriver, identity: { version: 1, provider: "cli", model: "opus", executable: "claude" } },
      workspaceProvider: async () => ({
        ...ws,
        projectId: "auto-project",
        slug: "auto-project",
        repoPath: root,
        targetRepoPath: root,
        baseRef,
      }),
      workspacePreflight: async () => ({ clean: true, entries: [], summary: "propre" }),
    });
    assert.equal(run.status, "done", run.error ?? "");
    assert.equal(run.phase, "deliver");
    // Bureau v3 : la livraison vient de l'IA qui a produit le patch.
    assert.deepEqual(events.flatMap((e) => (e.type === "engine.phase" && e.phase === "deliver" && e.status === "started" ? [e.agents] : [])), [["claude"]]);
    assert.ok(run.patch_proposal_id);
    const patch = db.prepare("SELECT diff_text FROM patch_proposals WHERE id=?").get(
      run.patch_proposal_id,
    ) as { diff_text: string };
    assert.match(patch.diff_text, /index\.html/);
    assert.match(patch.diff_text, /<main>jeu<\/main>/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("runEngine Projet READ_ONLY termine sans scope ni phase mutatrice", async () => {
  setSetting("engine.plan_approval.enabled", "false");
  for (const tool_id of [
    "filesystem.read_text_file",
    "filesystem.list_directory",
    "filesystem.search_files",
    "filesystem.write_file",
  ]) {
    upsertEntry({
      tool_id,
      server_id: "filesystem",
      description: tool_id,
      required_scopes: tool_id.endsWith("write_file") ? ["fs:read", "fs:write"] : ["fs:read"],
      install_status: "ready",
      requires_confirm: tool_id.endsWith("write_file"),
    });
  }
  const conv = createConversation("lecture seule", "projet", "proj-x");
  let verifyCalls = 0;
  let diffCalls = 0;
  let exposedTools: string[] = [];
  const driver: ToolDriver = {
    model: "mock-read-only",
    async complete(_messages, tools) {
      exposedTools = tools.map((tool) => tool.function.name);
      return { content: "inspection terminée", thinking: "", tool_calls: [], finish_reason: "stop" };
    },
  };
  const run = await runEngine({
    goal: "inspecte le projet sans le modifier",
    conversationId: conv.id,
    projectId: "proj-x",
    accessMode: "READ_ONLY",
    emit: () => undefined,
    driver,
    workspaceProvider: async () => wsFor("proj-x"),
    workspacePreflight: async () => ({ clean: true, entries: [], summary: "propre" }),
    verifyRunner: async () => {
      verifyCalls++;
      throw new Error("VERIFY interdit en lecture seule");
    },
    diffCollector: async () => {
      diffCalls++;
      throw new Error("diff interdit en lecture seule");
    },
  });
  assert.equal(run.status, "done");
  assert.equal(run.phase, "execute");
  assert.equal(run.access_mode, "READ_ONLY");
  assert.deepEqual(getConvServerState(engineConvId(run.id), "filesystem"), {
    enabled: true,
    grantedScopes: ["fs:read"],
  });
  assert.ok(exposedTools.length > 0);
  assert.ok(exposedTools.every((name) => /read|list|search/.test(name)), exposedTools.join(","));
  assert.equal(verifyCalls, 0);
  assert.equal(diffCalls, 0);
});

test("runEngine refuse d'élargir un Projet READ_ONLY lors d'une reprise", async () => {
  const conv = createConversation("lecture seule", "projet", "proj-x");
  const persisted = createEngineRun({
    conversation_id: conv.id,
    project_id: "proj-x",
    goal: "inspecte",
    access_mode: "READ_ONLY",
  });
  updateEngineRun(persisted.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: "confirm-fixture",
  });
  await assert.rejects(
    runEngine({
      goal: persisted.goal,
      conversationId: persisted.conversation_id,
      projectId: persisted.project_id,
      accessMode: "WRITE",
      resumeRunId: persisted.id,
      testMode: true,
      emit: () => undefined,
      driver: mockDriver,
    }),
    /resume refusé : identité ou cible différente/,
  );
  assert.equal(getEngineRun(persisted.id)?.access_mode, "READ_ONLY");
});

test("runEngine testMode SANS workspaceProvider → workspace factice (pas de git réel)", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "crée un truc",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    // PAS de workspaceProvider → doit utiliser le stub testMode (pas ensureEngineWorkspace).
  });
  assert.equal(run.status, "done");
  assert.equal(run.project_id, "test-mode");
});

test("runEngine : driver indisponible → error propre (pas de throw)", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: undefined, // resolveDriver() en test → dépend de l'env ; on force null-ish
    workspaceProvider: async () => ws,
  });
  // Selon l'env (clé OpenRouter présente ou pas), resolveDriver peut renvoyer un
  // driver CLI ; on vérifie juste que le run ne throw pas et termine (done|error).
  assert.ok(["done", "error"].includes(run.status));
  assert.ok(events.some((e) => e.type === "message.done"));
});

test("runEngine : garde anti-conflit sur projet ciblé", async () => {
  const conv = createConversation("t", "projet", "P");
  // Un run déjà actif sur le projet P.
  const other = createEngineRun({ conversation_id: "c", goal: "g", project_id: "P" });
  updateEngineRun(other.id, { status: "executing" });
  assert.equal(getProject("P")?.status, "building");
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    projectId: "P",
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => ws,
  });
  assert.equal(run.status, "aborted");
  assert.match(run.error ?? "", /concurrent/);
  assert.equal(run.project_id, null, "un essai rejeté n'est pas une Mission du Projet");
  assert.equal(getProject("P")?.status, "building");
  updateEngineRun(other.id, { status: "done" });
  assert.equal(getProject("P")?.status, "review");
});

test("runEngine : repo sale bloque avant tout appel du council", async () => {
  const conv = createConversation("t", "projet", "dirty-project");
  let participantCalls = 0;
  const participant = {
    id: "claude",
    displayName: "Claude",
    async sendMessage() {
      participantCalls++;
      throw new Error("le council ne doit pas être appelé");
    },
    async *fetchReply() {
      yield { delta: "inatteignable" };
    },
  } as unknown as Connector;

  const run = await runEngine({
    goal: "construis le projet",
    conversationId: conv.id,
    projectId: "dirty-project",
    participants: [participant],
    emit: () => undefined,
    driver: mockDriver,
    workspaceProvider: async () => ws,
    workspacePreflight: async () => ({
      clean: false,
      entries: ["A  NOTES.md"],
      summary: "1 fichier(s) en attente :\n  A  NOTES.md",
    }),
    diffCollector: async () => "",
  });

  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /repo projet non propre/);
  assert.equal(participantCalls, 0);
});

test("runEngine : workspaceProvider qui throw → error capturé", async () => {
  const conv = createConversation("t", "projet", null);
  const events: ServerEvent[] = [];
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      throw new Error("workspace boom");
    },
  });
  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /workspace boom/);
});

test("un conflit de liaison garde la Mission liée au Projet et projette failed", async () => {
  const conv = createConversation("auto conflict", "projet", null);
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      db.prepare("UPDATE conversations SET project_id=? WHERE id=?").run("project-b", conv.id);
      return wsFor("auto-project", true);
    },
  });

  assert.equal(run.status, "error");
  assert.equal(run.project_id, "auto-project");
  assert.equal(getProject("auto-project")?.status, "failed");
  assert.equal(getConversation(conv.id)?.project_id, "project-b");
});

test("runEngine : enforce ne s'applique pas à une mission sans Contract actif", async () => {
  process.env.BOBY_CONTINUITY_MODE = "enforce";
  const conv = createConversation("t", "projet", "project-preprovisioned");
  let workspaceCalls = 0;
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    projectId: "project-preprovisioned",
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      workspaceCalls++;
      return wsFor("project-preprovisioned");
    },
  });
  assert.equal(resolveEngineContinuityPolicy({ missionId: run.id }).enforce, false);
  assert.equal(run.status, "done");
  assert.equal(workspaceCalls, 1, "le chemin moteur existant reste autoritaire hors mission approuvée");
});

test("runEngine : shadow sans Contract actif reste sur le chemin legacy", async () => {
  process.env.BOBY_CONTINUITY_MODE = "shadow";
  const conv = createConversation("t", "projet", "project-shadow");
  let workspaceCalls = 0;
  const run = await runEngine({
    goal: "x",
    conversationId: conv.id,
    projectId: "project-shadow",
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      workspaceCalls++;
      return wsFor("project-shadow");
    },
  });
  assert.equal(run.status, "done", "la décision simulée ne peut pas interrompre la mission");
  assert.equal(workspaceCalls, 1);
  const shadowEvents = db.prepare(
    `SELECT COUNT(*) AS n FROM audit_events
     WHERE kind LIKE 'continuity.shadow.%'
       AND json_extract(payload_json, '$.mission_id')=?`,
  ).get(run.id) as { n: number };
  assert.equal(shadowEvents.n, 0, "hors Contract actif, le guard simulé est non applicable");
  const continuityRows = db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM continuity_checkpoints WHERE mission_id=?)
       + (SELECT COUNT(*) FROM continuity_action_receipts WHERE mission_id=?) AS n`,
  ).get(run.id, run.id) as { n: number };
  assert.equal(continuityRows.n, 0, "shadow ne crée ni checkpoint ni autorisation d'écriture");
});

test("runEngine : cible conversation différente → zéro council et zéro workspace", async () => {
  const conv = createConversation("cible A", "projet", "project-a");
  let councilCalls = 0;
  let workspaceCalls = 0;
  const participant = {
    id: "claude",
    displayName: "Claude",
    async sendMessage() {
      councilCalls++;
      throw new Error("inatteignable");
    },
    async *fetchReply() {
      yield { delta: "inatteignable" };
    },
  } as unknown as Connector;

  const run = await runEngine({
    goal: "ne doit pas partir",
    conversationId: conv.id,
    projectId: "project-b",
    participants: [participant],
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: async () => {
      workspaceCalls++;
      return wsFor("project-b");
    },
  });

  assert.equal(run.status, "error");
  assert.match(run.error ?? "", /cible projet incohérente/);
  assert.equal(councilCalls, 0);
  assert.equal(workspaceCalls, 0);
});

test("runEngine : resume retargeté → refus avant workspace et driver", async () => {
  const conv = createConversation("resume A", "projet", "project-a");
  const paused = createEngineRun({
    conversation_id: conv.id,
    goal: "objectif canonique",
    project_id: "project-a",
  });
  updateEngineRun(paused.id, {
    status: "awaiting_plan_approval",
    phase: "plan",
    confirm_id: "confirm-test",
  });
  let workspaceCalls = 0;

  await assert.rejects(
    runEngine({
      goal: paused.goal,
      conversationId: conv.id,
      projectId: "project-b",
      resumeRunId: paused.id,
      approvedPlan: "PLAN",
      emit: () => undefined,
      testMode: true,
      driver: mockDriver,
      workspaceProvider: async () => {
        workspaceCalls++;
        return wsFor("project-b");
      },
    }),
    /identité ou cible différente/,
  );
  assert.equal(workspaceCalls, 0);
  assert.equal(getEngineRun(paused.id)?.project_id, "project-a");
});

test("runEngine : deux auto-créations simultanées → une seule est provisionnée", async () => {
  const conv = createConversation("nouveau projet", "projet", null);
  let releaseFirst!: () => void;
  const firstMayContinue = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let workspaceCalls = 0;
  const provider = async (): Promise<EngineWorkspace> => {
    workspaceCalls++;
    await firstMayContinue;
    return wsFor("auto-project", true);
  };

  const firstPromise = runEngine({
    goal: "premier",
    conversationId: conv.id,
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: provider,
  });
  const second = await runEngine({
    goal: "second",
    conversationId: conv.id,
    emit: () => undefined,
    testMode: true,
    driver: mockDriver,
    workspaceProvider: provider,
  });
  releaseFirst();
  const first = await firstPromise;

  assert.equal(first.status, "done");
  assert.equal(second.status, "aborted");
  assert.match(second.error ?? "", /concurrent sur la conversation/);
  assert.equal(workspaceCalls, 1);
  assert.equal(getConversation(conv.id)?.project_id, "auto-project");
});

// Contrats du moteur avec driver et runner injectés. Ces cas ne remplacent
// pas la qualification de l'instance réelle avec la cage de production.
for (const scenario of ["green", "fixed", "persistent-red", "no-tests", "unknown-identity", "reported-input-mismatch", "missing-input-proof", "changed-mode", "interrupted"] as const) {
  test(`le statut du patch suit les preuves de vérification : ${scenario}`, async () => {
    setSetting("engine.plan_approval.enabled", "false");
    setSetting("engine.verify.enabled", "true");
    setSetting("engine.review.enabled", scenario === "green" ? "true" : "false");
    setSetting("engine.autofix.max_attempts", "2");
    const root = mkdtempSync(join(tmpdir(), "boby-engine-verification-contract-"));
    const artifact = join(root, "result.txt");
    const controller = new AbortController();
    let executions = 0;
    let verifications = 0;
    const identities: Array<string | null> = [];
    const executionMessages: string[] = [];
    const goal = "produire result.txt vert sans modifier les assertions existantes";
    const driver = {
      ...mockDriver,
      complete: async (messages: Parameters<ToolDriver["complete"]>[0]) => {
        executionMessages.push(JSON.stringify(messages));
        executions += 1;
        const red = scenario === "persistent-red" || (scenario === "fixed" && executions === 1);
        writeFileSync(artifact, red ? "red\n" : "green\n");
        chmodSync(artifact, 0o600);
        return mockDriver.complete();
      },
    };
    try {
      if (scenario === "unknown-identity") {
        const large = join(root, "oversized.bin");
        writeFileSync(large, "");
        truncateSync(large, 32 * 1024 * 1024 + 1);
      }
      const conv = createConversation(`verification ${scenario}`, "projet", null);
      const run = await runEngine({
        goal, conversationId: conv.id, emit: () => undefined,
        driver, signal: controller.signal,
        workspaceProvider: async () => ({ ...ws, repoPath: root, targetRepoPath: root }),
        workspacePreflight: async () => ({ clean: true, entries: [], summary: "fixture propre" }),
        verifyRunner: async (): Promise<VerifyResult> => {
          verifications += 1;
          // Le runner simulé décrit son entrée ; aucune course de fichiers réelle.
          identities.push(scenario === "reported-input-mismatch" ? "a".repeat(64)
            : scenario === "missing-input-proof" || scenario === "no-tests" ? null : workspaceContentIdentity(root));
          if (scenario === "no-tests") return {
            ran: false, ok: true, command: null, cwd: null, summary: "aucun test défini",
            isolated: false, exitCode: null, signal: null, timedOut: false,
            stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, durationMs: null,
          };
          const result = spawnSync(process.execPath, ["--input-type=module", "-e",
            'import assert from "node:assert/strict"; import {readFileSync} from "node:fs"; assert.equal(readFileSync(process.argv[1],"utf8"),"green\\n");', artifact],
          { encoding: "utf8", timeout: 5_000, env: { PATH: "/usr/bin:/bin" } });
          assert.equal(result.error, undefined);
          if (scenario === "interrupted") controller.abort();
          return {
            ran: true, ok: result.status === 0, command: "fixture assertion", cwd: root,
            summary: result.status === 0 ? "fixture PASS" : "fixture assertion failed",
            isolated: false, exitCode: result.status, signal: result.signal, timedOut: false,
            stdout: result.stdout, stderr: result.stderr,
            stdoutTruncated: false, stderrTruncated: false, durationMs: 1,
            ...{ contentIdentity: identities.at(-1) },
          };
        },
        diffCollector: async () => {
          if (scenario === "changed-mode") chmodSync(artifact, 0o755);
          const contents = readFileSync(artifact, "utf8").trimEnd();
          return `diff --git a/result.txt b/result.txt\nnew file mode 100644\n--- /dev/null\n+++ b/result.txt\n@@ -0,0 +1 @@\n+${contents}\n`;
        },
      });
      if (scenario === "interrupted") {
        assert.equal(run.status, "aborted");
        assert.equal(run.phase, "verify");
        assert.equal(run.patch_proposal_id, null);
        assert.equal(verifications, 1);
        return;
      }
      assert.equal(run.status, "done", run.error ?? "");
      assert.ok(run.patch_proposal_id);
      const patch = db.prepare("SELECT verification,status FROM patch_proposals WHERE id=?")
        .get(run.patch_proposal_id) as { verification: string; status: string };
      const expected = scenario === "green" || scenario === "fixed" ? "verified"
        : scenario === "persistent-red" ? "failed" : "unverified";
      assert.equal(patch.verification, expected);
      assert.equal(patch.status, "pending", "aucune application automatique du patch");
      const expectedAttempts = scenario === "fixed" ? 1 : scenario === "persistent-red" ? 2 : 0;
      assert.equal(verifications, expectedAttempts + 1);
      assert.equal(executions, expectedAttempts + 1);
      for (const messages of executionMessages) {
        assert.ok(messages.includes(goal), "AUTO-FIX doit conserver l’objectif et ses contraintes");
      }
      const outcome = db.prepare("SELECT payload_json FROM audit_events WHERE kind='engine.verify_outcome' AND json_extract(payload_json,'$.run_id')=?")
        .get(run.id) as { payload_json: string };
      const proof = JSON.parse(outcome.payload_json);
      assert.equal(proof.attempts, expectedAttempts);
      assert.equal(proof.content_tree, identities.at(-1));
      if (scenario === "fixed") assert.notEqual(identities[0], identities[1]);
      if (scenario === "unknown-identity") assert.equal(proof.content_tree, null);
      if (scenario === "changed-mode") {
        const row = db.prepare("SELECT payload_json FROM audit_events WHERE kind='engine.verification_content_mismatch' AND json_extract(payload_json,'$.run_id')=?")
          .get(run.id) as { payload_json: string };
        const mismatch = JSON.parse(row.payload_json);
        assert.equal(mismatch.content_tested, identities[0]);
        assert.equal(mismatch.content_delivered, workspaceContentIdentity(root));
        assert.notEqual(mismatch.content_tested, mismatch.content_delivered);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test("attribution : la mission retient ses planificateurs dès leur choix, puis l'IA de son run agentique", async () => {
  setSetting("engine.plan_approval.enabled", "true");
  const council = (id: string) => ({
    id, displayName: id,
    async sendMessage() { return {}; },
    async *fetchReply() { yield { delta: `plan de ${id}` }; },
  }) as unknown as Connector;
  // Bureau v3 : chaque phase dit quelles IA la mènent (relais planificateurs → exécutant).
  const events: ServerEvent[] = [];
  const phases = () => events.flatMap((e) => (e.type === "engine.phase" && e.agents ? [`${e.phase}:${e.status}:${e.agents.join("+")}`] : []));
  const planned = await runEngine({
    goal: "planifie seulement",
    conversationId: createConversation("t", "projet", null).id,
    participants: [council("gemini"), council("claude")],
    emit: (e) => events.push(e),
    driver: mockDriver,
    workspaceProvider: async () => ws,
  });
  assert.equal(planned.status, "awaiting_plan_approval", planned.error ?? "");
  assert.deepEqual(planned.agent_ids, ["claude", "gemini"], "chef puis auditeurs");
  assert.deepEqual(phases(), ["plan:done:claude+gemini"]);
  setSetting("engine.plan_approval.enabled", "false");

  events.length = 0;
  const executed = await runEngine({
    goal: "exécute",
    conversationId: createConversation("t", "projet", null).id,
    emit: (e) => events.push(e),
    testMode: true,
    driver: { ...mockDriver, identity: { version: 1, provider: "openrouter", model: "x-ai/grok-4", endpoint: "https://openrouter.ai/api/v1" } },
    workspaceProvider: async () => ws,
  });
  assert.equal(executed.status, "done", executed.error ?? "");
  assert.deepEqual(executed.agent_ids, ["grok_api"]);
  assert.deepEqual(phases(), ["execute:started:grok_api"]);
});

test("un refus SQLite de clôture ne publie aucun succès et ne rejoue pas le pilote au redémarrage", async () => {
  const { reconcileEngineRunsAtBoot } = await import("./store.ts");
  const { listMessages, reconcileStreamingMessagesAtBoot } = await import("../db.ts");
  let calls = 0;
  for (const refus of [false, true, false]) {
    const conv = createConversation("Persistance terminale", "projet", null);
    const events: ServerEvent[] = [];
    if (refus) db.exec(`CREATE TEMP TRIGGER refus_cloture BEFORE UPDATE OF status ON engine_runs
      WHEN NEW.status='done' BEGIN SELECT RAISE(FAIL,'refus terminal de la fixture'); END`);
    let run;
    try {
      run = await runEngine({
        goal: "résumer un texte", conversationId: conv.id, testMode: true,
        emit: (e) => events.push(e), workspaceProvider: async () => ws,
        driver: { ...mockDriver, complete: async () => { calls++; return mockDriver.complete(); } },
      });
    } finally { if (refus) db.exec("DROP TRIGGER refus_cloture"); }
    const attendu = refus ? "error" : "done";
    const persisted = getEngineRun(run.id);
    assert.equal(run.status, attendu);
    assert.equal(persisted?.status, attendu);
    assert.ok(persisted?.finished_at);
    const message = listMessages(conv.id).find((m) => m.author_id === "engine");
    assert.equal(message?.status, attendu);
    assert.deepEqual(events.filter((e) => e.type === "message.done" && e.messageId === message?.id).map((e) => e.type === "message.done" && e.status), [attendu]);
    reconcileEngineRunsAtBoot();
    reconcileStreamingMessagesAtBoot();
    assert.equal(getEngineRun(run.id)?.status, attendu);
    assert.equal(listMessages(conv.id).find((m) => m.id === message?.id)?.status, attendu);
  }
  assert.equal(calls, 3);
});
