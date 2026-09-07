// Anti-régression BOBY-AUDIT-0001 / BOBY-AUDIT-0002 — confidentialité de l'objectif.
//
// Défaut d'origine : l'objectif de mission (texte libre saisi par l'utilisateur)
// était recopié en clair dans la chaîne d'audit append-only — via `goal` sur
// `engine.start`/`engine.resume`/`agentic.start`, et via le champ libre `reason`
// de `mcp.tool.confirm.request`, lui-même reprojeté par `/api/audit`.
// La chaîne étant immuable et ancrée WORM, la fuite était définitive.
//
// Contrat vérifié ici : une sentinelle synthétique placée dans l'objectif ne se
// retrouve NI dans `audit_events`, NI dans le miroir JSONL, NI dans la
// projection publique — mais reste lisible dans son stockage métier.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Isolation OBLIGATOIRE avant tout import de db.ts.
const SCRATCH = mkdtempSync(join(tmpdir(), "boby-audit-privacy-"));
process.env.BOBY_DB_PATH = process.env.BOBY_DB_PATH ?? join(SCRATCH, "t.sqlite");
process.env.BOBY_DATA_ROOT = process.env.BOBY_DATA_ROOT ?? SCRATCH;
process.env.BOBY_AUDIT_JSONL_PATH = process.env.BOBY_AUDIT_JSONL_PATH ?? join(SCRATCH, "audit.jsonl");
process.env.BOBY_GATEWAY_KEY =
  process.env.BOBY_GATEWAY_KEY ?? "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const { createConversation, db, insertAuditEvent } = await import("../db.ts");
const { createEngineRun } = await import("./store.ts");
const { createPlanConfirm } = await import("./plan_approval.ts");
const { getPendingConfirm } = await import("../mcp/gateway/human_confirm.ts");
const { projeterEvenementAudit } = await import("../audit_view.ts");
const { goalFingerprint, reasonFingerprint } = await import("../audit_goal.ts");

// Sentinelle SYNTHÉTIQUE — jamais un secret réel (consigne de mission).
const SENTINELLE = "AUDIT-SENTINEL-7f3a9c-objectif-confidentiel";

function auditRowsContaining(needle: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM audit_events WHERE payload_json LIKE ?")
    .get(`%${needle}%`) as { n: number };
  return row.n;
}

function jsonlOccurrences(needle: string): number {
  const path = process.env.BOBY_AUDIT_JSONL_PATH as string;
  if (!existsSync(path)) return 0;
  return readFileSync(path, "utf8").split(needle).length - 1;
}

test("un objectif sentinelle n'entre ni dans audit_events ni dans le miroir JSONL", () => {
  const conversation = createConversation("conv-sentinelle", "projet", null);
  const goal = `Migrer la facturation ${SENTINELLE} avant vendredi`;
  const run = createEngineRun({ conversation_id: conversation.id, goal });

  const confirmId = createPlanConfirm(run, "PLAN: étape 1", goal, "bibi");

  assert.equal(
    auditRowsContaining(SENTINELLE),
    0,
    "la sentinelle ne doit apparaître dans AUCUN événement d'audit",
  );
  assert.equal(
    jsonlOccurrences(SENTINELLE),
    0,
    "la sentinelle ne doit apparaître dans AUCUNE ligne du miroir JSONL",
  );

  // …mais l'objectif reste disponible dans son stockage métier.
  const stored = db
    .prepare("SELECT goal FROM engine_runs WHERE id=?")
    .get(run.id) as { goal: string };
  assert.ok(stored.goal.includes(SENTINELLE), "l'objectif doit rester lisible dans engine_runs");

  // Le motif d'approbation référence la mission, pas son contenu.
  const confirm = getPendingConfirm(confirmId);
  assert.ok(confirm);
  assert.ok(!confirm.reason.includes(SENTINELLE), `motif fuité : ${confirm.reason}`);
  assert.ok(confirm.reason.includes(run.id), "le motif doit référencer la mission par son id");
});

