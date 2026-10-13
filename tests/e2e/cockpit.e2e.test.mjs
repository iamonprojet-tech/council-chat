// Tests e2e du cockpit (audit UI 2026-08-10, P4 #28).
//
// Couvre les parcours demandés — nouvelle conversation, envoi de message,
// lancement de projet, navigation dans les 12 sections — plus les corrections
// de cette campagne qu'aucun test unitaire ne peut attraper : navigation après
// création, focus de la palette, vue détail projet, remontée d'erreur, drawer
// terminal qui recouvrait le composer, header mobile.
//
// Lancer : npm run test:e2e   (nécessite `npx playwright install chromium`)

import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

const NAV_SECTIONS = [
  "Discussions",
  "Studio",
  "Projets",
  "Missions",
  "Runs agentiques",
  "Propositions",
  "Catalogue",
  "Connecteurs",
  "Ordres de travail",
  "Atelier",
  "Mémoire",
  "Réglages",
];

let harness;

before(async () => {
  harness = await startHarness({ port: 8791, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("navigation", () => {
  it("les 12 sections s'affichent sans erreur de rendu", async () => {
    const { ctx, page } = await harness.newPage();
    const crashes = [];
    page.on("pageerror", (e) => crashes.push(String(e)));

    try {
      for (const label of NAV_SECTIONS) {
        await page.getByRole("button", { name: label, exact: true }).first().click();
        await page.waitForTimeout(500);

        // L'ErrorBoundary racine remplace le contenu en cas de crash de rendu.
        const boundary = await page.locator("text=/Une erreur est survenue|ErrorBoundary/i").count();
        assert.equal(boundary, 0, `section « ${label} » : fallback d'erreur affiché`);

        // Rien ne doit déborder horizontalement.
        const ov = await page.evaluate(() => ({
          s: document.documentElement.scrollWidth,
          c: document.documentElement.clientWidth,
        }));
        assert.ok(ov.s <= ov.c + 1, `section « ${label} » déborde : ${ov.s} > ${ov.c}`);
      }
      assert.deepEqual(crashes, [], "erreurs JS pendant la navigation");
    } finally {
      await ctx.close();
    }
  });
});

describe("conversation", () => {
  it("« Nouvelle conversation » route vers Discussions et focus le composer", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      // On part de Réglages : c'est le cas qui envoyait la frappe dans le
      // champ « dossier autorisé » (P0 #3).
      await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
      await page.waitForTimeout(600);

      await page.getByRole("button", { name: /Nouvelle conversation/ }).first().click();
      await page.waitForTimeout(1200);

      const composerVisible = await page.locator(".composer textarea, .bclaude__dock textarea").first().isVisible();
      assert.ok(composerVisible, "le composer doit être affiché après création");

      const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? "");
      assert.equal(focusedTag, "TEXTAREA", "le focus doit être dans la zone de saisie");

      // La frappe atterrit bien dans le composer, pas ailleurs.
      await page.keyboard.type("bonjour boby");
      const value = await page.locator(".bclaude__dock textarea").first().inputValue();
      assert.equal(value, "bonjour boby");
    } finally {
      await ctx.close();
    }
  });

  it("un message envoyé apparaît dans le fil et donne son titre à la conversation", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("button", { name: /Nouvelle conversation/ }).first().click();
      await page.waitForTimeout(1000);

      const textarea = page.locator(".bclaude__dock textarea").first();
      await textarea.click();
      await textarea.fill("Corrige le bug de login");
      await page.keyboard.press("Enter");

      // Le message utilisateur est persisté et rendu.
      await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor({ timeout: 20_000 });
      assert.ok(await page.getByText("Corrige le bug de login", { exact: true }).count());

      // Titre dérivé du 1er message (P1 #10) : la sidebar ne doit plus
      // afficher le gabarit « Conseil HH:MM ».
      await page.waitForFunction(
        () => [...document.querySelectorAll(".bclaude__conv-title")]
          .some((e) => e.textContent?.includes("Corrige le bug de login")),
        undefined,
        { timeout: 20_000 },
      );
    } finally {
      await ctx.close();
    }
  });
});

