// Audit ticket unique 2026-08-10, P0 #10 (b et c).
//
// Symptôme rapporté : générer un ordre de travail depuis une conversation vide
// renvoyait « Aucun JSON exploitable dans la réponse » avec, en réponse brute,
// « Discussion vide ». Le vrai défaut n'était pas le parsing — c'était de
// LANCER la génération (donc un appel LLM payant) sur une conversation qui
// n'avait rien à résumer, puis de présenter le symptôme comme une erreur de
// format.
//
// (c) le parseur est par ailleurs durci : un bloc ``` qui ne contient pas de
// JSON ne doit plus faire échouer l'extraction quand le JSON est ailleurs.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-workorder-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const dbMod = await import("./db.ts");
const { buildExecutorPrompt, generateWorkOrder, extractJson } = await import("./workorder.ts");

function seedMessages(conversationId: string, n: number): void {
  for (let i = 0; i < n; i++) {
    dbMod.insertMessage({
      conversation_id: conversationId,
      role: i % 2 === 0 ? "user" : "assistant",
      author_id: i % 2 === 0 ? "user" : "claude",
      author_name: i % 2 === 0 ? "Vous" : "Claude",
      content: `message utile numéro ${i} avec du contenu exploitable`,
      status: "done",
    });
  }
}

describe("generateWorkOrder — garde sur conversation trop pauvre (#10b)", () => {
  it("refuse cible vide et exécutant non supporté avant toute génération", async () => {
    const conv = dbMod.createConversation("cible invalide", "direct", null);
    const empty = await generateWorkOrder(conv.id, { projectPath: "" });
    assert.equal(empty.ok, false);
    assert.match((empty.errors ?? []).join(" "), /dossier projet cible requis/i);

    const unsupported = await generateWorkOrder(conv.id, {
      projectPath: "/tmp/x",
      executor: "gemini",
    });
    assert.equal(unsupported.ok, false);
    assert.match((unsupported.errors ?? []).join(" "), /exécutant indisponible/i);
  });

  it("refuse une conversation VIDE sans appeler le connecteur", async () => {
    const conv = dbMod.createConversation("vide", "direct", null);
    const res = await generateWorkOrder(conv.id, { projectPath: "/tmp/x" });

    assert.equal(res.ok, false);
    const joined = (res.errors ?? []).join(" ");
    assert.match(joined, /conversation/i);
    assert.doesNotMatch(
      joined,
      /Aucun JSON exploitable/,
      "l'utilisateur ne doit plus voir une erreur de PARSING pour une conversation vide",
    );
  });

  it("refuse une conversation à 1 seul message", async () => {
    const conv = dbMod.createConversation("un seul", "direct", null);
    seedMessages(conv.id, 1);
    const res = await generateWorkOrder(conv.id, { projectPath: "/tmp/x" });

    assert.equal(res.ok, false);
    assert.match((res.errors ?? []).join(" "), /conversation/i);
  });

  it("le message d'erreur dit quoi FAIRE, pas seulement ce qui a raté", async () => {
    const conv = dbMod.createConversation("vide2", "direct", null);
    const res = await generateWorkOrder(conv.id, { projectPath: "/tmp/x" });

    assert.match(
      (res.errors ?? []).join(" "),
      /échange|discute|message/i,
      "doit orienter vers l'action corrective",
    );
  });

  it("génère un work order valide depuis deux messages avec le connecteur mock local", async () => {
    const conv = dbMod.createConversation("discussion exploitable", "direct", null);
    seedMessages(conv.id, 2);

    const res = await generateWorkOrder(conv.id, {
      connectorId: "mock",
      projectPath: "/tmp/boby-workorder-coverage-project",
      executor: "codex",
      isolation: "sandbox",
    });

    assert.equal(res.ok, true, (res.errors ?? []).join(" ; "));
    assert.equal(res.workOrder?.project_path, "/tmp/boby-workorder-coverage-project");
    assert.equal(res.workOrder?.executor, "codex");
    assert.equal(res.workOrder?.isolation, "sandbox");
    assert.equal(res.workOrder?.requires_human_approval, true);
    assert.equal(res.row?.conversation_id, conv.id);
  });

  it("discussion qui reprend une pièce jointe : génération sans aucun outil", async () => {
    const { getConnector } = await import("./connectors/registry.ts");
    const mock = getConnector("mock")!;
    const originalSend = mock.sendMessage;
    const seen: Array<boolean | undefined> = [];
    const isolation: Array<string | undefined> = [];
    mock.sendMessage = async (req) => { seen.push(req.noTools); return originalSend.call(mock, req); };
    try {
      for (const marque of [false, true]) {
        const conv = dbMod.createConversation("pj", "direct", null);
        seedMessages(conv.id, 2);
        if (marque) dbMod.updateMessage(dbMod.listMessages(conv.id)[0]!.id, { meta: { from_attachment: true } });
        const res = await generateWorkOrder(conv.id, { connectorId: "mock", projectPath: "/tmp/boby-workorder-pj", executor: "codex", isolation: "host" });
        isolation.push(res.workOrder?.isolation);
      }
    } finally {
      mock.sendMessage = originalSend;
    }
    assert.deepEqual(seen, [false, true]);
    assert.deepEqual(isolation, ["host", "sandbox"], "jamais hors bac à sable depuis une pièce jointe");
    // Une IA en ligne de commande qui garde ses outils est refusée avant tout appel.
    const conv = dbMod.createConversation("pj codex", "direct", null);
    seedMessages(conv.id, 2);
    dbMod.updateMessage(dbMod.listMessages(conv.id)[0]!.id, { meta: { from_attachment: true } });
    const res = await generateWorkOrder(conv.id, { connectorId: "codex", projectPath: "/tmp/boby-workorder-pj", executor: "codex" });
    assert.equal(res.ok, false);
    assert.match((res.errors ?? []).join(" "), /garde ses outils/);
  });
});

