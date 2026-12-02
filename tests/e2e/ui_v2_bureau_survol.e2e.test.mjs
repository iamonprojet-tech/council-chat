// Interface v2, « Le bureau » : survol, focus, sélection, plaques (Bureau v3, PR 3). Une info-bulle par
// personnage, au survol de la toile comme au focus clavier (`aria-describedby`), fermée par Échap ;
// anneau de sélection figé en mouvement réduit ; textes de la scène en police d'interface, 11 px au moins ;
// « Sans IA identifiée » lisible (aucun mot seul sur sa ligne), jamais caché sous la note en vue liste.
// Labo : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { seatedPoint, setupLab, openBureau, startDebate, tag } from "./ui_v2_bureau_lab.mjs";

setupLab(8887);

const shownTips = (page) => page.locator("[role='tooltip']:visible");
/** Mots par ligne de chaque texte de « Qui fait quoi » (boîtes qui se recouvrent = même ligne). */
const wordsPerLine = (page, sel) => page.locator(sel).evaluateAll((els) => els.map((el) => {
  const boxes = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    for (const m of n.data.matchAll(/\S+/g)) { const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length); boxes.push(r.getBoundingClientRect()); }
  }
  const lines = [];
  for (const b of boxes.sort((x, y) => x.top - y.top)) { const last = lines.at(-1); if (last && b.top < last.bottom - 2) last.n++; else lines.push({ bottom: b.bottom, n: 1 }); }
  return lines.map((l) => l.n);
}));
/** Paires bulle visible / plaque de nom qui se recouvrent. */
const platesHidden = (page) => page.evaluate(() => {
  const box = (el) => el.getBoundingClientRect();
  const bubs = [...document.querySelectorAll(".v2-obub")].filter((el) => !el.hidden && el.style.opacity !== "0" && getComputedStyle(el).visibility !== "hidden").map(box);
  const plates = [...document.querySelectorAll(".v2-otag")].map(box);
  return bubs.flatMap((a) => plates.filter((b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top)).length;
});
/** Chaque plaque au focus : son info-bulle, seule visible, tient dans la scène et dans la fenêtre. */
async function tipsInside(page) {
  for (const key of await page.locator(".v2-otag[data-agent]").evaluateAll((els) => els.map((el) => el.dataset.agent))) {
    await tag(page, key).focus();
    await page.waitForTimeout(120);
    const office = await page.locator(".v2-office").boundingBox();
    const r = await page.locator(`#v2-otip-${key}`).boundingBox();
    // Partie visible de la scène : la toile, coupée par la zone qui défile.
    const view = await page.locator(".v2-bureau__scene").boundingBox();
    const left = Math.max(view.x, office.x), right = Math.min(view.x + view.width, office.x + office.width);
    assert.ok(r && r.x >= left - 1 && r.x + r.width <= right + 1, `${key} : ${JSON.stringify(r)} hors de [${left}, ${right}]`);
  }
}
/** Bulles posées sur le personnage d'une autre IA (silhouette de 16 × 24 px de scène au-dessus de sa plaque). */
const bubblesOnOthers = (page) => page.evaluate(() => {
  const k = document.querySelector(".v2-office").getBoundingClientRect().width * devicePixelRatio / document.querySelector(".v2-office canvas").width;
  const at = [...document.querySelectorAll(".v2-otag-at")];
  const bodies = at.map((el) => { const p = el.firstElementChild.getBoundingClientRect(); const cx = p.left + p.width / 2; return { el, r: { left: cx - 8 * k, right: cx + 8 * k, top: p.top - 25 * k, bottom: p.top - k } }; });
  return at.flatMap((own) => {
    const bub = own.previousElementSibling;
    if (!bub || bub.hidden || bub.style.opacity === "0" || getComputedStyle(bub).visibility === "hidden") return [];
    const a = bub.getBoundingClientRect();
    return bodies.filter(({ el, r }) => el !== own && a.left < r.right && a.right > r.left && a.top < r.bottom && a.bottom > r.top).map(({ el }) => el.textContent);
  });
});
const ROWS = ".v2-rrow b, .v2-rrow__line, .v2-rrow__now, .v2-roster__note";
const isolated = (counts) => counts.filter((c) => c.length > 1 && c.includes(1));

describe("interface v2 — Le bureau, survol et focus", () => {
  it("1440 : une info-bulle par personnage, au survol et au focus ; Échap ; plaques ; anneau", async () => {
    const { ctx, page, errors, box } = await openBureau();
    try {
      await tag(page, "kimi").and(page.locator("[data-status='working']")).waitFor();
      assert.equal(await page.locator(".v2-office [role='tooltip']").count(), await page.locator(".v2-otag[data-agent]").count());
      assert.equal(await shownTips(page).count(), 0, "aucune info-bulle au repos");
      // Focus clavier : la plaque est décrite par son info-bulle, seule visible.
      await tag(page, "gemini").focus();
      const id = await tag(page, "gemini").getAttribute("aria-describedby");
      const tip = page.locator(`#${id}`);
      assert.equal(await tip.getAttribute("role"), "tooltip");
      assert.equal(await shownTips(page).count(), 1);
      assert.match(await tip.innerText(), /Gemini[\s\S]*Lieu[\s\S]*à votre porte[\s\S]*Action[\s\S]*Depuis[\s\S]*Coût du jour[\s\S]*Source/);
      // Une valeur non établie s'affiche « inconnu », jamais vide.
      assert.match(await tip.innerText(), /Depuis\s*inconnu/);
      await page.keyboard.press("Escape");
      assert.equal(await shownTips(page).count(), 0, "Échap ferme l'info-bulle");
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-agent")), "gemini", "le focus reste sur la plaque");
      await page.keyboard.press("Tab");
      assert.equal(await shownTips(page).count(), 1, "plaque suivante, son info-bulle");
      // Survol du personnage de Claude sur la toile : il l'emporte sur la plaque qui garde le focus.
      const b = await page.locator(".v2-office canvas").boundingBox();
      const claude = await seatedPoint(page, "claude");
      await page.mouse.move(claude.x, claude.y);
      await page.locator("#v2-otip-claude").waitFor();
      assert.equal(await shownTips(page).count(), 1);
      assert.match(await page.locator("#v2-otip-claude").innerText(), /Claude[\s\S]*à son poste/);
      // Échap la ferme aussi au survol, le focus étant ailleurs.
      await page.keyboard.press("Escape");
      await page.locator("#v2-otip-claude").waitFor({ state: "hidden" });
      await page.mouse.move(b.x + 2, b.y + 2);
      await page.waitForTimeout(200);
      assert.equal(await shownTips(page).count(), 0, "Échap vaut aussi pour la plaque qui garde le focus");
      await page.mouse.move(claude.x, claude.y);
      await page.locator("#v2-otip-claude").waitFor();
      await page.mouse.move(b.x + 2, b.y + 2);
      await page.locator("#v2-otip-claude").waitFor({ state: "hidden" });
      // Pointeur immobile sur Codex, qui part en réunion : l'info-bulle s'en va avec lui.
      const p = await tag(page, "codex").boundingBox();
      await page.mouse.move(p.x + p.width / 2, p.y - 8);
      await page.locator("#v2-otip-codex").waitFor();
      startDebate(box);
      await page.locator("#v2-otip-codex").waitFor({ state: "hidden" });
      await page.mouse.move(b.x + 2, b.y + 2);
      assert.equal(await platesHidden(page), 0, "aucune plaque sous une bulle");
      assert.deepEqual(await bubblesOnOthers(page), [], "aucune bulle sur le personnage d'une autre IA");
      // Plaques et bulles : police d'interface, 11 px au moins ; plaque au-dessus des personnages, sous les bulles.
      for (const sel of [".v2-otag", ".v2-obub"]) {
        const f = await page.locator(sel).first().evaluate((el) => [parseFloat(getComputedStyle(el).fontSize), getComputedStyle(el).fontFamily]);
        assert.ok(f[0] >= 11, `${sel} : ${f[0]} px`);
        assert.doesNotMatch(f[1], /mono/i);
      }
      const z = (sel) => page.locator(sel).first().evaluate((el) => Number(getComputedStyle(el).zIndex));
      assert.ok(await z(".v2-obub") > await z(".v2-otag-at"));
      // Anneau de sélection sur l'IA au travail (Claude), qui respire ; figé en mouvement réduit.
      const ring = page.locator(".v2-oring");
      assert.equal(await ring.isVisible(), true);
      assert.equal(await ring.evaluate((el) => getComputedStyle(el).animationName), "v2-oring");
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(await ring.evaluate((el) => getComputedStyle(el).animationName), "none");
      await tipsInside(page);
      // « Sans IA identifiée » : le titre tient sur une ligne ; aucun `title` natif dans l'écran.
      assert.deepEqual((await wordsPerLine(page, ".v2-rrow--task b"))[0], [7], "titre et état sur une ligne");
      assert.deepEqual(isolated(await wordsPerLine(page, ROWS)), [], "aucun mot seul sur sa ligne");
      assert.equal(await page.locator(".v2-bureau [title], .v2-tbar__slot [title]").count(), 0);
      // Portable (scène de 656 px) : une bulle qui ne tient pas près de son IA s'efface plutôt que de couvrir une autre IA.
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.waitForTimeout(600);
      assert.equal(await platesHidden(page), 0, "1280 : aucune plaque sous une bulle");
      assert.deepEqual(await bubblesOnOthers(page), [], "1280 : aucune bulle sur une autre IA");
      // Fenêtre réduite, boucle de dessin arrêtée (mouvement réduit) : les info-bulles restent dans la scène.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.setViewportSize({ width: 960, height: 900 });
      await tipsInside(page);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("390, vue liste : « Sans IA identifiée » visible, sous aucune barre", async () => {
    const { ctx, page, errors } = await openBureau({ width: 390, height: 844 });
    try {
      const h = page.locator(".v2-roster__group h3", { hasText: "Sans IA identifiée" });
      await h.scrollIntoViewIfNeeded();
      const covered = await h.evaluate((el) => { const r = el.getBoundingClientRect(); return !el.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2)); });
      assert.equal(covered, false);
      // La note du chef suit la liste, sans la recouvrir.
      const [roster, note] = await Promise.all([page.locator(".v2-roster").boundingBox(), page.locator(".v2-office-note--list").boundingBox()]);
      assert.ok(note.y >= roster.y + roster.height, `note à ${note.y}, liste jusqu'à ${roster.y + roster.height}`);
      assert.deepEqual(isolated(await wordsPerLine(page, ROWS)), [], "aucun mot seul sur sa ligne");
      // Scène à 390, à l'échelle : les bulles laissent la place aux plaques et aux personnages (texte dans la liste).
      await page.getByRole("button", { name: "Scène" }).click();
      await tag(page, "kimi").waitFor();
      await page.waitForTimeout(800);
      assert.equal(await page.locator(".v2-obub:visible").count(), 0);
      assert.equal(await platesHidden(page), 0, "aucune plaque sous une bulle");
      assert.deepEqual(await bubblesOnOthers(page), [], "aucune bulle sur le personnage d'une autre IA");
      await tipsInside(page);
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
