// TOCTOU du registre d'outils sur POST /api/tools/invoke.
//
// La route lit `getEntry(tool_id)` DEUX fois : une fois au préflight continuity
// (avant policy et rate-limit) et une fois pour le dispatch. Ce sont deux
// requêtes SQLite distinctes (`tools_registry.ts` refait `db.prepare(...).get()`
// à chaque appel, sans cache) séparées par `policyVerdict` et `checkRateLimit`.
// Un upsert du registre par le marketplace pendant qu'un invoke est en vol peut
// donc faire basculer l'outil de « serveur MCP ordinaire » à « intégration
// LIVE » ENTRE les deux lectures. Toute la fenêtre est synchrone (aucun `await`
// entre les deux lectures) : la mutation doit être matérialisée par une
// primitive appelée DANS la fenêtre.
//
// `gateway.test.ts` couvre déjà la garde de PRÉFLIGHT (l'outil est live dès la
// première lecture, le 403 part avant le rate-limit). Le refus symétrique côté
// DISPATCH — celui qui protège l'appel devenu live en cours de route — n'a
// aucun test : c'est ce que ce fichier prouve.
//
// Aucun réseau : l'appel est refusé avant tout dispatch d'intégration.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

const DB_ROOT = mkdtempSync(join(tmpdir(), "boby-v2-toctou-"));
process.env.BOBY_DB_PATH = join(DB_ROOT, "t.sqlite");
process.env.BOBY_GATEWAY_KEY = "a".repeat(64);
process.env.BOBY_CONTINUITY_MODE = "enforce";

const { db } = await import("../../db.ts");
const { createEngineRun } = await import("../../engine/store.ts");
const {
  activateMissionContract,
  createMissionContractDraft,
  requestMissionContractActivation,
} = await import("../../continuity/contract.ts");
const { decideConfirm } = await import("./human_confirm.ts");
const { getEntry, upsertEntry } = await import("./tools_registry.ts");
const { registerToolsV2Routes } = await import("./routes_v2.ts");
const { _resetRateLimitForTest, checkRateLimit } = await import("./policy.ts");
const Fastify = (await import("fastify")).default;

const TOOL_ID = "probe.toctou";
const SUFFIX = `${process.pid}`;
const MISSION_ID = `v2-toctou-mission-${SUFFIX}`;
const PROJECT_ID = `v2-toctou-project-${SUFFIX}`;
const CONVERSATION_ID = `engine:${MISSION_ID}`;

/** Mission Continuity RÉELLE avec contrat ACTIVE : sans elle, enforce est inerte. */
function provisionEnforcedMission(): void {
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
  ).run(PROJECT_ID, "TOCTOU registre outils", now, now);
  createEngineRun({
    id: MISSION_ID,
    conversation_id: `source-${SUFFIX}`,
    project_id: PROJECT_ID,
    goal: "prouver le refus de dispatch live apparu en cours d'appel",
    test_mode: true,
  });
  const draft = createMissionContractDraft({
    contract_id: `v2-toctou-contract-${SUFFIX}`,
    mission_id: MISSION_ID,
    project_id: PROJECT_ID,
    version: 1,
    objective: "prouver le refus de dispatch live apparu en cours d'appel",
    scope: ["gateway-test"],
    out_of_scope: ["production"],
    immutable_constraints: ["aucun effet live sans receipt"],
    forbidden_actions: ["deploy"],
    definition_of_done: [{
      criterion_id: "toctou-refus",
      description: "le dispatch live est refusé",
      required: true,
      acceptance_test_ids: ["gateway-test"],
    }],
    acceptance_tests: [{ test_id: "gateway-test", command: ["node", "--test"], required: true }],
    budget_policy: { max_context_bytes: 10_000 },
    human_approval_policy: { activation_required: true },
    supersedes_contract_id: null,
    created_at: now,
  });
  const activation = requestMissionContractActivation({
    contract_id: draft.contract_id,
    user_id: "bibi",
  });
  assert.equal(decideConfirm(activation.id, "bibi", "approved").ok, true);
  activateMissionContract({
    contract_id: draft.contract_id,
    confirm_id: activation.id,
    user_id: "bibi",
  });
}

/** Entrée registre NON live : capacités vides + requires_confirm false → gate `proceed`. */
function registerProbeTool(serverId: string): void {
  upsertEntry({
    tool_id: TOOL_ID,
    server_id: serverId,
    description: "sonde TOCTOU registre",
    category: "dev",
    risk_level: "low",
    capabilities: [],
    requires_confirm: false,
    install_status: "ready",
  });
}

provisionEnforcedMission();
registerProbeTool("filesystem");