describe("extractJson — tolérance au texte autour du JSON (#10c)", () => {
  it("extrait un JSON entouré de prose", () => {
    const parsed = extractJson('Voici le plan.\n{"goal":"faire X"}\nVoilà.');
    assert.deepEqual(parsed, { goal: "faire X" });
  });

  it("extrait un JSON dans un bloc ```json", () => {
    const parsed = extractJson('Réponse :\n```json\n{"goal":"faire Y"}\n```\n');
    assert.deepEqual(parsed, { goal: "faire Y" });
  });

  it("ignore une accolade dans une chaîne", () => {
    const parsed = extractJson('{"goal":"un } piège","ok":true}');
    assert.deepEqual(parsed, { goal: "un } piège", ok: true });
  });

  it("retombe sur le texte complet quand le PREMIER bloc ``` ne contient pas de JSON", () => {
    // Cas réel : le modèle illustre d'abord une commande shell dans un bloc,
    // puis donne le JSON. L'extraction s'arrêtait au premier bloc et rendait
    // null alors que le JSON était juste en dessous.
    const raw = "D'abord :\n```bash\nnpm test\n```\nPuis le plan :\n```json\n{\"goal\":\"faire Z\"}\n```";
    assert.deepEqual(extractJson(raw), { goal: "faire Z" });
  });

  it("rend null quand il n'y a réellement aucun JSON", () => {
    assert.equal(extractJson("Discussion vide"), null);
  });
});