describe("projets", () => {
  it("« Voir détails » ouvre la vue détail du projet", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.evaluate(async () => {
        await fetch("/api/projects", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ name: "projet-e2e-detail" }),
        });
      });
      await page.getByRole("button", { name: "Projets", exact: true }).first().click();
      await page.waitForTimeout(1200);

      await page.locator("button", { hasText: "Voir détails" }).first().click();
      const dialog = page.locator('[aria-label="Détails du projet"]');
      await dialog.waitFor({ timeout: 10_000 });

      // Le dialogue s'ouvre AVANT la fin du chargement lifecycle : lire son
      // texte immédiatement ne verrait que « Chargement… ». On attend donc un
      // état terminal observable — fiche projet chargée OU erreur affichée —
      // au lieu d'une temporisation aveugle.
      await dialog
        .getByText("Statut", { exact: true })
        .or(dialog.getByRole("alert"))
        .first()
        .waitFor({ timeout: 20_000 });

      const txt = await dialog.innerText();
      assert.match(txt, /projet-e2e-detail/, `vue détail non chargée : ${txt}`);
      assert.match(txt, /STATUT/i, "la vue détail doit montrer le statut réel");
    } finally {
      await ctx.close();
    }
  });

  it("un lancement refusé affiche le motif renvoyé par le serveur", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      // Ce test vérifie la remontée d'un refus et non l'état du catalogue MCP.
      // Une registry froide rend aujourd'hui tous les modèles indisponibles ;
      // fournir ici un modèle disponible garde le scénario déterministe sans
      // prétendre qu'un connecteur réel est READY.
      await page.route("**/api/projects/templates", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            templates: [{
              id: "e2e-launch-refusal",
              name: "Modèle E2E",
              description: "Fixture locale sans connecteur",
              category: "test",
              available: true,
              unavailable_tools: [],
              ask_for: [],
            }],
          }),
        });
      });
      await page.getByRole("button", { name: "Projets", exact: true }).first().click();
      await page.waitForTimeout(1000);
      await page.locator("button", { hasText: "Lancer un projet" }).first().click();
      await page.waitForTimeout(600);

      // Premier modèle DISPONIBLE du dialogue. Les modèles sont désormais
      // des boutons sémantiques (et non des `<div>` cliquables) ; borner le
      // sélecteur au dialogue évite toujours la grille projet en arrière-plan.
      const launchDialog = page.getByRole("dialog", { name: "Lancer un nouveau projet" });
      await launchDialog.locator(".grid > button:not([disabled])").first().click();
      await page.waitForTimeout(500);

      // Nom laissé vide → refus, avec un message visible (P1 #11 : l'UI
      // avalait le 400 sans rien dire).
      await page.locator("button", { hasText: "Confirmer le lancement" }).click();
      await page.waitForTimeout(800);

      const alert = await page.locator('[role="alert"]').first().innerText().catch(() => "");
      const required = await page.evaluate(() => {
        const el = document.querySelector("form input[required]");
        return el ? !el.validity.valid : false;
      });
      assert.ok(
        alert.length > 0 || required,
        "un nom vide doit produire un refus explicite, pas un échec muet",
      );
    } finally {
      await ctx.close();
    }
  });

  it("filtrer par un statut sans projet vide la grille sans casser la page", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("button", { name: "Projets", exact: true }).first().click();
      await page.waitForTimeout(1000);
      await page.getByLabel("Filtrer par statut").selectOption("deployed");
      await page.waitForTimeout(500);
      const empty = await page.locator("text=/Aucun projet actif/").count();
      assert.ok(empty > 0, "un filtre sans résultat doit afficher l'état vide");
    } finally {
      await ctx.close();
    }
  });
});

