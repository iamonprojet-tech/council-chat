// Interface v2, « Nouvelle demande » depuis l'Accueil, contre le vrai serveur de labo
// (fournisseur simulé, aucune clé) : coût estimé visible avant l'envoi, envoi direct
// dans une nouvelle conversation, confirmation au-delà du seuil ou coût non mesuré,
// annulation avant le départ, arrêt du tour dans Discuter par Arrêter.
//
// Garantie « l'envoi n'autorise rien à lui seul » : la commande WebSocket partie de
// l'Accueil est comparée à celle du composer dans la même conversation ; elles ne
// diffèrent que par le texte et le reçu propre à chaque envoi, et ne portent que les champs que le serveur lit
// (parseSendCommand, app.ts), dont aucun n'est une autorisation.

import { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ v3: false, port: 8943, fixtureConnector: true });
  // Le serveur réutilise un brouillon vide. Un historique non vide rend la création suivante observable.
  const db = new DatabaseSync(harness.dbPath);
  try {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO conversations (id,title,mode,created_at,updated_at) VALUES (?,?,?,?,?)")
      .run("demande-existante", "Historique de la fixture", "direct", now, now);
    db.prepare("INSERT INTO messages (id,conversation_id,role,author_id,author_name,content,status,created_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("historique-demande", "demande-existante", "user", "user", "Vous", "Demande précédente de la fixture", "done", now);
  } finally { db.close(); }
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

let v2On = false;
/** Ouvre l'Accueil v2 ; `commands` reçoit chaque commande envoyée sur la WebSocket. */
async function openHome(commands, beforeGoto) {
  const opened = await harness.newPage({
    beforeGoto: async (p) => {
      await p.addInitScript(() => localStorage.setItem("boby.currentConversationId", "demande-existante"));
      p.on("websocket", (socket) => socket.on("framesent", (frame) => commands.push(JSON.parse(String(frame.payload)))));
      if (beforeGoto) await beforeGoto(p);
    },
  });
  if (!v2On) {
    const r = await opened.page.evaluate(async () => (await fetch("/api/settings/features", {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
    })).json());
    assert.equal(r.ok, true, JSON.stringify(r));
    v2On = true;
    await opened.page.reload({ waitUntil: "networkidle" });
  }
  await opened.page.locator(".v2h").waitFor();
  return opened;
}

const sends = (commands) => commands.filter((c) => c.type === "send");
/** Texte lu à l'écran, espaces insécables ramenées à l'espace simple. */
const text = async (loc) => (await loc.textContent()).replace(/[\u00a0\u202f]/g, " ");
const toHome = (page) => page.locator(".v2-side").getByRole("button", { name: /^Accueil/ }).click();
const reply = (page) => page.getByText("Réponse locale du fournisseur simulé.", { exact: true });

describe("interface v2 : nouvelle demande depuis l'Accueil", () => {
  it("envoi direct : coût visible, une conversation, réponse dans Discuter, même commande que le composer ; arrêt par Arrêter", async () => {
    const commands = [];
    const { ctx, page } = await openHome(commands);
    try {
      await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
      await page.getByText("Demande précédente de la fixture", { exact: true }).waitFor();
      await page.getByRole("button", { name: /^Réglages avancés, / }).click();
      await page.getByRole("group", { name: "Mode de session" }).getByRole("button", { name: /^Chacun répond/ }).click();
      await page.keyboard.press("Escape");
      await toHome(page);
      let posts = 0;
      page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === "/api/conversations") posts += 1; });
      const ask = page.getByRole("textbox", { name: "Nouvelle demande" });
      assert.equal(await page.locator(".v2h-ask__cost").count(), 0, "rien à estimer sans texte");
      await ask.fill("Comparer trois devis de carrelage");
      assert.equal(await text(page.locator(".v2h-ask__cost")), "coût estimé : abonnement · coût non mesuré");
      await ask.press("Enter");
      await reply(page).waitFor();
      assert.equal(posts, 1, "une seule conversation créée");
      assert.equal(sends(commands).length, 1);
      const home = sends(commands)[0];
      assert.deepEqual(Object.keys(home).sort(), ["clientRequestId", "conversationId", "judgeId", "mode", "participantIds", "text", "type"]);
      assert.equal(home.text, "Comparer trois devis de carrelage");
      assert.equal(home.mode, "direct");
      assert.deepEqual(home.participantIds, ["claude"]);

      // Même conversation, envoi manuel : seule la demande change.
      const composer = page.locator(".bclaude__dock textarea").first();
      assert.equal(await composer.inputValue(), "", "aucun brouillon à renvoyer");
      await composer.fill("Et le moins cher ?");
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await reply(page).nth(1).waitFor();
      const manual = sends(commands)[1];
      for (const command of [home, manual]) assert.match(command.clientRequestId, /^[A-Za-z0-9._-]{1,64}$/);
      assert.notEqual(home.clientRequestId, manual.clientRequestId, "chaque demande a un reçu distinct");
      assert.deepEqual({ ...home, text: manual.text, clientRequestId: manual.clientRequestId }, manual, "les réglages de l'Accueil sont ceux du composer");
      const receipts = await page.evaluate(async id => {
        const response = await fetch(`/api/conversations/${id}`);
        if (!response.ok) throw new Error(`Relecture HTTP ${response.status}`);
        const { messages } = await response.json();
        return messages.filter(m => m.role === "user").map(m => [m.content, m.meta?.client_request_id]);
      }, home.conversationId);
      assert.deepEqual(receipts, [home, manual].map(command => [command.text, command.clientRequestId]));

      // Un tour long lancé de l'Accueil s'arrête dans Discuter, par Arrêter du composer.
      await toHome(page);
      await ask.fill("E2E_STOP_PROBE depuis l'accueil");
      await ask.press("Enter");
      await page.getByText("Génération simulée en cours.", { exact: true }).waitFor();
      // Pendant ce tour, l'Accueil n'en lance pas un second, comme le composer.
      await toHome(page);
      await ask.fill("Une autre demande");
      await ask.press("Enter");
      await page.getByText("Un tour est en cours : attendez sa fin ou arrêtez-le dans Discuter.").first().waitFor();
      assert.equal(sends(commands).length, 3);
      assert.equal(await ask.inputValue(), "Une autre demande");
      await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
      await page.getByRole("button", { name: "Arrêter", exact: true }).click();
      await page.getByRole("button", { name: /^(Arrêter|Arrêt en cours…)$/ }).waitFor({ state: "hidden" });
      const stops = commands.filter((c) => c.type === "stop");
      assert.equal(stops.length, 1);
      assert.equal(stops[0].conversationId, sends(commands)[2].conversationId);
      assert.notEqual(sends(commands)[2].conversationId, home.conversationId, "nouvelle conversation à chaque demande");
    } finally {
      await ctx.close();
    }
  });

  it("au-delà du seuil : confirmation ; annuler la confirmation ou la création n'envoie rien", async () => {
    const commands = [];
    const { ctx, page } = await openHome(commands, (p) => p.addInitScript(() => {
      localStorage.setItem("boby.models", JSON.stringify({ claude: "claude-opus-5-5" }));
    }));
    try {
      // Discussion en dix prises de parole : le réglage du composer, repris par l'Accueil.
      await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
      await page.getByText("Demande précédente de la fixture", { exact: true }).waitFor();
      await page.getByRole("button", { name: /^Réglages avancés, / }).click();
      const panel = page.getByRole("region", { name: "Réglages avancés" });
      await panel.getByRole("group", { name: "Mode de session" }).getByRole("button", { name: /^Discussion/ }).click();
      await panel.getByLabel(/^Prises de parole max : \d+$/).fill("10");
      await panel.getByText("Prises de parole max : 10").waitFor();
      await page.keyboard.press("Escape");
      await toHome(page);

      const ask = page.getByRole("textbox", { name: "Nouvelle demande" });
      await ask.fill("Planifier la semaine");
      // 10 appels × (5 jetons d'entrée à 4 $/M + 700 jetons de sortie à 20 $/M).
      assert.equal(await text(page.locator(".v2h-ask__cost")), "Repère API : 0,1402 $ estimé · facture inconnue · abonnement/API");
      await ask.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Confirmer le coût estimé" });
      await dialog.waitFor();
      const confirmation = await text(dialog.locator(".boby-dialog__description"));
      assert.match(confirmation, /mode « discussion » va déclencher 10 appels/i);
      assert.match(confirmation, /repère API estimé à environ 0,14 \$/);
      assert.match(confirmation, /coût facturé inconnu/);
      await dialog.getByRole("button", { name: "Annuler" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await ask.inputValue(), "Planifier la semaine");

      // Confirmé, puis annulé pendant la création : rien n'est envoyé ni ouvert.
      let created;
      const done = new Promise((resolve) => { created = resolve; });
      await page.route("**/api/conversations", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        await route.fallback();
        created();
      });
      await ask.press("Enter");
      await dialog.getByRole("button", { name: "Envoyer" }).click();
      await page.locator(".v2h-ask").getByText("Envoi…").waitFor();
      await page.getByRole("button", { name: "Annuler", exact: true }).click();
      await done;
      await page.locator(".v2h-ask__go").waitFor();
      assert.equal(await page.locator(".v2h").count(), 1, "on reste sur l'Accueil");
      assert.equal(await ask.inputValue(), "Planifier la semaine", "la demande reste dans la barre");
      assert.equal(sends(commands).length, 0, "aucune commande envoyée");
      await page.unroute("**/api/conversations");

      // Confirmé sans annuler : la demande part avec les réglages annoncés.
      await ask.press("Enter");
      await dialog.getByRole("button", { name: "Envoyer" }).click();
      await reply(page).first().waitFor();
      assert.equal(sends(commands).length, 1);
      assert.equal(sends(commands)[0].mode, "discussion");
      assert.equal(sends(commands)[0].maxRounds, 10);
      assert.deepEqual(sends(commands)[0].models, { claude: "claude-opus-5-5" });
    } finally {
      await ctx.close();
    }
  });

  it("IA pas encore connues : coût non mesuré, rien ne part sans confirmation", async () => {
    const commands = [];
    // Aucune IA lue : l'état d'avant la lecture des connecteurs.
    const { ctx, page } = await openHome(commands, (p) => p.route("**/api/connectors", (route) =>
      route.request().method() === "GET" ? route.fulfill({ json: { connectors: [] } }) : route.fallback()));
    try {
      const ask = page.getByRole("textbox", { name: "Nouvelle demande" });
      await ask.fill("Résumer mes notes");
      assert.equal(await text(page.locator(".v2h-ask__cost")), "coût estimé : inconnu");
      await ask.press("Enter");
      const dialog = page.getByRole("dialog", { name: "Confirmer le coût estimé" });
      await dialog.getByText(/Le coût de cette demande est inconnu/).waitFor();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      assert.equal(sends(commands).length, 0);
      assert.equal(await ask.inputValue(), "Résumer mes notes");

      // Confirmé, mais toujours aucune IA à qui l'envoyer : la demande attend dans le composer.
      await ask.press("Enter");
      await dialog.getByRole("button", { name: "Envoyer" }).click();
      await page.getByText("Demande non envoyée : elle attend dans le composer.").first().waitFor();
      await page.waitForFunction(() => document.querySelector(".bclaude__dock textarea")?.value === "Résumer mes notes");
      assert.equal(sends(commands).length, 0);
    } finally {
      await ctx.close();
    }
  });
});
