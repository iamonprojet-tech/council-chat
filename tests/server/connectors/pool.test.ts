import { strict as assert } from "node:assert";
import { describe, it, before } from "node:test";
import { getConnector, listConnectors } from "../../../src/server/connectors/registry.ts";
import { createConversation, listMessages } from "../../../src/server/db.ts";
import { runTurn } from "../../../src/server/orchestrator.ts";
import type { ServerEvent } from "../../../src/server/protocol.ts";

describe("Pool Connectors — Unit Tests", () => {
  const newConnectorIds = ["deepseek_api", "grok_api", "mistral_api", "qwen_api", "llama_api", "glm_api", "boby-local"];

  for (const id of newConnectorIds) {
    describe(`Connector: ${id}`, () => {
      it("doit être correctement enregistré dans le registry", () => {
        const c = getConnector(id);
        assert.ok(c, `Le connecteur ${id} n'est pas enregistré.`);
        assert.equal(c.tier, 1);
        assert.equal(c.kind, "http");
      });

      it("doit déclarer ses capacités", () => {
        const c = getConnector(id)!;
        assert.equal(typeof c.requiresManualLogin(), "boolean");
        assert.equal(typeof c.supportsGroupDebate(), "boolean");
        assert.equal(typeof c.supportsStreaming(), "boolean");
      });

      it("doit renvoyer un statut de santé lisible (healthCheck)", async () => {
        const c = getConnector(id)!;
        const h = await c.healthCheck();
        assert.equal(typeof h.ok, "boolean");
        assert.equal(typeof h.detail, "string");
      });

      it("doit produire une réponse non vide (live ou mock)", async () => {
        const c = getConnector(id)!;
        const req = {
          prompt: "Hello test",
          history: [],
          system: "Tu es un critique.",
        };
        const handle = await c.sendMessage(req);
        assert.equal(handle.connectorId, id);

        const chunks: string[] = [];
        for await (const chunk of c.fetchReply(handle)) {
          chunks.push(chunk.delta);
        }
        const fullText = chunks.join("");
        // Live (OpenRouter/direct) ou mock : on exige seulement du contenu non vide.
        // Le mode mock ajoute "Mock" / "simulée" mais la suite tourne aussi en CI
        // avec OPENROUTER_API_KEY défini → réponse réelle libre.
        assert.ok(fullText.length > 0, "La réponse ne doit pas être vide.");
      });
    });
  }
});

describe("Pool Connectors — E2E Debate Test", () => {
  it("doit faire débattre 5 IAs (3 fixes + 2 du pool) et appeler le juge", async () => {
    const conv = createConversation("test-e2e-5-ia-debate", "debate");
    assert.ok(conv.id);

    const events: ServerEvent[] = [];
    const emit = (e: ServerEvent) => {
      events.push(e);
    };

    // 3 fixes (claude, codex, gemini) + 2 du pool (deepseek_api, grok_api)
    await runTurn(
      {
        type: "send",
        conversationId: conv.id,
        mode: "debate",
        text: "Quelle est la meilleure approche pour gérer les transactions SQL en Node ?",
        participantIds: ["claude", "codex", "gemini", "deepseek_api", "grok_api"],
        judgeId: "claude",
      },
      emit,
    );

    const messages = listMessages(conv.id);

    // Vérifier la présence du message utilisateur
    const userMsg = messages.find((m) => m.role === "user");
    assert.ok(userMsg, "Message utilisateur manquant.");

    // Vérifier les messages du Round 1 (réponses individuelles)
    const r1Messages = messages.filter((m) => m.round === 1);
    assert.equal(r1Messages.length, 5, `Attendu 5 réponses au Round 1, obtenu ${r1Messages.length}`);
    for (const m of r1Messages) {
      assert.ok(m.status === "done" || m.status === "error" || m.status === "cooldown", `Statut invalide: ${m.status}`);
      assert.ok(m.content.length > 0);
    }

    // Vérifier les messages du Round 2 (critiques croisées)
    const r2Messages = messages.filter((m) => m.round === 2);
    assert.equal(r2Messages.length, 5, `Attendu 5 critiques au Round 2, obtenu ${r2Messages.length}`);
    for (const m of r2Messages) {
      assert.ok(m.status === "done" || m.status === "error" || m.status === "cooldown", `Statut invalide: ${m.status}`);
      assert.ok(m.content.length > 0);
    }

    // Vérifier le Round 3 (Juge / Synthèse)
    const r3Messages = messages.filter((m) => m.round === 3);
    assert.equal(r3Messages.length, 1, `Attendu 1 message au Round 3, obtenu ${r3Messages.length}`);
    const judgeMsg = r3Messages[0];
    assert.equal(judgeMsg.role, "judge");
    assert.equal(judgeMsg.author_id, "claude");
    assert.equal(judgeMsg.status, "done");
    assert.ok(judgeMsg.content.length > 0);

    // Vérifier les flux d'événements émis
    assert.ok(events.some((e) => e.type === "round.start" && e.round === 1));
    assert.ok(events.some((e) => e.type === "round.start" && e.round === 2));
    assert.ok(events.some((e) => e.type === "round.start" && e.round === 3));
    assert.ok(events.some((e) => e.type === "turn.complete"));
  });
});