describe("buildExecutorPrompt — chemin effectif et listes", () => {
  const workOrder = {
    project_name: "Boby",
    project_path: "/tmp/projet-declare",
    goal: "Livrer",
    executor: "codex" as const,
    tasks: ["Tester"],
    constraints: [],
    files_to_create: [],
    files_to_modify: ["src/app.ts"],
    acceptance_criteria: ["Les tests passent"],
    risk_level: "low" as const,
    requires_human_approval: true as const,
  };

  it("utilise le chemin déclaré par défaut et rend explicitement les listes vides", () => {
    const prompt = buildExecutorPrompt(workOrder);
    assert.match(prompt, /CHEMIN EFFECTIF : \/tmp\/projet-declare/);
    assert.match(prompt, /TÂCHES :\n- Tester/);
    assert.match(prompt, /CONTRAINTES :\n- \(aucun\)/);
    assert.match(prompt, /FICHIERS À CRÉER :\n- \(aucun\)/);
  });

  it("impose le chemin effectif fourni par l'exécuteur", () => {
    const prompt = buildExecutorPrompt(workOrder, "/tmp/worktree-verifie");
    assert.match(prompt, /CHEMIN EFFECTIF : \/tmp\/worktree-verifie/);
    assert.doesNotMatch(prompt, /CHEMIN EFFECTIF : \/tmp\/projet-declare/);
  });
});

describe("générateur disponible", () => {
  it("choisit Codex sans dépendre de Claude et annonce le générateur", async () => {
    const { getConnector } = await import("./connectors/registry.ts");
    const codex = getConnector("codex")!;
    const mock = getConnector("mock")!;
    const claude = getConnector("claude")!;
    const claudeSend = claude.sendMessage;
    claude.sendMessage = async () => { throw new Error("claude: not logged in"); };
    const original = { healthCheck: codex.healthCheck, sendMessage: codex.sendMessage, fetchReply: codex.fetchReply };
    codex.healthCheck = async () => ({ ok: true, authenticated: true, available: true, detail: "fixture connectée" });
    codex.sendMessage = mock.sendMessage.bind(mock);
    codex.fetchReply = mock.fetchReply.bind(mock);
    try {
      const conv = dbMod.createConversation("codex disponible", "direct", null);
      seedMessages(conv.id, 2);
      const res = await generateWorkOrder(conv.id, { executor: "codex", projectPath: "/tmp/projet" });
      assert.equal(res.ok, true, JSON.stringify(res.errors));
      assert.deepEqual(res.generator, { id: "codex", name: "Codex" });
    } finally { Object.assign(codex, original); claude.sendMessage = claudeSend; }
  });
});

it("se replie sur une IA connectée, exclut les IA coupées et refuse si aucune ne répond aux prérequis", async () => {
  const registry = await import("./connectors/registry.ts");
  const all = registry.getEnabledConnectors();
  const originals = all.map((c) => ({ c, health: c.healthCheck, send: c.sendMessage, fetch: c.fetchReply }));
  const gemini = registry.getConnector("gemini")!;
  const mock = registry.getConnector("mock")!;
  for (const c of all) c.healthCheck = async () => ({ ok: false, detail: "déconnectée" });
  gemini.healthCheck = async () => ({ ok: true, detail: "connectée" });
  gemini.sendMessage = mock.sendMessage.bind(mock);
  gemini.fetchReply = mock.fetchReply.bind(mock);
  const conv = dbMod.createConversation("repli", "direct", null);
  seedMessages(conv.id, 2);
  try {
    const res = await generateWorkOrder(conv.id, { executor: "codex", projectPath: "/tmp/projet" });
    assert.equal(res.ok, true, JSON.stringify(res.errors));
    assert.equal(res.generator?.id, "gemini");
    assert.equal(res.workOrder?.executor, "codex");
    registry.setKilled("gemini", true);
    const refused = await generateWorkOrder(conv.id, { executor: "codex", projectPath: "/tmp/projet" });
    assert.equal(refused.ok, false);
    assert.match(refused.errors!.join(), /Aucune IA connectée/);
  } finally {
    registry.setKilled("gemini", false);
    for (const { c, health, send, fetch } of originals) Object.assign(c, { healthCheck: health, sendMessage: send, fetchReply: fetch });
  }
});
