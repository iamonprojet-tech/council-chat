// Interface v2, arrêter une réponse dans Discuter, contre le vrai serveur de labo
// (fournisseur simulé, aucune clé) : Arrêter prend la place d'Envoyer et rien ne
// le recouvre (le toast d'avancement le masquait, clic intercepté) ; l'avancement
// est une ligne du fil ; la barre d'état ne dit pas « prêt » pendant la réponse ;
// Échap ferme d'abord une surcouche et n'arrête que si rien n'est ouvert ;
// « Aller en bas » n'apparaît que si la fin du fil est hors de vue.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ v3: false, port: 8961, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    const at = (ms) => new Date(Date.now() - ms).toISOString();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
      .run("a-long", "Longue discussion", "direct", at(9_000_000), at(9_000_000));
    const msg = db.prepare(`INSERT INTO messages
      (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (let i = 0; i < 12; i += 1) {
      msg.run(`u${i}`, "a-long", "user", "user", "Vous", 1, 0, `Question ${i}`, "done", "{}", at(8_000_000 - i * 2_000), null);
      msg.run(`r${i}`, "a-long", "assistant", "claude", "Claude", 1, 1, `Réponse ${i}\n\n${"Un paragraphe de réponse. ".repeat(30)}`, "done", "{}", at(7_999_000 - i * 2_000), null);
    }
  } finally {
    db.close();
  }
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

let v2On = false;
/** Discuter v2 ; `commands` reçoit chaque commande envoyée sur la WebSocket. */
async function openChat(commands, opts = {}, fresh = true) {
  const opened = await harness.newPage({
    ...opts,
    beforeGoto: (p) => p.on("websocket", (socket) => socket.on("framesent", (frame) => commands.push(JSON.parse(String(frame.payload))))),
  });
  const { page } = opened;
  if (!v2On) {
    const r = await page.evaluate(async () => (await fetch("/api/settings/features", {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
    })).json());
    assert.equal(r.ok, true, JSON.stringify(r));
    v2On = true;
    await page.reload({ waitUntil: "networkidle" });
  }
  await page.waitForSelector(".bclaude.bclaude--v2 .bclaude__top");
  const menu = page.getByRole("button", { name: "Ouvrir le menu" });
  if (await menu.isVisible()) await menu.click();
  if (!fresh) {
    // La discussion la plus récente reste ouverte dans Discuter.
    await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
    return opened;
  }
  await page.locator(".v2-side").getByRole("button", { name: "Nouvelle demande" }).click();
  await page.getByRole("heading", { name: "Que voulez-vous faire ?", level: 1 }).waitFor();
  return opened;
}

const stops = (commands) => commands.filter((c) => c.type === "stop");

/** Lance un tour long (le fournisseur simulé attend dix secondes ou l'arrêt). */
async function startProbe(page, label) {
  const box = page.getByRole("textbox", { name: "Message au conseil" });
  await box.fill(`E2E_STOP_PROBE ${label}`);
  await box.press("Enter");
  await page.getByText("Génération simulée en cours.", { exact: true }).last().waitFor();
}

/** L'élément au centre du bouton est le bouton (ou son icône) : rien ne le recouvre. */
const hitIsSelf = (loc) => loc.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
});

describe("interface v2 : arrêter une réponse", () => {
  for (const [name, size] of [["ordinateur", { width: 1440, height: 900 }], ["téléphone", { width: 390, height: 844 }]]) {
    it(`${name} : Arrêter à la place d'Envoyer, rien dessus, un clic arrête ; avancement dans le fil`, async () => {
      const commands = [];
      const { ctx, page } = await openChat(commands, size);
      try {
        const send = page.getByRole("button", { name: "Envoyer", exact: true });
        const sendBox = await send.boundingBox();
        await startProbe(page, name);
        const stop = page.getByRole("button", { name: "Arrêter", exact: true });
        await stop.waitFor();
        assert.equal(await send.count(), 0, "Envoyer cède sa place");
        assert.equal(await hitIsSelf(stop), true, "elementFromPoint au centre d'Arrêter = Arrêter");
        const stopBox = await stop.boundingBox();
        // La zone passe de « start » à « reply » au premier envoi : même rangée, même bord droit.
        assert.ok(Math.abs(stopBox.x + stopBox.width - (sendBox.x + sendBox.width)) < 80, "à droite de la zone, comme Envoyer");

        await page.locator(".v2-progress").getByText("Claude répond").waitFor();
        // Le pied de la réponse est réservé pendant l'écriture : le fil ne sautera pas.
        // Au téléphone, la barre aura des cibles de 44 px : c'est cette hauteur qui est réservée.
        assert.ok((await page.locator(".v2-actions").last().boundingBox()).height >= (name === "téléphone" ? 44 : 28));
        assert.equal(await page.locator(".v2-actions[role=group]").count(), 0, "aucune action sur une réponse en cours");
        assert.match(await page.locator(".v2-progress .v2-elapsed").textContent(), /\d+ s/);
        assert.equal(await page.locator(".alert--progress").count(), 0, "plus de toast d'avancement");
        // Un toast, posé comme ceux de l'application : hors de la zone de saisie, et pas écrasé au téléphone.
        const toast = await page.evaluate(() => {
          const t = document.createElement("div");
          t.className = "alert";
          t.textContent = "Codex est en pause après 3 échecs consécutifs : nouvel essai possible dans 30 s.";
          document.querySelector(".alerts").append(t);
          const a = t.getBoundingClientRect();
          const c = document.querySelector(".v2-composer").getBoundingClientRect();
          t.remove();
          return { width: a.width, overlap: !(a.bottom <= c.top || a.top >= c.bottom || a.right <= c.left || a.left >= c.right) };
        });
        assert.equal(toast.overlap, false);
        assert.ok(toast.width >= 300, `largeur du toast : ${toast.width}`);
        if (name === "ordinateur") {
          await page.locator(".v2-sbar").getByText("boby répond…").waitFor();
          assert.equal(await page.locator(".v2-sbar").getByText("boby est prêt").count(), 0);
        }

        await stop.click();
        await page.getByRole("button", { name: /^(Arrêter|Arrêt en cours…)$/ }).waitFor({ state: "hidden" });
        await send.waitFor();
        assert.equal(stops(commands).length, 1, "un clic, un arrêt");
        // Arrêter disparu, le focus n'est pas perdu : il revient à la zone de saisie.
        await page.waitForFunction(() => document.activeElement?.matches("textarea.composer__input"));
        assert.equal(await page.locator(".v2-progress").count(), 0);
        // Réponse arrêtée : ses actions restent (copier le début, repartir d'ici).
        const bar = page.locator(".v2-actions[role=group]").last();
        await bar.getByRole("button", { name: "Copier" }).waitFor();
        await bar.getByRole("button", { name: "Repartir d’ici" }).waitFor();
      } finally {
        await ctx.close();
      }
    });
  }

  it("Échap ferme d'abord la surcouche (réglages, menu), puis arrête", async () => {
    const commands = [];
    const { ctx, page } = await openChat(commands);
    try {
      await startProbe(page, "clavier");
      const box = page.getByRole("textbox", { name: "Message au conseil" });
      // On écrit son brouillon pendant que l'IA répond.
      await box.fill("brouillon pendant la réponse");
      await page.getByRole("button", { name: /^Réglages avancés/ }).click();
      const panel = page.getByRole("region", { name: "Réglages avancés" });
      await panel.waitFor();
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await page.waitForTimeout(300);
      assert.equal(stops(commands).length, 0, "Échap a fermé les réglages, rien d'autre");
      await page.getByRole("button", { name: "Arrêter", exact: true }).waitFor();
      // Un menu ouvert (projet) : Échap le ferme, rend le focus à son bouton, n'arrête rien.
      const proj = page.locator(".bclaude__proj");
      await proj.click();
      await page.getByRole("menu").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      assert.equal(await proj.evaluate((el) => el === document.activeElement), true);
      await page.waitForTimeout(300);
      assert.equal(stops(commands).length, 0, "Échap a fermé le menu, rien d'autre");

      await box.focus();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
      assert.equal(stops(commands).length, 1, "Échap sans surcouche arrête");
      assert.equal(await box.inputValue(), "brouillon pendant la réponse", "le brouillon reste");
    } finally {
      await ctx.close();
    }
  });

  it("« Aller en bas » n'apparaît que si la fin du fil est hors de vue", async () => {
    const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
    try {
      db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(new Date().toISOString(), "a-long");
    } finally {
      db.close();
    }
    const { ctx, page } = await openChat([], {}, false);
    try {
      await page.getByText("Question 11", { exact: true }).waitFor();
      // Un chargement lent n'est pas une réponse : ni avancement ni « boby répond… ».
      let loading;
      const loaded = new Promise((resolve) => { loading = resolve; });
      await page.route("**/api/conversations/a-long", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await route.fallback();
        loading();
      });
      await page.locator(".bclaude__conv", { hasText: "Longue discussion" }).first().click();
      await page.waitForTimeout(700);
      assert.equal(await page.locator(".v2-progress").count(), 0);
      assert.equal(await page.locator(".v2-sbar").getByText("boby répond…").count(), 0);
      await loaded;
      await page.unroute("**/api/conversations/a-long");
      const toEnd = page.getByRole("button", { name: "Aller en bas" });
      const scroller = page.locator(".bclaude__scroll");
      // Ouverte au début du dernier tour, dont la fin dépasse : on descend d'abord.
      await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await toEnd.waitFor({ state: "hidden" });
      await scroller.evaluate((el) => { el.scrollTop = 0; });
      await toEnd.waitFor();
      assert.equal(await hitIsSelf(toEnd), true);
      await toEnd.click();
      await toEnd.waitFor({ state: "hidden" });
      assert.ok(await scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 4), "au fond");
    } finally {
      await ctx.close();
    }
  });
});