describe("palette ⌘K", () => {
  it("prend le focus à l'ouverture — aucun caractère perdu", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.keyboard.press("Control+k");
      await page.waitForSelector(".cc-palette-input", { timeout: 5_000 });
      await page.keyboard.type("proj");

      const value = await page.locator(".cc-palette-input").inputValue();
      assert.equal(value, "proj", "les premiers caractères ne doivent pas être perdus");
    } finally {
      await ctx.close();
    }
  });
});

describe("drawer terminal", () => {
  it("ne recouvre jamais le composer, replié comme déplié", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.waitForTimeout(800);
      const measure = async () =>
        page.evaluate(() => {
          const g = (s) => {
            const e = document.querySelector(s);
            if (!e) return null;
            const b = e.getBoundingClientRect();
            return { top: b.top, bottom: b.bottom };
          };
          return { composer: g(".bclaude__dock-inner"), terminal: g(".cc-terminal") };
        });

      const fermé = await measure();
      assert.ok(
        fermé.composer.bottom <= fermé.terminal.top,
        `replié : composer ${fermé.composer.bottom} > terminal ${fermé.terminal.top}`,
      );

      await page.locator(".cc-terminal__toggle").click();
      await page.waitForTimeout(800);
      const ouvert = await measure();
      assert.ok(
        ouvert.composer.bottom <= ouvert.terminal.top,
        `déplié : composer ${ouvert.composer.bottom} > terminal ${ouvert.terminal.top}`,
      );
    } finally {
      await ctx.close();
    }
  });
});

describe("header mobile", () => {
  for (const width of [390, 430]) {
    it(`à ${width}px : loupe compacte, badge ⌘K masqué, palette plein écran`, async () => {
      const { ctx, page } = await harness.newPage({ width, height: 844 });
      try {
        const box = await page.locator(".bclaude__search").boundingBox();
        assert.ok(box.width <= 56, `la recherche doit être une icône, mesuré ${box.width}px`);

        const kbd = await page.locator(".bclaude__search kbd").isVisible().catch(() => false);
        assert.equal(kbd, false, "le badge ⌘K n'a pas de sens au doigt");

        const ov = await page.evaluate(() => ({
          s: document.documentElement.scrollWidth,
          c: document.documentElement.clientWidth,
        }));
        assert.ok(ov.s <= ov.c + 1, `header en débordement : ${ov.s} > ${ov.c}`);

        await page.locator(".bclaude__search").click();
        await page.waitForSelector(".cc-palette", { timeout: 5_000 });
        // L'ouverture joue `cc-palette-pop` (scale 0.98 → 1) : mesurer avant
        // la fin renvoie 382 pour 390. On attend que la transformation soit
        // retombée à l'identité.
        await page.waitForFunction(
          () => getComputedStyle(document.querySelector(".cc-palette")).transform === "none",
          undefined,
          { timeout: 5_000 },
        );
        // Comparé à clientWidth et non au viewport : la barre de défilement
        // verticale retire quelques pixels (425 pour 430).
        const pal = await page.evaluate(() => {
          const el = document.querySelector(".cc-palette");
          return { w: el.getBoundingClientRect().width, avail: document.documentElement.clientWidth };
        });
        assert.equal(
          Math.round(pal.w),
          pal.avail,
          "la palette doit occuper toute la largeur disponible",
        );
      } finally {
        await ctx.close();
      }
    });
  }
});

