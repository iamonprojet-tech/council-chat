// Spec 007 — garde-fou de MISSION du moteur : Σ coût des runs agentiques de la
// mission (registre en mémoire), évalué aux frontières de phase et avant chaque
// auto-fix. Driver, verify et diff injectés : aucun réseau, aucun git.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDriver } from "../agentic/driver.ts";
import type { VerifyResult } from "./verify_step.ts";
import type { ServerEvent } from "../protocol.ts";
import type { EngineWorkspace } from "./workspace_context.ts";

const SCRATCH = mkdtempSync(join(tmpdir(), "boby-engine-guard-"));
process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(SCRATCH, "test.sqlite");
process.env.BOBY_LOG_DIR = process.env.BOBY_LOG_DIR ?? SCRATCH;

const { runEngine } = await import("./run_engine.ts");
const { _resetForTest, getEngineRun } = await import("./store.ts");
const { createConversation, db, setSetting } = await import("../db.ts");
const { runCostLedger } = await import("../guard/run_guard.ts");

const GOAL = "produire result.txt vert sans modifier les assertions existantes";

beforeEach(() => {
  _resetForTest();
  runCostLedger._resetForTest();
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT OR IGNORE INTO projects (id,name,root_path,color,created_at,updated_at,archived_at,slug,repo_path)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run("proj-guard", "proj-guard", null, "#fff", ts, ts, null, "proj-guard", "/tmp/proj-guard");
  db.prepare("DELETE FROM settings WHERE key LIKE 'guard.%'").run();
  setSetting("engine.plan_approval.enabled", "false");
  setSetting("engine.verify.enabled", "true");
  setSetting("engine.review.enabled", "false");
  setSetting("engine.autofix.max_attempts", "2");
  delete process.env.BOBY_CONTINUITY_MODE;
});

interface Scenario {
  executions: number;
  verifications: number;
  events: ServerEvent[];
  run: Awaited<ReturnType<typeof runEngine>>;
  costs: number[];
}

/**
 * Mission « verify rouge » : exécution puis jusqu'à 2 auto-fix. `greenFrom` =
 * n° d'exécution (1 = exécution initiale) à partir duquel le driver écrit
 * « green » (le verify suivant passe) ; défaut : jamais.
 */
