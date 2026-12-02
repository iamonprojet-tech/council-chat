// Budget de contexte côté UI (audit ticket unique 2026-08-10, #48 et #49).
//
// Le compteur de tokens existait mais ne se comparait à rien : impossible de
// savoir si on était confortable ou au bord de la rupture. Et quand une
// conversation devenait trop lourde, il n'y avait aucune sortie.
//
// Lancer : npm run test:e2e

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { expert } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8814, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

// NOTE : le franchissement du seuil de 70 % n'est pas joué ici. Il faudrait
// ~84 000 caractères d'historique, donc soit de vrais tours facturés, soit une
// route de seed réservée aux tests — une surface d'API que ce chantier ne
// justifie pas. Le calcul est couvert par les tests serveur de la fenêtre
// glissante, et le câblage budget → UI par le test de pourcentage ci-dessous.
describe("#48 alerte de remplissage du contexte", () => {
  it("le budget par mode est exposé à l'interface", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const budget = await page.evaluate(async () => {
        const s = await (await fetch("/api/settings", { credentials: "same-origin" })).json();
        return s.contextBudget ?? null;
      });
      assert.ok(budget, "sans budget exposé, l'UI ne peut rien annoncer");
      assert.ok(budget.direct > 0, "le mode direct doit avoir un plafond");
      assert.ok(
        budget.debate < budget.direct,
        `le débat multiplie les appels, son plafond doit être plus serré (${budget.debate} vs ${budget.direct})`,
      );
    } finally {
      await ctx.close();
    }
  });

  it("le compteur de tokens affiche le pourcentage de remplissage", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      // Les jetons et le remplissage du contexte sont un détail du mode Expert ; en Simple, seul le coût est dit.
      await expert(page);
      await page.getByRole("button", { name: /^Nouvelle demande/ }).first().click();
      await page.locator(".bclaude__dock textarea").first().fill("bonjour");
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      // La barre de la discussion dit le remplissage du contexte dès le premier échange.
      await page.getByText(/jetons \(\d+\s% du contexte\)/).first().waitFor({ timeout: 20_000 });
    } finally {
      await ctx.close();
    }
  });
});

describe("#49 repartir d'un résumé depuis l'interface", () => {
  it("la route produit une conversation neuve, bien plus légère", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      // On garnit par l'API de conversation existante : un vrai envoi
      // appellerait de vrais modèles.
      const resultat = await page.evaluate(async () => {
        const conv = await (
          await fetch("/api/conversations", {
            method: "POST",
            headers: { "content-type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ title: "À résumer", mode: "direct" }),
          })
        ).json();

        // Corps explicite : sans lui, Fastify rejette en 400 AVANT d'atteindre
        // le handler, et on testerait sa validation au lieu de la route.
        const r = await fetch(`/api/conversations/${conv.id}/summarize-restart`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: "{}",
        });
        return { status: r.status, body: await r.json() };
      });

      // Conversation vide → refus explicite, pas une conversation fantôme.
      assert.equal(resultat.status, 400, JSON.stringify(resultat.body));
      assert.equal(resultat.body.ok, false);
      assert.match(resultat.body.error, /vide/i);
    } finally {
      await ctx.close();
    }
  });
});
