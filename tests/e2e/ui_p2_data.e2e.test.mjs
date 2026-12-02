// Tests e2e de la bande P2 « données » (audit ticket unique 2026-08-10,
// #35, #36, #37).
//
//   #35 les runs agentiques se chargeaient par blocs de 100 sans page suivante
//       ni filtre : au-delà, les plus anciens étaient inatteignables ;
//   #36 vérifie l'état vide des Propositions — le ticket le décrivait comme un
//       « 0 » nu ; une passe précédente l'avait déjà remplacé par un état
//       explicatif. Le test verrouille l'acquis ;
//   #37 les panneaux affichaient « Chargement… » à la place d'un squelette.
//
// Lancer : npm run test:e2e

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8804 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("#35 filtre et pagination des runs agentiques", () => {
  it("le filtre de statut est envoyé au serveur, pas appliqué sur la page courante", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const requetes = [];
      page.on("request", (r) => {
        if (r.url().includes("/api/agentic/runs?")) requetes.push(r.url());
      });

      await goTo(page, "Runs agentiques");
      await page.waitForSelector("#agentic-status", { timeout: 10_000 });

      await page.selectOption("#agentic-status", "error");
      await page.waitForTimeout(900);

      assert.ok(
        requetes.some((u) => u.includes("status=error")),
        `le filtre doit repartir au serveur ; requêtes vues : ${requetes.join(", ")}`,
      );
      assert.ok(
        requetes.some((u) => u.includes("offset=")),
        "la requête doit être paginée (offset)",
      );
    } finally {
      await ctx.close();
    }
  });

  it("un filtre sans résultat le dit, et propose de le retirer", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Runs agentiques");
      await page.waitForSelector("#agentic-status", { timeout: 10_000 });
      await page.selectOption("#agentic-status", "error");
      await page.waitForTimeout(900);

      const texte = await page.locator(".cc-panel").innerText();
      assert.match(texte, /Aucun run/, "l'état vide doit être explicite");
      const retirer = await page.locator("button", { hasText: "Retirer le filtre" }).count();
      assert.equal(retirer, 1, "un filtre actif sans résultat doit pouvoir être retiré d'un clic");
    } finally {
      await ctx.close();
    }
  });
});

describe("#36 état vide des Propositions", () => {
  it("explique l'absence de proposition au lieu d'afficher un « 0 » nu", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Propositions");
      const panel = page.locator('[data-slot="a-valider"]');
      await panel.getByText("Rien à valider.", {exact:true}).waitFor();
      const texte = await panel.innerText();
      assert.match(texte, /propositions de la surveillance autonome/i, "l’état vide doit nommer la source des propositions");
    } finally {
      await ctx.close();
    }
  });
});

describe("#37 squelettes de chargement", () => {
  it("un panneau lent montre un squelette, pas le mot « Chargement »", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      // On retarde la réponse pour observer l'état de chargement, qui passe
      // trop vite en local pour être attrapé autrement.
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      await page.route("**/api/workflows?**", async route => { await hold; await route.continue(); });
      await goTo(page, "Propositions");
      const list = page.locator('[data-slot="a-valider"] [aria-busy="true"]').filter({has:page.locator('[data-slot="skeleton"]')}).first();
      let etat;
      try {
        await list.waitFor({timeout:10_000});
        etat = await list.evaluate(el => {
          const barre = el.querySelector('[data-slot="skeleton"]');
          return {
            busy: el.getAttribute("aria-busy"),
            hauteur: barre.getBoundingClientRect().height,
            anime: getComputedStyle(barre).animationName !== "none",
            motChargement: /Chargement…/.test(document.body.innerText),
          };
        });
      } finally { release(); }
      await page.locator('[data-slot="a-valider"]').getByText("Rien à valider.", {exact:true}).waitFor();

      assert.equal(etat.busy, "true", "le squelette doit s'annoncer comme un chargement");
      assert.ok(etat.hauteur > 0, "le squelette doit occuper la place des vraies lignes");
      assert.ok(etat.anime, "le miroitement doit être défini");
      assert.equal(etat.motChargement, false, "« Chargement… » ne doit plus être le seul retour");
    } finally {
      await ctx.close();
    }
  });
});