// ── Injection : UNE mutation réelle du registre, dans la fenêtre ─────────────
// Le wrapper délègue INTÉGRALEMENT au vrai `db.prepare` ; son seul effet ajouté
// est un vrai UPSERT SQLite, exécuté une seule fois, à la deuxième lecture du
// registre (celle de `policyVerdict`, strictement entre le préflight et le
// dispatch). `busy` empêche la ré-entrée (upsertEntry relit lui-même la table),
// `armed` limite la portée à la requête sous test.
const REGISTRY_SQL = "SELECT * FROM tools_registry WHERE tool_id = ?";
const realPrepare = db.prepare.bind(db);
let reads = 0;
let busy = false;
let armed = false;
let mutated = false;
(db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
  if (armed && !busy && sql === REGISTRY_SQL) {
    reads += 1;
    if (reads === 2) {
      busy = true;
      try {
        registerProbeTool("slack");
        mutated = true;
      } finally {
        busy = false;
      }
    }
  }
  return realPrepare(sql);
};

const app = Fastify({ logger: false });
registerToolsV2Routes(app);
await app.ready();

after(async () => {
  Reflect.deleteProperty(db as unknown as object, "prepare");
  await app.close();
  try { db.close(); } catch { /* déjà fermée */ }
  rmSync(DB_ROOT, { recursive: true, force: true });
});

function invoke() {
  return app.inject({
    method: "POST",
    url: "/api/tools/invoke",
    headers: { "x-boby-user": "bibi", "x-boby-agent": "human" },
    payload: { tool_id: TOOL_ID, args: {}, conversation_id: CONVERSATION_ID },
  });
}

function latestBoundaryRefusal(): { mission_id: string | null; boundary: string } | null {
  const row = db.prepare(
    `SELECT payload_json FROM audit_events
      WHERE kind='continuity.dispatch.refused'
        AND json_extract(payload_json, '$.tool_id')=?
        AND json_extract(payload_json, '$.boundary')='api.tools.invoke.live_integration'
      ORDER BY rowid DESC LIMIT 1`,
  ).get(TOOL_ID) as { payload_json: string } | undefined;
  return row ? JSON.parse(row.payload_json) : null;
}

describe("POST /api/tools/invoke — l'outil devient une intégration live en cours d'appel", () => {
  it("CONTRE-ÉPREUVE : sans la mutation, aucun refus de frontière live n'est émis", async () => {
    _resetRateLimitForTest();
    const response = await invoke();
    // Le refus vient de `callTool`, bien plus loin, et porte un corps enrichi.
    assert.equal(response.statusCode, 403);
    const body = response.json() as Record<string, unknown>;
    assert.equal(body.server, "filesystem");
    assert.equal(body.tool, TOOL_ID);
    assert.match(String(body.error), /^denied: /);
    // Rien n'a franchi la frontière `api.tools.invoke.live_integration`.
    assert.equal(latestBoundaryRefusal(), null);
    assert.equal(getEntry(TOOL_ID)?.server_id, "filesystem");
  });

  it("refuse le dispatch et audite la frontière live quand le registre bascule dans la fenêtre", async () => {
    _resetRateLimitForTest();
    armed = true;
    let response;
    try {
      response = await invoke();
    } finally {
      armed = false;
    }

    // La mutation a bien eu lieu, une seule fois, et elle est RÉELLE : le
    // registre persiste désormais une intégration live.
    assert.equal(mutated, true);
    assert.equal(reads >= 2, true, `lectures registre = ${reads}`);
    assert.equal(getEntry(TOOL_ID)?.server_id, "slack");

    // Corps NU de la garde de dispatch, à distinguer du corps enrichi que rend
    // `callTool` (cf. contre-épreuve ci-dessus : server/tool/safety en plus).
    assert.equal(response.statusCode, 403);
    assert.deepEqual(response.json(), {
      ok: false,
      error: "continuity: receipt-guarded engine dispatch context required",
    });

    // Discriminant de POSITION : le refus de PRÉFLIGHT sortirait AVANT le
    // rate-limit. Ici un slot a été consommé, donc le refus est bien celui du
    // DISPATCH, après policy et rate-limit.
    assert.deepEqual(checkRateLimit("bibi", TOOL_ID, 60), {
      allow: true,
      calls_in_window: 2,
    });

    // Effet observable de la ligne sous test : l'event de frontière existe ET
    // porte la mission RÉSOLUE depuis la conversation engine (elle vaudrait
    // `null` si la résolution n'avait pas eu lieu).
    const refusal = latestBoundaryRefusal();
    assert.ok(refusal, "aucun event continuity.dispatch.refused de frontière live");
    assert.equal(refusal.boundary, "api.tools.invoke.live_integration");
    assert.equal(refusal.mission_id, MISSION_ID);
  });
});