describe("routes réparées", () => {
  it("/api/terminal/status répond même terminal désactivé", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const res = await page.evaluate(async () => {
        const r = await fetch("/api/terminal/status", { credentials: "same-origin" });
        return { status: r.status, body: await r.json() };
      });
      assert.equal(res.status, 200, "la route ne doit pas être un 404");
      assert.equal(typeof res.body.enabled, "boolean");
    } finally {
      await ctx.close();
    }
  });

  it("un POST sans corps n'est plus rejeté en 400", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const status = await page.evaluate(async () => {
        const r = await fetch("/api/mcp/servers/inconnu-e2e/test", {
          method: "POST",
          credentials: "same-origin",
        });
        return r.status;
      });
      // 404 = le serveur n'existe pas, donc la requête a bien atteint le
      // handler. 400 signalerait le corps JSON vide refusé en amont.
      assert.equal(status, 404, `attendu 404 (serveur inconnu), reçu ${status}`);
    } finally {
      await ctx.close();
    }
  });
});


it("arrêt visible : une commande, accusé serveur puis nouveau tour", async () => {
  const commands = [];
  const {ctx, page} = await harness.newPage({beforeGoto: async p => {
    p.on("websocket", socket => socket.on("framesent", frame => {
      commands.push(JSON.parse(String(frame.payload)));
    }));
  }});
  try {
    await page.getByRole("button", {name: /Nouvelle conversation/}).first().click();
    const input = page.locator(".bclaude__dock textarea").first();
    await input.fill("E2E_STOP_PROBE");
    await page.getByRole("button", {name: "Envoyer", exact: true}).click();
    await page.getByText("Génération simulée en cours.", {exact: true}).waitFor();
    await page.getByRole("button", {name: "Stop", exact: true}).click();
    await page.getByRole("button", {name: /^(Stop|Arrêt en cours…)$/}).waitFor({state: "hidden"});
    assert.equal(commands.filter(command => command.type === "stop").length, 1);
    assert.equal(commands.find(command => command.type === "stop").conversationId, commands.find(command => command.type === "send").conversationId);
    await input.fill("Un nouveau tour après arrêt");
    await page.getByRole("button", {name: "Envoyer", exact: true}).click();
    await page.getByText("Réponse locale du fournisseur simulé.", {exact: true}).waitFor();
    assert.equal(commands.filter(command => command.type === "send").length, 2);
  } finally { await ctx.close(); }
});

// Spec 009 — menu `$` du composer : une skill `active` semée dans le laboratoire
// (fichier SKILL.md + rescan + activation via l'API authentifiée) apparaît en
// suggestion et l'entrée insère `$nom `.
describe("skills", () => {
  it("taper $ dans le composer ouvre le menu et liste une skill active semée", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      // BOBY_DATA_ROOT du laboratoire = dossier de la base jetable (e2e_lab_env.ts).
      const dir = join(dirname(harness.dbPath), "skills", "e2e-deploy");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "SKILL.md"),
        "---\nname: e2e-deploy\ndescription: Déploiement de test E2E\n---\nÉtape 1. Étape 2.\n",
      );
      const rescan = await page.request.post(`${harness.baseUrl}/api/skills/rescan`);
      assert.equal(rescan.status(), 200);
      const activate = await page.request.post(`${harness.baseUrl}/api/skills/e2e-deploy/activate`);
      assert.equal(activate.status(), 200);

      await page.getByRole("button", { name: /Nouvelle conversation/ }).first().click();
      await page.waitForTimeout(1000);
      const textarea = page.locator(".bclaude__dock textarea").first();
      await textarea.click();
      await page.keyboard.type("$");
      await page.locator(".composer__suggestion-name", { hasText: "$e2e-deploy" }).waitFor({ timeout: 10_000 });
      await page.keyboard.press("Enter");
      assert.equal(await textarea.inputValue(), "$e2e-deploy ");

      // Mémoire : la section Skills liste la skill, un seul <h1> sur la page.
      await page.getByRole("button", { name: "Mémoire", exact: true }).first().click();
      await page.getByRole("heading", { name: /Skills/ }).waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: /\$e2e-deploy/ }).first().waitFor({ timeout: 10_000 });
      const h1 = await page.evaluate(() => document.querySelectorAll("h1").length);
      assert.equal(h1, 1);
    } finally {
      await ctx.close();
    }
  });
});
