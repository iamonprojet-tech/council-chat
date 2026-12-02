// Interface v2 (réglage `ui.v2.enabled`) contre le vrai serveur de labo :
// éteinte, rien ne change ; allumée, menu à espaces, compteur « À valider »,
// barre d'état réelle, réponses des IA en Newsreader avec leur portrait pixel,
// sombre v2, mobile 390 px sans débordement ni recouvrement.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
let suiteStart = 0;

before(async () => {
  harness = await startHarness({ v3: false, port: 8895, fixtureConnector: true });
  seed();
  suiteStart = Date.now();
}, { timeout: 120_000 });

/**
 * Le labo plafonne à 240 requêtes par minute et par session, en fenêtre fixe
 * ouverte par la première requête (au plus tôt `suiteStart`). Ce fichier
 * frôle ce plafond : le dernier test attend qu'une fenêtre neuve s'ouvre.
 */
async function freshRateWindow() {
  const wait = suiteStart + 62_000 - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

after(async () => {
  if (harness) await harness.close();
});

async function api(page, method, url, body) {
  return page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, {
      method: m,
      credentials: "same-origin",
      headers: b ? { "content-type": "application/json" } : {},
      body: b ? JSON.stringify(b) : undefined,
    });
    return r.json();
  }, [method, url, body]);
}

async function setFeature(page, key, value) {
  const r = await api(page, "POST", "/api/settings/features", { key, value });
  assert.equal(r.ok, true, JSON.stringify(r));
}

// Le réglage est global au labo : allumé une fois, les pages suivantes
// s'ouvrent directement en v2 (une seule session, 240 requêtes par minute).
let v2On = false;
async function openV2(opts = {}) {
  const opened = await harness.newPage(opts);
  if (!v2On) {
    await setFeature(opened.page, "ui.v2.enabled", true);
    await setFeature(opened.page, "day.screen.enabled", true);
    v2On = true;
    await opened.page.reload({ waitUntil: "networkidle" });
  }
  await opened.page.waitForSelector(".bclaude.bclaude--v2 .bclaude__top");
  return opened;
}

const DAY = 86_400_000;
const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

