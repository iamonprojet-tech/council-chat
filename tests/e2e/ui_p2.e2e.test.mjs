// Tests e2e de la bande P2 « métadonnées + interface » (audit ticket unique
// 2026-08-10, #30, #32, #33, #34).
//
// Chacun de ces tests ÉCHOUE sans le correctif correspondant :
//   #30 la page n'avait ni <meta name="description"> ni og:image ;
//   #32 `.btn--success` / `.btn--danger-ghost` / `.btn--xs` étaient utilisés par
//       le panneau des ordres de travail SANS jamais avoir été définis :
//       « Approuver » tombait sur le style neutre pendant que « Rejeter »
//       s'affichait en aplat rouge, et les deux n'avaient pas la même hauteur ;
//   #33 le formulaire « Nouvelle session » de l'Atelier était du HTML brut
//       (<br/> pour la mise en page, champs non stylés) ;
//   #34 le curseur « Tours auto » était un contrôle natif brut, et son libellé
//       n'était lié à aucun champ.
//
// Lancer : npm run test:e2e

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8803, classroomEnabled: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

describe("#30 métadonnées de partage", () => {
  it("la page porte une description et une image de partage", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const meta = await page.evaluate(() => ({
        description: document.querySelector('meta[name="description"]')?.getAttribute("content") ?? "",
        ogImage: document.querySelector('meta[property="og:image"]')?.getAttribute("content") ?? "",
        ogTitle: document.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? "",
      }));
      assert.ok(meta.description.length > 30, `description absente ou trop courte : « ${meta.description} »`);
      assert.ok(meta.ogImage.length > 0, "og:image absente");
      assert.ok(meta.ogTitle.length > 0, "og:title absente (une image sans titre ne sert à rien)");

      // L'image doit exister vraiment, pas juste être déclarée.
      const status = await page.evaluate(
        async (src) => (await fetch(src, { method: "GET" })).status,
        meta.ogImage,
      );
      assert.equal(status, 200, `og:image déclarée mais introuvable (HTTP ${status})`);
    } finally {
      await ctx.close();
    }
  });
});

describe("#32 boutons de décision", () => {
  it("les classes de boutons utilisées par l'app sont réellement définies", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const styles = await page.evaluate(() => {
        const root = document.querySelector(".bclaude");
        const mesure = (cls) => {
          const b = document.createElement("button");
          b.className = cls;
          b.textContent = "test";
          root.appendChild(b);
          const s = getComputedStyle(b);
          const out = {
            background: s.backgroundColor,
            color: s.color,
            height: b.getBoundingClientRect().height,
            radius: s.borderTopLeftRadius,
            fontWeight: s.fontWeight,
          };
          b.remove();
          return out;
        };
        return {
          neutre: mesure("btn"),
          success: mesure("btn btn--success"),
          danger: mesure("btn btn--danger"),
          dangerGhost: mesure("btn btn--danger-ghost"),
          xs: mesure("btn btn--xs"),
        };
      });

      // Une classe non définie rend exactement comme `.btn` nu.
      assert.notEqual(
        styles.success.background, styles.neutre.background,
        "`.btn--success` n'est pas définie : l'action affirmative est indistinguable d'un bouton neutre",
      );
      assert.notEqual(
        styles.dangerGhost.color, styles.neutre.color,
        "`.btn--danger-ghost` n'est pas définie",
      );
      assert.ok(
        styles.xs.height < styles.neutre.height,
        `\`.btn--xs\` doit être plus compact que \`.btn\` (${styles.xs.height} vs ${styles.neutre.height})`,
      );

      // Approuver / Rejeter vivent dans la même rangée : même gabarit.
      assert.equal(
        styles.success.height, styles.danger.height,
        `« Approuver » et « Rejeter » doivent avoir la même hauteur (${styles.success.height} vs ${styles.danger.height})`,
      );
      assert.equal(styles.success.radius, styles.danger.radius, "même rayon de bordure attendu");
    } finally {
      await ctx.close();
    }
  });
});

describe("#33 formulaire de l'Atelier", () => {
  it("« Nouvelle session » utilise les champs de l'app, pas du HTML brut", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const [list] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === "/api/classroom/runs" && response.request().method() === "GET"),
        goTo(page, "Atelier"),
      ]);
      assert.equal(list.status(), 200);
      assert.deepEqual(await list.json(), { ok: true, runs: [] });
      await page.getByText("Aucune session pour l'instant", { exact: true }).waitFor();
      await page.getByRole("button", { name: "Nouvelle session", exact: true }).click();
      await page.getByRole("textbox", { name: "Nom", exact: true }).waitFor();

      const form = await page.evaluate(() => {
        const nom = document.querySelector("#classroom-name");
        if (!nom) return { trouve: false };
        const s = getComputedStyle(nom);
        const conteneur = nom.closest("div");
        return {
          trouve: true,
          borderWidth: parseFloat(s.borderTopWidth),
          radius: parseFloat(s.borderTopLeftRadius),
          // Un <label for> effectif : cliquer le libellé doit cibler le champ.
          labelLie: document.querySelector('label[for="classroom-name"]') !== null,
          brs: conteneur?.parentElement?.querySelectorAll("br").length ?? 0,
        };
      });

      assert.ok(form.trouve, "le champ « Nom » doit être identifiable");
      assert.ok(form.borderWidth > 0, "les champs doivent avoir la bordure des champs de l'app");
      assert.ok(form.radius > 0, "les champs doivent avoir le rayon des champs de l'app");
      assert.ok(form.labelLie, "chaque libellé doit être lié à son champ");
      assert.equal(form.brs, 0, "plus de <br/> en guise de mise en page");
    } finally {
      await ctx.close();
    }
  });
});

describe("#34 curseur « Tours auto »", () => {
  it("est stylé et son libellé est lié au champ", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.keyboard.press("ControlOrMeta+Shift+Enter");
      await page.locator('.bclaude__dock [aria-keyshortcuts="Meta+Shift+M"]').click();
      await page.getByRole("button", {name:"Mode et réglages"}).click();
      const modes = page.getByRole("group", {name:"Mode de session"});
      await modes.getByRole("button", {name:/^Discussion/}).click();
      await page.getByRole("slider", {name:/Prises de parole max/}).waitFor();

      const curseur = await page.evaluate(() => {
        const el = document.querySelector("#composer-max-rounds");
        if (!el) return { trouve: false };
        const s = getComputedStyle(el);
        const label = document.querySelector('label[for="composer-max-rounds"]');
        return {
          trouve: true,
          appearance: s.appearance || s.webkitAppearance,
          height: parseFloat(s.height),
          labelTexte: label?.textContent ?? "",
        };
      });

      assert.ok(curseur.trouve, "le curseur doit être présent en mode Discussion");
      assert.equal(curseur.appearance, "none", "le contrôle natif doit être restylé");
      assert.ok(curseur.height <= 8, `piste fine attendue, mesuré ${curseur.height}px`);
      assert.match(curseur.labelTexte, /Prises de parole max\s*:\s*\d+/, "le libellé lié doit porter la valeur courante");
    } finally {
      await ctx.close();
    }
  });
});