test("l'événement confirm.request porte une empreinte, jamais le motif en clair", () => {
  const row = db
    .prepare(
      "SELECT payload_json FROM audit_events WHERE kind='mcp.tool.confirm.request' ORDER BY id DESC LIMIT 1",
    )
    .get() as { payload_json: string } | undefined;
  assert.ok(row, "un événement confirm.request doit exister");
  const payload = JSON.parse(row.payload_json) as Record<string, unknown>;
  assert.equal(payload.reason, undefined, "le motif libre ne doit plus être écrit");
  assert.equal(typeof payload.reason_sha256, "string");
  assert.equal(typeof payload.reason_length, "number");
});

test("la projection /api/audit masque `reason` des confirm historiques", () => {
  // Événement HISTORIQUE : écrit avant le correctif, donc porteur du texte.
  // La chaîne est append-only : impossible de le réécrire, il faut le masquer
  // à la lecture.
  const historique = {
    id: 424242,
    ts: new Date().toISOString(),
    kind: "mcp.tool.confirm.request",
    actor: "mcp.gateway",
    payload: {
      confirm_id: "c-legacy",
      risk_level: "medium",
      reason: `Approbation du plan moteur — ${SENTINELLE}`,
    },
    prev_event_id: null,
  };
  const projete = projeterEvenementAudit(historique as never);
  assert.equal(projete.payload.reason, undefined, "`reason` doit être masqué sur ce kind");
  assert.equal(
    JSON.stringify(projete).includes(SENTINELLE),
    false,
    "la sentinelle ne doit pas ressortir de la projection",
  );
  assert.ok(projete.champs_masques >= 1, "le masquage doit être compté");
});

test("la projection conserve `reason` pour les kinds qui n'ont jamais porté de texte utilisateur", () => {
  const autre = {
    id: 424243,
    ts: new Date().toISOString(),
    kind: "auth.login.denied",
    actor: "auth",
    payload: { reason: "token_invalide", ok: false },
    prev_event_id: null,
  };
  const projete = projeterEvenementAudit(autre as never);
  assert.equal(projete.payload.reason, "token_invalide", "pas de sur-masquage");
});

test("les empreintes sont stables, non réversibles et dimensionnées", () => {
  const a = goalFingerprint("objectif alpha");
  const b = goalFingerprint("objectif alpha");
  const c = goalFingerprint("objectif beta");
  assert.equal(a.goal_sha256, b.goal_sha256);
  assert.notEqual(a.goal_sha256, c.goal_sha256);
  assert.match(a.goal_sha256, /^[a-f0-9]{64}$/);
  assert.equal(a.goal_length, "objectif alpha".length);
  assert.equal(JSON.stringify(a).includes("objectif"), false);
  const r = reasonFingerprint("motif quelconque");
  assert.match(r.reason_sha256, /^[a-f0-9]{64}$/);
  assert.equal(r.reason_length, "motif quelconque".length);
});

test("engine.start / agentic.start n'émettent plus la clé `goal`", () => {
  // Contrat direct sur la chaîne : aucun événement de ces kinds ne porte `goal`.
  insertAuditEvent("engine.start", "engine", {
    run_id: "r-contract",
    ...goalFingerprint(`objectif ${SENTINELLE}`),
  });
  const rows = db
    .prepare(
      "SELECT payload_json FROM audit_events WHERE kind IN ('engine.start','engine.resume','agentic.start')",
    )
    .all() as { payload_json: string }[];
  assert.ok(rows.length > 0);
  for (const r of rows) {
    const payload = JSON.parse(r.payload_json) as Record<string, unknown>;
    assert.equal(payload.goal, undefined, `clé \`goal\` présente : ${r.payload_json}`);
  }
  assert.equal(auditRowsContaining(SENTINELLE), 0);
});