async function redMission(greenFrom = Infinity): Promise<Scenario> {
  const root = mkdtempSync(join(tmpdir(), "boby-engine-guard-ws-"));
  const artifact = join(root, "result.txt");
  const ws: EngineWorkspace = {
    projectId: "proj-guard", slug: "proj-guard", repoPath: root, targetRepoPath: root,
    baseRef: "0000000000000000000000000000000000000000", created: true,
  };
  const state: Scenario = { executions: 0, verifications: 0, events: [], run: undefined as never, costs: [] };
  const driver: ToolDriver = {
    model: "mock-opus",
    complete: async () => {
      state.executions += 1;
      writeFileSync(artifact, state.executions >= greenFrom ? "green\n" : "red\n");
      chmodSync(artifact, 0o600);
      return { content: "travail terminé.", thinking: "", tool_calls: [], finish_reason: "stop" };
    },
  };
  const firstCostRow = (db.prepare("SELECT COALESCE(MAX(rowid),0) AS r FROM audit_events").get() as { r: number }).r;
  try {
    const conv = createConversation(`guard ${state.executions}`, "projet", null);
    state.run = await runEngine({
      goal: GOAL, conversationId: conv.id, emit: (e) => state.events.push(e), driver,
      workspaceProvider: async () => ws,
      workspacePreflight: async () => ({ clean: true, entries: [], summary: "fixture propre" }),
      verifyRunner: async (): Promise<VerifyResult> => {
        state.verifications += 1;
        const result = spawnSync(process.execPath, ["--input-type=module", "-e",
          'import assert from "node:assert/strict"; import {readFileSync} from "node:fs"; assert.equal(readFileSync(process.argv[1],"utf8"),"green\\n");', artifact],
        { encoding: "utf8", timeout: 5_000, env: { PATH: "/usr/bin:/bin" } });
        return {
          ran: true, ok: result.status === 0, command: "fixture assertion", cwd: root,
          summary: result.status === 0 ? "fixture PASS" : "fixture assertion failed",
          isolated: false, exitCode: result.status, signal: result.signal, timedOut: false,
          stdout: result.stdout, stderr: result.stderr, stdoutTruncated: false, stderrTruncated: false, durationMs: 1,
        };
      },
      diffCollector: async () =>
        "diff --git a/result.txt b/result.txt\nnew file mode 100644\n--- /dev/null\n+++ b/result.txt\n@@ -0,0 +1 @@\n+red\n",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // Un run agentique = un tour modèle : chaque audit agentic.cost est le coût d'un run.
  state.costs = (db.prepare(
    "SELECT payload_json FROM audit_events WHERE kind='agentic.cost' AND rowid > ? ORDER BY rowid",
  ).all(firstCostRow) as Array<{ payload_json: string }>).map((r) => (JSON.parse(r.payload_json) as { call_usd: number }).call_usd);
  return state;
}

function guardAudits(runId: string): Array<Record<string, unknown>> {
  return (db.prepare(
    "SELECT payload_json FROM audit_events WHERE kind='engine.guard' AND json_extract(payload_json,'$.run_id')=? ORDER BY rowid",
  ).all(runId) as Array<{ payload_json: string }>).map((r) => JSON.parse(r.payload_json) as Record<string, unknown>);
}

test("mission sous le cap : exécution + 2 auto-fix, palier healthy, mission oubliée du registre au terminal", async () => {
  setSetting("guard.engine.max_usd_per_mission", "100");
  const s = await redMission();
  assert.equal(s.run.status, "done", s.run.error ?? "");
  assert.equal(s.executions, 3, "exécution + 2 tentatives d'auto-fix");
  assert.equal(s.verifications, 3);
  assert.equal(s.costs.length, 3);
  assert.ok(s.costs.every((c) => c > 0), "le driver mock n'est pas une simulation : chaque run coûte");
  assert.equal(s.run.guard_level, null, "jamais de changement de palier : rien n'est écrit");
  assert.deepEqual(guardAudits(s.run.id), []);
  assert.equal(s.events.some((e) => e.type === "run.guard"), false);
  assert.equal(runCostLedger.missionSpendUsd(s.run.id), 0, "forgetMission au terminal");
});

test("cap $ mission atteint entre execute et auto-fix → aucun nouveau runAgenticLoop, guard_level stopped, statut error, audit engine.guard", async () => {
  setSetting("guard.engine.max_usd_per_mission", "0.0001");
  const s = await redMission();
  assert.equal(s.run.status, "error");
  assert.equal(s.run.guard_level, "stopped");
  assert.match(s.run.guard_reason ?? "", /% du plafond \$ de la mission \(0\.00 \$\) atteint/);
  assert.match(s.run.error ?? "", /garde-fou : plafond \$ de la mission atteint/);
  assert.equal(s.run.patch_proposal_id, null, "aucune livraison");
  assert.equal(s.executions, 1, "aucun auto-fix : un seul run agentique");
  assert.equal(s.verifications, 0, "le verify n'a même pas été lancé");
  const audits = guardAudits(s.run.id);
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.from, "healthy");
  assert.equal(audits[0]!.to, "stopped");
  assert.equal(audits[0]!.beat, "execute→verify");
  assert.deepEqual(audits[0]!.trigger, ["mission_cost"]);
  assert.equal(audits[0]!.cap_usd, 0.0001);
  const ws = s.events.find((e) => e.type === "run.guard");
  assert.ok(ws && ws.type === "run.guard" && ws.surface === "engine" && ws.level === "stopped" && ws.runId === s.run.id);
  assert.equal(getEngineRun(s.run.id)?.guard_level, "stopped");
});

test("cap franchi par le 1er auto-fix → steering après l'exécution, 2e tentative refusée (aucun nouveau run), stopped", async () => {
  // Mesure : coût d'une exécution (E) et d'un auto-fix (F) sur une mission sans plafond.
  setSetting("guard.engine.max_usd_per_mission", "100");
  const probe = await redMission();
  const [E, F] = probe.costs as [number, number, number];
  assert.ok(F > E, "le goal d'auto-fix (objectif + sortie de test) coûte plus que l'exécution");
  // Cap tel que : E ≥ 75 % du cap (steering après l'exécution), E + F > cap (stopped au retour du 1er fix).
  const cap = E / 0.8;
  assert.ok(E + F > cap);
  setSetting("guard.engine.max_usd_per_mission", String(cap));
  const s = await redMission();
  assert.equal(s.run.status, "error");
  assert.equal(s.run.guard_level, "stopped");
  assert.equal(s.executions, 2, "exécution + 1 auto-fix ; la 2e tentative n'a jamais relancé la boucle");
  assert.equal(s.verifications, 1, "la dépense du fix est réévaluée à son retour : aucun re-verify après le cap");
  assert.equal(s.run.patch_proposal_id, null);
  const audits = guardAudits(s.run.id);
  assert.deepEqual(audits.map((a) => [a.from, a.to, a.beat]), [
    ["healthy", "steering", "execute→verify"],
    ["steering", "stopped", "autofix:1→verify"],
  ]);
  assert.match(String(audits[0]!.reason), /^\d+ % du plafond \$ de la mission/);
  const levels = s.events.filter((e) => e.type === "run.guard" && e.surface === "engine").map((e) => (e as { level: string }).level);
  assert.deepEqual(levels, ["steering", "stopped"]);
});

// Finding Codex #197 [P1] : la dépense d'un auto-fix n'était réévaluée qu'au
// DÉMARRAGE de la tentative suivante. Un fix qui franchit le cap puis passe le
// verify (`pass`), ou la dernière tentative autorisée (`exhausted`), ne
// rencontrait plus aucun battement : la mission filait vers la livraison.
test("cap franchi par le 1er auto-fix puis verify VERT → stopped au retour du fix, aucune livraison (Codex #197 P1)", async () => {
  setSetting("guard.engine.max_usd_per_mission", "100");
  const probe = await redMission();
  const [E, F] = probe.costs as [number, number, number];
  const cap = E / 0.8;
  assert.ok(E + F > cap);
  setSetting("guard.engine.max_usd_per_mission", String(cap));
  // Le fix (2e exécution) écrit « green » : sans réévaluation au retour, le verify
  // passe et la mission livre malgré le plafond dépassé.
  const s = await redMission(2);
  assert.equal(s.run.status, "error");
  assert.equal(s.run.guard_level, "stopped");
  assert.match(s.run.error ?? "", /garde-fou : plafond \$ de la mission atteint/);
  assert.equal(s.run.patch_proposal_id, null, "aucune livraison au-delà du cap, même verify vert");
  assert.equal(s.executions, 2);
  assert.equal(s.verifications, 1, "le verify vert n'a même pas été relancé : le cap prime");
  const audits = guardAudits(s.run.id);
  assert.deepEqual(audits.map((a) => [a.from, a.to, a.beat]), [
    ["healthy", "steering", "execute→verify"],
    ["steering", "stopped", "autofix:1→verify"],
  ]);
});

test("la dernière tentative d'auto-fix franchit le cap (verify toujours rouge) → stopped, aucune livraison (Codex #197 P1)", async () => {
  setSetting("guard.engine.max_usd_per_mission", "100");
  const probe = await redMission();
  const [E, F1, F2] = probe.costs as [number, number, number];
  // Cap tel que : E + F1 < cap (la 2e tentative est autorisée), E + F1 + F2 > cap (franchi par la dernière).
  const cap = E + F1 + F2 / 2;
  setSetting("guard.engine.max_usd_per_mission", String(cap));
  const s = await redMission();
  assert.equal(s.run.status, "error");
  assert.equal(s.run.guard_level, "stopped");
  assert.equal(s.run.patch_proposal_id, null);
  assert.equal(s.executions, 3, "exécution + 2 auto-fix (toutes autorisées au départ)");
  assert.equal(s.verifications, 2, "aucun re-verify après le dernier fix : le cap est vu à son retour");
  const audits = guardAudits(s.run.id);
  const last = audits[audits.length - 1]!;
  assert.equal(last.to, "stopped");
  assert.equal(last.beat, "autofix:2→verify");
  assert.equal(getEngineRun(s.run.id)?.guard_level, "stopped");
});

test("guard.enabled=false → aucun battement de mission même sous un cap minuscule", async () => {
  setSetting("guard.engine.max_usd_per_mission", "0.0001");
  setSetting("guard.enabled", "false");
  const s = await redMission();
  assert.equal(s.run.status, "done", s.run.error ?? "");
  assert.equal(s.executions, 3);
  assert.equal(s.run.guard_level, null);
  assert.deepEqual(guardAudits(s.run.id), []);
});