/** Discussions à des dates étalées et deux demandes en attente. */
function seed() {
  const db = new DatabaseSync(harness.dbPath);
  try {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const sinceMidnight = Date.now() - midnight.getTime();
    for (const [id, title, offset] of [
      ["v2-today", "Fournisseur de chêne", 60_000],
      ["v2-yesterday", "Relance Lefèvre", sinceMidnight + DAY / 2],
      ["v2-week", "Planning de novembre", sinceMidnight + 3 * DAY],
      ["v2-old", "Avis de l’été", sinceMidnight + 20 * DAY],
    ]) {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
        .run(id, title, "direct", at(offset), at(offset));
    }
    const msg = db.prepare(`INSERT INTO messages
      (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
    msg.run("v2-m1", "v2-today", "user", "user", "Vous", 1, 0, "Lequel des trois devis choisir pour la cuisine Garnier ?", "done", "{}", at(50_000));
    msg.run("v2-m2", "v2-today", "assistant", "gemini", "Gemini", 1, 1, "Bois Rhône Négoce : prix au milieu de la fourchette et livraison en trois semaines.", "done", "{}", at(40_000));
    msg.run("v2-m3", "v2-today", "assistant", "deepseek_api", "DeepSeek", 1, 1, "Même avis, la pose du 12 novembre reste tenable.", "done", "{}", at(30_000));
    const approval = db.prepare(`INSERT INTO approvals(id,kind,ref_id,subject,payload_json,status,created_at)
      VALUES(?,?,?,?,?,?,?)`);
    approval.run("v2-q1", "question", "v2-yesterday", "Quel ton pour la relance de M. Lefèvre ?",
      JSON.stringify({ conversation_id: "v2-yesterday", question: "Quel ton pour la relance de M. Lefèvre ?", options: [] }), "pending", at(120_000));
    approval.run("v2-a1", "deploy", "job-v2", "Publier la note de version", "{}", "pending", at(240_000));
  } finally {
    db.close();
  }
}

/** Textes du shell v2 sous le seuil AA (méthode de contraste.e2e : pixel peint, premier fond opaque). */
async function shellContrastFailures(page) {
  return page.evaluate(() => {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 1;
    const c2 = cv.getContext("2d", { willReadFrequently: true });
    const parse = (color) => {
      c2.clearRect(0, 0, 1, 1);
      c2.fillStyle = "#000000";
      c2.fillStyle = color;
      c2.fillRect(0, 0, 1, 1);
      const d = c2.getImageData(0, 0, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    };
    const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
    const mix = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
    const background = (el) => {
      let acc = null;
      for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c.a > 0) {
          acc = acc ? mix(acc, c) : c;
          if (acc.a >= 0.999) return acc;
        }
      }
      return acc ?? { r: 255, g: 255, b: 255, a: 1 };
    };
    const out = [];
    for (const el of document.querySelectorAll(".v2-side *, .v2-tbar *, .v2-sbar *, .cc-terminal--collapsed *")) {
      const text = [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent.trim()).join(" ").trim();
      const r = el.getBoundingClientRect();
      if (!text || r.width === 0 || r.height === 0 || el.classList.contains("sr-only")) continue;
      const s = getComputedStyle(el);
      if (s.visibility === "hidden" || s.opacity === "0") continue;
      const bg = background(el);
      const fg = parse(s.color);
      const [l1, l2] = [lum(fg.a < 1 ? mix(fg, bg) : fg), lum(bg)].sort((x, y) => y - x);
      const ratio = (l1 + 0.05) / (l2 + 0.05);
      if (ratio < 4.5) out.push(`« ${text.slice(0, 30)} » ${Math.round(ratio * 100) / 100}:1`);
    }
    return out;
  });
}

const toolbar = (page) => page.locator(".v2-tbar");
const space = (page, name) => page.locator(".v2-side").getByRole("button", { name, exact: true });

describe("interface v2", () => {
  it("éteinte explicitement : shell actuel, mêmes libellés, aucune classe v2", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await setFeature(page, "ui.v2.enabled", false);
      await page.reload({ waitUntil: "networkidle" });
      assert.equal(await page.locator(".bclaude--v2, .v2-sbar").count(), 0);
      await page.getByRole("button", { name: "Discussions", exact: true }).waitFor();
      await page.getByRole("button", { name: "Nouvelle conversation", exact: true }).waitFor();
      await page.locator(".bclaude__crumbs").waitFor();
      // Les IA gardent leur logo actuel, sans portrait pixel.
      await page.locator(".bclaude__conv", { hasText: "Fournisseur de chêne" }).click();
      await page.locator('.msg[data-author="gemini"] .msg__avatar svg').waitFor();
      assert.equal(await page.locator(".v2-av").count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("menu à espaces : chaque écran actuel reste accessible", async () => {
    const { ctx, page } = await openV2();
    try {
      for (const name of ["Nouvelle demande", "Rechercher", "Accueil", "Discuter", "Travaux", "Bibliothèque"]) {
        await space(page, name).waitFor();
      }
      await space(page, "Accueil").click();
      assert.equal(await toolbar(page).locator(".v2-tbar__h").textContent(), "Accueil");
      await page.getByRole("heading", { name: "Tableau de bord", level: 1 }).waitFor();
      await page.getByRole("group", { name: "Accueil" }).getByRole("button", { name: "Ma journée", exact: true }).click();
      await page.getByRole("heading", { name: "Ma journée", level: 1 }).waitFor();

      const groups = [
        ["Travaux", ["Projets", "Le bureau", "Missions", "Runs agentiques", "Ordres de travail", "Routines", "Studio"]],
        ["Bibliothèque", ["Catalogue", "Connecteurs", "Mémoire", "Atelier"]],
      ];
      for (const [label, subs] of groups) {
        const row = space(page, label);
        await row.click();
        assert.equal(await row.getAttribute("aria-expanded"), "true");
        const group = page.getByRole("group", { name: label });
        assert.deepEqual((await group.getByRole("button").allTextContents()), subs);
        assert.equal(await group.getByRole("button", { name: subs[0] }).getAttribute("aria-current"), "page");
        assert.equal(await toolbar(page).locator(".v2-tbar__sub").textContent(), subs[0]);
        // Le dernier écran du groupe : la correspondance complète est couverte
        // par lib/shell_v2.test.ts (le serveur limite les requêtes par minute).
        const last = subs[subs.length - 1];
        await group.getByRole("button", { name: last, exact: true }).click();
        assert.equal(await toolbar(page).locator(".v2-tbar__sub").textContent(), last, `${label} › ${last}`);
        assert.equal(await toolbar(page).locator(".v2-tbar__h").textContent(), label);
      }
      // Packs n'apparaît qu'avec son réglage, comme aujourd'hui.
      await setFeature(page, "packs.enabled", true);
      await page.locator(".v2-foot__gear").click();
      assert.equal(await toolbar(page).locator(".v2-tbar__h").textContent(), "Réglages");
      await space(page, "Bibliothèque").click();
      await page.getByRole("group", { name: "Bibliothèque" }).getByRole("button", { name: "Packs", exact: true }).click();
      assert.equal(await toolbar(page).locator(".v2-tbar__sub").textContent(), "Packs");
      await setFeature(page, "packs.enabled", false);

      await space(page, "Rechercher").click();
      await page.locator(".cc-palette").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".cc-palette").waitFor({ state: "hidden" });
    } finally {
      await ctx.close();
    }
  });

  it("À valider : compteur terracotta et file unique", async () => {
    const { ctx, page } = await openV2();
    try {
      const total = (await api(page, "GET", "/api/day")).to_validate.total;
      assert.ok(total >= 2, `au moins les deux demandes semées (${total})`);
      const row = page.locator(".v2-side").getByRole("button", { name: `À valider, ${total} demandes en attente`, exact: true });
      await row.waitFor();
      const count = row.locator(".v2-count");
      assert.equal(await count.textContent(), String(total));
      assert.equal(await count.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(181, 81, 47)");
      await row.click();
      assert.match(await toolbar(page).locator(".v2-tbar__sub").textContent(), new RegExp(`^${total} demandes, la plus ancienne il y a \\d+ min$`));
      await page.getByRole("heading", { name: "À valider", level: 1 }).waitFor({ state: "attached" });
      await page.locator(".v2av-row", { hasText: "Quel ton pour la relance de M. Lefèvre ?" }).waitFor();
      assert.equal(await page.locator(".myday__budget").count(), 0, "un seul bloc, sans budget");
      assert.equal(await page.getByRole("button", { name: "Propositions", exact: true }).count(), 0);
    } finally {
      await ctx.close();
    }
  });

  it("Discuter : récents groupés, Newsreader et portraits pixel, nouvelle demande au clavier", async () => {
    const { ctx, page } = await openV2();
    try {
      await space(page, "Discuter").click();
      const labels = await page.locator(".v2-side .bclaude__group-label").allTextContents();
      assert.deepEqual(labels, ["Aujourd’hui", "Hier", "Cette semaine", "Plus ancien"]);
      await page.locator(".v2-side").getByRole("button", { name: /^Archives \(\d+\)$/ }).click();
      await page.locator(".v2-side").getByRole("button", { name: /^Discussions actives \(\d+\)$/ }).click();
      await page.locator(".v2-side").getByRole("button", { name: "Fournisseur de chêne", exact: true }).click();
      await toolbar(page).locator(".v2-tbar__h", { hasText: /^Fournisseur de chêne$/ }).waitFor();
      assert.match(await toolbar(page).locator(".v2-tbar__meta").textContent(), /^\d+ jetons \(\d+\u00a0% du contexte\) · moins de 0,01\u00a0\$ estimé$/);

      const ai = page.locator('.msg[data-author="deepseek_api"]');
      await ai.waitFor();
      assert.match(await ai.locator(".msg__body").evaluate((el) => getComputedStyle(el).fontFamily), /^"?Newsreader"?/);
      assert.equal(await ai.locator(".v2-av").getAttribute("title"), "DeepSeek");
      assert.ok((await ai.locator(".v2-av svg rect").count()) > 20, "portrait dessiné");
      assert.equal(await page.locator('.msg[data-author="gemini"] .v2-av').getAttribute("title"), "Gemini");
      const loaded = await page.evaluate(() => document.fonts.ready.then(() =>
        [...document.fonts].some((f) => f.family.replace(/"/g, "") === "Newsreader" && f.status === "loaded")));
      assert.equal(loaded, true, "Newsreader servi localement");

      const before = (await api(page, "GET", "/api/conversations")).conversations.length;
      await page.keyboard.press("ControlOrMeta+Shift+Enter");
      await page.waitForFunction(async (n) => {
        const r = await fetch("/api/conversations", { credentials: "same-origin" });
        return (await r.json()).conversations.length === n + 1;
      }, before);
      await page.locator(".bclaude__dock textarea").first().fill("Bonjour");
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor({ timeout: 20_000 });
      assert.equal(await page.locator('.msg[data-author="claude"] .v2-av').last().getAttribute("title"), "Claude");
      assert.equal(await page.locator('.msg[data-author="claude"] .msg__badge').last().isVisible(), false, "badge CLI masqué");
    } finally {
      await ctx.close();
    }
  });

  it("barre d'état : état réel, IA, dépense du jour, thème, commandes", async () => {
    const { ctx, page } = await openV2();
    try {
      const bar = page.locator(".v2-sbar");
      await bar.getByText("boby est prêt", { exact: true }).waitFor();
      assert.match(await bar.textContent(), /IA/);
      assert.match(await bar.textContent(), /Aujourd’hui \d+,\d\d \$ sur \d+,\d\d \$/);

      await bar.getByRole("button", { name: "Commandes (⌘K)" }).click();
      await page.locator(".cc-palette").waitFor();
      await page.keyboard.press("Escape");

      const bg = () => page.locator(".bclaude").evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(await bg(), "rgb(250, 248, 244)");
      await bar.getByRole("button", { name: "Passer en thème sombre" }).click();
      await page.waitForSelector(".bclaude--v2.dark");
      assert.equal(await bg(), "rgb(25, 23, 20)");
      const v = (name) => page.locator(".bclaude").evaluate((el, n) => getComputedStyle(el).getPropertyValue(n).trim(), name);
      assert.equal((await v("--primary")).toUpperCase(), "#E3825A");
      assert.equal((await v("--side")).toUpperCase(), "#1E1C19");
      await bar.getByRole("button", { name: "Passer en thème clair" }).click();

      const halt = await api(page, "POST", "/api/autonomy/halt", { halt: true });
      assert.equal(halt.halted, true, JSON.stringify(halt));
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".v2-sbar").getByText("Autonomie à l’arrêt", { exact: true }).waitFor();
      // Levée depuis la barre d'outils : la barre d'état suit sans attendre le polling.
      await page.getByRole("button", { name: "Autonomie suspendue — lever l'arrêt d'urgence" }).click();
      await page.getByRole("button", { name: "Lever l'arrêt", exact: true }).click();
      await page.locator(".v2-sbar").getByText("boby est prêt", { exact: true }).waitFor({ timeout: 5_000 });
      assert.equal((await api(page, "GET", "/api/autonomy/status")).halted, false);
    } finally {
      await ctx.close();
    }
  });

  it("relue au retour sur l'onglet ; serveur muet, la barre garde ses dernières valeurs", async () => {
    const { ctx, page } = await openV2();
    try {
      await page.locator(".v2-sbar").getByText(/Aujourd’hui/).waitFor();
      const polled = new Set();
      await page.route(/\/api\/(day|autonomy\/status|health)$/, (route) => {
        polled.add(new URL(route.request().url()).pathname);
        return route.abort();
      });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      for (let i = 0; i < 50 && polled.size < 3; i += 1) await page.waitForTimeout(100);
      assert.deepEqual([...polled].sort(), ["/api/autonomy/status", "/api/day", "/api/health"]);
      await space(page, "Travaux").click();
      await page.waitForTimeout(300);
      await page.locator(".v2-sbar").getByText(/Aujourd’hui/).waitFor();
      await page.locator(".v2-sbar").getByText("boby est prêt", { exact: true }).waitFor();
      await page.locator(".v2-side .v2-count").waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("bureau 1440 px : composer, terminal, alertes et barre PWA au-dessus de la barre d'état", async () => {
    const { ctx, page } = await openV2();
    try {
      await space(page, "Discuter").click();
      await page.locator(".bclaude__dock").waitFor();
      await page.evaluate(() => {
        const bar = document.createElement("div");
        bar.className = "pwa-bar";
        bar.textContent = "Nouvelle version disponible";
        document.body.appendChild(bar);
      });
      const r = await page.evaluate(() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        return { dock: box(".bclaude__dock"), term: box(".cc-terminal"), sbar: box(".v2-sbar"), pwa: box(".pwa-bar"),
          alerts: box(".alerts"), h: innerHeight };
      });
      assert.ok(Math.abs(r.sbar.bottom - r.h) <= 1, "barre d'état en bas de la fenêtre");
      assert.ok(r.term.bottom <= r.sbar.top + 1, "terminal posé sur la barre d'état");
      assert.ok(r.dock.bottom <= r.term.top + 1, "composer au-dessus du terminal");
      assert.ok(r.pwa.bottom <= r.term.top, "barre PWA au-dessus");
      assert.ok(r.alerts.bottom <= r.term.top, "alertes au-dessus");

      // Une alerte récente se lit sur le bouton Réglages du pied.
      await page.keyboard.press("ControlOrMeta+f");
      await page.locator(".v2-foot__gear .bclaude__nav-badge", { hasText: "1" }).waitFor();
      assert.equal(await page.locator(".v2-foot__gear").getAttribute("aria-label"), "Réglages, 1 alerte");
      await page.keyboard.press("ControlOrMeta+f");

      // Panneau système : colonne à droite, le terminal s'arrête à son bord.
      await page.getByRole("button", { name: "Afficher le panneau système" }).click();
      await page.waitForSelector(".bclaude--v2.bclaude--sys .bclaude__sys");
      const sys = await page.evaluate(() => [document.querySelector(".bclaude__sys").getBoundingClientRect().left, document.querySelector(".cc-terminal").getBoundingClientRect().right]);
      assert.ok(Math.abs(sys[0] - sys[1]) <= 1, `terminal ${sys[1]} / panneau ${sys[0]}`);
      await page.getByRole("button", { name: "Masquer le panneau système" }).first().click();

      // Accessibilité du shell : un seul <h1> par écran, contraste AA en clair
      // et en sombre, focus clavier visible de 2 px.
      for (const theme of ["clair", "sombre"]) {
        for (const name of ["Accueil", "Discuter", "À valider"]) {
          await page.locator(".v2-side").getByRole("button", { name: new RegExp(`^${name}`) }).click();
          await page.waitForTimeout(500);
          assert.equal(await page.locator("h1").count(), 1, `${name} (${theme}) : un seul <h1>`);
          const echecs = await shellContrastFailures(page);
          assert.deepEqual(echecs, [], `${name} (${theme}) : contraste AA`);
        }
        if (theme === "clair") await page.locator(".v2-sbar").getByRole("button", { name: "Passer en thème sombre" }).click();
      }
      await page.locator(".v2-side").getByRole("button", { name: "Rechercher" }).focus();
      await page.keyboard.press("Tab");
      const ring = await page.evaluate(() => {
        const s = getComputedStyle(document.activeElement);
        return [document.activeElement.textContent, s.outlineStyle, s.outlineWidth];
      });
      assert.deepEqual(ring.slice(1), ["solid", "2px"], `focus visible sur ${ring[0]}`);
      await page.locator(".v2-sbar").getByRole("button", { name: "Passer en thème clair" }).click();
    } finally {
      await ctx.close();
    }
  });

  it("mobile 390 px : tiroir (défilable sur écran court), barre d'état réduite, cibles de 44 px, aucun débordement", async () => {
    // L'accueil, écran d'arrivée en v2, lit ses sources à chaque ouverture :
    // les deux derniers tests partent dans une fenêtre neuve.
    await freshRateWindow();
    const { ctx, page } = await openV2({ width: 390, height: 844 });
    try {
      const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      const side = () => page.locator(".v2-side").evaluate((el) => el.getBoundingClientRect().right);
      assert.ok((await side()) <= 1, "tiroir fermé au repos");
      for (const [nav, sub] of [["Accueil", null], ["Discuter", null], ["À valider", "Demandes"]]) {
        await page.getByRole("button", { name: "Ouvrir le menu" }).click();
        await page.locator(".v2-side").getByRole("button", { name: new RegExp(`^${nav}`) }).click();
        await page.waitForTimeout(300);
        assert.ok((await side()) <= 1, `tiroir refermé après ${nav}`);
        assert.ok((await overflow()) <= 1, `débordement horizontal sur ${nav}`);
        if (sub) assert.equal(await page.locator(".v2-tbar__h").textContent(), nav);
      }
      await page.getByRole("button", { name: "Ouvrir le menu" }).click();
      await page.waitForTimeout(300);
      const small = await page.evaluate(() => [...document.querySelectorAll(".v2-side button, .bclaude--v2 .bclaude__top button")]
        .filter((el) => el.offsetParent !== null)
        .map((el) => [el.textContent.trim() || el.getAttribute("aria-label"), el.getBoundingClientRect().height])
        .filter(([, h]) => h < 44));
      assert.deepEqual(small, [], "cibles tactiles de 44 px");
      await page.locator(".bclaude__side-backdrop").click({ position: { x: 370, y: 400 } });

      assert.equal(await page.locator(".v2-sbar button:visible").count(), 0, "barre d'état sans bouton");
      await page.locator(".v2-tbar").getByRole("button", { name: "Passer en thème sombre" }).click();
      await page.waitForSelector(".bclaude--v2.dark");
      await page.getByRole("button", { name: "Ouvrir le menu" }).click();
      await page.locator(".v2-side").getByRole("button", { name: "Discuter" }).click();
      await page.waitForTimeout(300);
      const r = await page.evaluate(() => {
        const box = (sel) => document.querySelector(sel).getBoundingClientRect();
        return { dock: box(".bclaude__dock"), term: box(".cc-terminal"), sbar: box(".v2-sbar"), h: innerHeight };
      });
      assert.ok(Math.abs(r.sbar.bottom - r.h) <= 1, "barre d'état en bas");
      assert.ok(r.term.bottom <= r.sbar.top + 1 && r.dock.bottom <= r.term.top + 1, "rien n'est recouvert");
      assert.ok((await overflow()) <= 1, "pas de débordement en sombre");

      // Écran court, Travaux déplié : le tiroir défile, Réglages reste atteignable.
      await page.setViewportSize({ width: 390, height: 568 });
      const menu = page.getByRole("button", { name: "Ouvrir le menu" });
      await menu.click();
      await page.locator(".v2-side").getByRole("button", { name: "Travaux" }).click();
      await page.waitForTimeout(300);
      await menu.click();
      await page.waitForTimeout(300);
      const s = await page.locator(".v2-side").evaluate((el) => ({ sh: el.scrollHeight, ch: el.clientHeight }));
      assert.ok(s.sh > s.ch, `le tiroir dépasse l'écran (${s.sh} > ${s.ch})`);
      await page.locator(".v2-foot__gear").click({ timeout: 5_000 });
      await page.waitForFunction(() => document.querySelector(".v2-tbar__h")?.textContent === "Réglages");
    } finally {
      await ctx.close();
    }
  });

  it("projet courant au pied ; réglage éteint depuis Réglages, retour à l'interface actuelle sans écran vide", async () => {
    await freshRateWindow();
    const { ctx, page } = await openV2();
    try {
      const project = await api(page, "POST", "/api/projects", { name: "Chantier Garnier", rootPath: null });
      assert.ok(project.id, JSON.stringify(project));
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".bclaude--v2");
      await page.getByRole("button", { name: "Changer de projet (actuel : Sans projet)" }).click();
      await page.getByRole("menuitem", { name: "Chantier Garnier" }).click();
      await page.getByRole("button", { name: "Changer de projet (actuel : Chantier Garnier)" }).waitFor();
      assert.equal(await page.locator(".v2-me__txt span").textContent(), "Chantier Garnier");

      await page.locator(".v2-foot__gear").click();
      await page.getByRole("heading", { name: "Réglages" }).first().waitFor();
      // Lectures des réglages (GET) : la première (en quittant Réglages, encore
      // allumé) est retenue 8 s, donc périmée à son arrivée ; la première après
      // l'extinction est refusée (plafond de requêtes), la suivante passe.
      // L'écran doit suivre le réglage malgré le refus, et ignorer la réponse périmée.
      let delayed = false;
      let turnedOff = false;
      let rejected = false;
      let staleDelivered = false;
      await page.route("**/api/settings/features", async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        if (!delayed) {
          delayed = true;
          const response = await route.fetch();
          await new Promise((resolve) => setTimeout(resolve, 8_000));
          await route.fulfill({ response }).catch(() => undefined);
          staleDelivered = true;
          return undefined;
        }
        if (turnedOff && !rejected) {
          rejected = true;
          return route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ ok: false, error: "trop de requêtes" }) });
        }
        return route.continue();
      });
      await space(page, "Accueil").click();
      await page.waitForTimeout(200);
      await page.locator(".v2-foot__gear").click();
      await setFeature(page, "ui.v2.enabled", false);
      turnedOff = true;
      v2On = false;
      await page.locator(".v2-side").getByRole("button", { name: /^À valider/ }).click();
      await page.waitForSelector(".bclaude--v2", { state: "detached", timeout: 15_000 });
      for (let i = 0; i < 100 && !staleDelivered; i += 1) await page.waitForTimeout(100);
      assert.ok(staleDelivered, "la réponse périmée a bien été livrée");
      await page.waitForTimeout(500);
      assert.equal(await page.locator(".bclaude--v2").count(), 0, "réponse périmée ignorée");
      assert.ok(rejected, "lecture refusée puis réessayée");
      await page.locator(".bclaude__dock textarea").first().waitFor();
      await page.getByRole("button", { name: "Discussions", exact: true }).waitFor();
    } finally {
      await ctx.close();
    }
  });
});
