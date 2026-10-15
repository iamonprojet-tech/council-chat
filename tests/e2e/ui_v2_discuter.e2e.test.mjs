// Interface v2, écran Discuter, contre le vrai serveur de labo : conversation
// vide (titre et zone de saisie de la maquette), réglages avancés (chaque
// réglage des anciennes cartes et pastilles fonctionne encore), fil en mode
// conseil (synthèse, lecture du consensus, avis en onglets), panneau système
// fermé par défaut et rouvrable, mobile 390 px. Réglage éteint : rien ne change.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8897, fixtureConnector: true });
  seed();
}, { timeout: 120_000 });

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

const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

function seed() {
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    const conv = db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)");
    const msg = db.prepare(`INSERT INTO messages
      (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    conv.run("d1-conseil", "Fournisseur de chêne", "debate", at(600_000), at(600_000));
    const c = "d1-conseil";
    msg.run("c-u", c, "user", "user", "Vous", 1, 0, "Lequel des trois devis choisir pour la cuisine Garnier ?", "done", "{}", at(590_000), null);
    msg.run("c-1a", c, "assistant", "claude", "Claude", 1, 1, "Avis de Claude : Bois Rhône Négoce.", "done", "{}", at(580_000), "Je compare les délais.");
    msg.run("c-1b", c, "assistant", "gemini", "Gemini", 1, 1, "Avis de Gemini : demander le certificat de séchage.", "done", "{}", at(579_000), null);
    msg.run("c-1c", c, "assistant", "deepseek_api", "DeepSeek", 1, 1, "Avis de DeepSeek : ChêneDirect est trop cher.", "done", "{}", at(578_000), null);
    msg.run("c-n", c, "assistant", "council", "Council", 1, 1, "Consensus du council — Consensus UNANIME (3/3) : Bois Rhône Négoce", "done", "{}", at(577_000), null);
    msg.run("c-2a", c, "assistant", "claude", "Claude", 1, 2, "Critique de Claude : j’ajoute la condition d’humidité.", "done", "{}", at(576_000), null);
    msg.run("c-j", c, "judge", "claude", "Claude (juge)", 1, 3,
      "Synthèse : Bois Rhône Négoce.\n\n| Fournisseur | Prix HT |\n|---|---|\n| Bois Rhône Négoce | 4 260 € |", "done", "{}", at(575_000), null);

    conv.run("d1-discussion", "Relance Lefèvre", "discussion", at(900_000), at(900_000));
    const d = "d1-discussion";
    msg.run("d-u", d, "user", "user", "Vous", 1, 0, "Quel ton pour la relance ?", "done", "{}", at(890_000), null);
    msg.run("d-1", d, "assistant", "claude", "Claude", 1, 1, "Un ton courtois.", "done", "{}", at(880_000), null);
    msg.run("d-2", d, "assistant", "codex", "Codex", 1, 2, "Plus ferme, c’est la deuxième relance.", "done", "{}", at(870_000), null);
    msg.run("d-g", d, "system", "council-consensus-gate", "Porte de consensus", 1, 2, "Désaccord", "done", JSON.stringify({
      consensus_gate: {
        version: 1, verdict: "DISAGREE", blockers: ["Le ton de la deuxième relance"],
        reviewers: [
          { reviewerId: "claude", verdict: "AGREE", error: null, summary: "" },
          { reviewerId: "codex", verdict: "DISAGREE", error: null, summary: "" },
        ],
      },
    }), at(860_000), null);
    conv.run("d1-long", "Longue discussion", "direct", at(1_200_000), at(1_200_000));
    for (let i = 0; i < 30; i += 1) {
      msg.run(`l-u${i}`, "d1-long", "user", "user", "Vous", 1, 0, `Question numéro ${i}`, "done", "{}", at(1_100_000 - i * 2_000), null);
      msg.run(`l-a${i}`, "d1-long", "assistant", "claude", "Claude", 1, 1, `Réponse numéro ${i}\n\n${"Un paragraphe de réponse. ".repeat(20)}`, "done", "{}", at(1_099_000 - i * 2_000), null);
    }
  } finally {
    db.close();
  }
}

/**
 * Ouvre la discussion voulue : la plus récente est chargée au démarrage.
 * Le serveur écrit dans la même base : on attend son verrou plutôt que d'échouer.
 */
function touch(id) {
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").run(new Date().toISOString(), id);
  } finally {
    db.close();
  }
}

let v2On = false;
async function openV2(opts = {}) {
  const opened = await harness.newPage(opts);
  if (!v2On) {
    const r = await api(opened.page, "POST", "/api/settings/features", { key: "ui.v2.enabled", value: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    v2On = true;
    await opened.page.reload({ waitUntil: "networkidle" });
  }
  await opened.page.waitForSelector(".bclaude.bclaude--v2 .bclaude__top");
  // L'accueil (tableau de bord) est l'écran d'arrivée en v2 : on passe sur Discuter,
  // où la dernière discussion est restée ouverte.
  const menu = opened.page.getByRole("button", { name: "Ouvrir le menu" });
  if (await menu.isVisible()) await menu.click();
  await opened.page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
  return opened;
}

/** Discussion neuve et vide, ouverte par « Nouvelle demande ». */
async function newRequest(page) {
  await page.locator(".v2-side").getByRole("button", { name: "Nouvelle demande" }).click();
  await page.getByRole("heading", { name: "Que voulez-vous faire ?", level: 1 }).waitFor();
}

const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

describe("interface v2, écran Discuter", () => {
  it("éteinte : accueil à cartes, panneau système selon la clé actuelle, aucune classe v2", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: (p) => p.addInitScript(() => { localStorage.setItem("boby.claudeSys", "1"); }),
    });
    try {
      await page.getByRole("button", { name: "Nouvelle conversation", exact: true }).click();
      await page.locator(".bclaude__hero-h").waitFor();
      await page.getByRole("heading", { name: "Mode de session" }).waitFor();
      await page.locator(".bclaude__sys").waitFor();
      assert.equal(await page.locator(".v2-composer, .v2-thread, .v2-start__h").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Envoyer", exact: true }).textContent(), "Envoyer");
    } finally {
      await ctx.close();
    }
  });

  it("conversation vide : titre, zone de saisie de la maquette, panneau système fermé puis rouvrable", async () => {
    const { ctx, page } = await openV2({
      beforeGoto: (p) => p.addInitScript(() => {
        if (!sessionStorage.getItem("d1")) {
          sessionStorage.setItem("d1", "1");
          localStorage.setItem("boby.claudeSys", "1");
          localStorage.removeItem("boby.claudeSys.v2");
        }
      }),
    });
    try {
      await newRequest(page);
      assert.equal(await page.locator("h1").count(), 1);
      assert.equal(await page.locator(".bclaude__hero-h, .bclaude__card").count(), 0, "plus de cartes de modes ni d'agents");
      assert.equal(await page.locator(".bclaude__sys").count(), 0, "panneau système fermé par défaut");
      const box = page.locator(".v2-composer--start");
      assert.equal(await box.locator("textarea").getAttribute("aria-label"), "Message au conseil");
      assert.match(await box.locator(".v2-route").textContent(), /^[^,]+, 1 IA, (environ \d+,\d\d|moins de 0,01) \$$/);
      assert.equal(await box.getByRole("button", { name: "Envoyer" }).evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(181, 81, 47)");
      await box.getByRole("button", { name: "Joindre un dossier ou un fichier" }).waitFor();
      // Le titre et la zone se suivent, sous la barre d'outils.
      const gap = await page.evaluate(() => document.querySelector(".v2-composer").getBoundingClientRect().top - document.querySelector(".v2-start__h").getBoundingClientRect().bottom);
      assert.ok(gap >= 0 && gap < 40, `zone de saisie sous le titre (${gap})`);

      await page.getByRole("button", { name: "Afficher le panneau système" }).click();
      await page.locator(".bclaude__sys").waitFor();
      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".bclaude--v2 .bclaude__sys").waitFor();
      await page.getByRole("button", { name: "Masquer le panneau système" }).first().click();
      await page.locator(".bclaude__sys").waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => localStorage.getItem("boby.claudeSys")), "1", "clé de l'interface actuelle intacte");
    } finally {
      await ctx.close();
    }
  });

  it("réglages avancés : mode, juge, prises de parole, pensées, équipe, @Tous, IA, mentions, joindre, envoi", async () => {
    const { ctx, page } = await openV2();
    try {
      await newRequest(page);
      const route = page.locator(".v2-route");
      await route.click();
      const panel = page.getByRole("region", { name: "Réglages avancés" });
      await panel.waitFor();
      assert.equal(await route.getAttribute("aria-expanded"), "true");
      await panel.getByText(/^Prochain envoi : /).waitFor();
      const modes = panel.getByRole("group", { name: "Mode de session" });
      assert.deepEqual(await modes.locator("b").allTextContents(), ["boby", "Direct", "Débat", "Discussion", "Agentique", "Projet"]);

      await modes.getByRole("button", { name: /^Débat/ }).click();
      assert.equal(await modes.getByRole("button", { name: /^Débat/ }).getAttribute("aria-pressed"), "true");
      assert.match(await route.textContent(), /^Débat, 1 IA, /);
      await panel.getByText("Juge — produit la synthèse du round 3").waitFor();
      await panel.locator("select").selectOption("claude");

      await modes.getByRole("button", { name: /^Discussion/ }).click();
      const rounds = panel.getByLabel(/^Prises de parole max : \d+$/);
      await rounds.fill("6");
      await panel.getByText("Prises de parole max : 6").waitFor();
      const share = panel.getByRole("button", { name: /Partager les pensées entre IAs/ });
      const before = await share.textContent();
      await share.click();
      assert.notEqual(await share.textContent(), before, "partage des pensées basculé");

      await panel.getByText(/^1 sélectionnée sur 1 disponible$/).waitFor();
      const claude = panel.getByRole("group", { name: "IA participantes" }).getByRole("button", { name: /^@Claude/ });
      await claude.click();
      assert.equal(await claude.getAttribute("aria-pressed"), "false");
      await page.getByText("Choisissez au moins une IA dans les réglages avancés, ou lancez une commande.").waitFor();
      assert.equal(await page.getByRole("button", { name: "Envoyer" }).isDisabled(), true);
      await panel.getByRole("button", { name: "@Tous" }).click();
      assert.equal(await claude.getAttribute("aria-pressed"), "true");
      await panel.getByRole("button", { name: "Équipe Claude · Codex · Kimi" }).click();
      await modes.getByRole("button", { name: /^Discussion/, pressed: true }).waitFor();
      assert.ok((await panel.getByRole("group", { name: "IA participantes" }).getByRole("button").count()) > 1, "toutes les IA listées");

      // Échap, la croix et un clic dehors referment le panneau.
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await route.click();
      await panel.getByRole("button", { name: "Fermer les réglages avancés" }).click();
      await panel.waitFor({ state: "detached" });
      await route.click();
      await panel.waitFor();
      await page.locator(".v2-start__h").click();
      await panel.waitFor({ state: "detached" });
      await route.click();
      await modes.getByRole("button", { name: /^Direct/ }).click();
      await page.locator(".v2-composer textarea").click();
      await panel.waitFor();

      // Mention @ : la suggestion reste au-dessus de la zone.
      const input = page.locator(".v2-composer textarea");
      await input.fill("@Cl");
      await input.press("ArrowDown");
      await page.locator(".composer__suggestion-item", { hasText: "@Claude" }).click();
      assert.equal(await input.inputValue(), "@Claude ");
      // Une commande ne lance pas de tour : aucun coût annoncé.
      await input.fill("/co");
      assert.match(await route.textContent(), /^[^,]+, 1 IA$/);
      await input.press("Escape");

      // Joindre : le chemin part sur la route de contexte de la discussion.
      let sent = null;
      await page.route("**/api/conversations/*/context", async (r) => {
        sent = r.request().postDataJSON().path;
        await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, contextPath: sent }) });
      });
      await page.getByRole("button", { name: "Joindre un dossier ou un fichier" }).click();
      const dialog = page.getByRole("dialog", { name: "Joindre un dossier ou un fichier" });
      assert.equal(await dialog.getByRole("button", { name: "Joindre" }).isDisabled(), true);
      await dialog.getByLabel("Chemin du dossier ou du fichier").fill("  /srv/chantier-garnier ");
      await dialog.getByRole("button", { name: "Joindre" }).click();
      await dialog.waitFor({ state: "detached" });
      for (let i = 0; i < 50 && sent === null; i += 1) await page.waitForTimeout(100);
      assert.equal(sent, "/srv/chantier-garnier");
      await page.getByRole("button", { name: "Joindre un dossier ou un fichier" }).click();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      await dialog.waitFor({ state: "detached" });

      const dictate = page.locator(".v2-composer").getByRole("button", { name: "Dicter" });
      if (await dictate.count()) assert.equal(await dictate.getAttribute("aria-pressed"), "false");

      // Envoi : le fil v2 remplace l'écran vide, la barre de réponse prend le relais.
      await input.fill("Bonjour boby");
      await page.getByRole("button", { name: "Envoyer" }).click();
      await page.locator(".v2-umsg__bubble", { hasText: "Bonjour boby" }).waitFor();
      await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor({ timeout: 20_000 });
      // Le fil suit la réponse : il reste collé au fond pendant qu'elle arrive.
      await page.waitForFunction(() => {
        const b = document.querySelector(".bclaude__scroll");
        return b.scrollHeight - b.scrollTop - b.clientHeight < 2;
      });
      await page.locator(".v2-umsg__meta", { hasText: /^Vous, à \d+ h \d\d/ }).waitFor();
      const reply = page.locator(".v2-composer--reply");
      assert.equal(await reply.locator("textarea").getAttribute("placeholder"), "Répondre ou préciser la demande");
      const pick = reply.getByRole("button", { name: "Réglages avancés, 1 IA" });
      await pick.click();
      await panel.waitFor();
      const [p, r] = await page.evaluate(() => [document.querySelector(".v2-adv").getBoundingClientRect().bottom, document.querySelector(".v2-composer--reply").getBoundingClientRect().top]);
      assert.ok(p <= r, "le panneau s'ouvre au-dessus de la barre de réponse");
      // Réglages ouverts, les suggestions restent cliquables par-dessus.
      await reply.locator("textarea").fill("@Cl");
      await page.locator(".composer__suggestion-item", { hasText: "@Claude" }).click();
      assert.equal(await reply.locator("textarea").inputValue(), "@Claude ");
      await panel.waitFor();
      await pick.click();
      await panel.waitFor({ state: "detached" });
    } finally {
      await ctx.close();
    }
  });

  it("fil en mode conseil : synthèse, consensus, avis par IA en onglets, fonctions du fil", async () => {
    touch("d1-conseil");
    const { ctx, page } = await openV2();
    try {
      const answer = page.getByRole("article", { name: "Réponse de boby" });
      await answer.getByRole("heading", { name: "Synthèse par Claude", level: 2 }).waitFor();
      assert.match(await answer.locator(".v2-answer__lead .msg__body").evaluate((el) => getComputedStyle(el).fontFamily), /^"?Newsreader"?/);
      await answer.locator(".v2-answer__lead table td", { hasText: "4 260 €" }).waitFor();
      const note = answer.locator(".v2-consensus__note");
      assert.match(await note.textContent(), /^Consensus du council — Consensus UNANIME \(3\/3\) : Bois Rhône Négoce/);
      // Une barre d'actions sous la synthèse ; « Repartir d'ici » une seule fois (six avant).
      const bar = answer.getByRole("group", { name: "Actions sur la réponse de Claude (juge)" });
      await bar.waitFor();
      assert.equal(await page.getByRole("button", { name: "Repartir d’ici" }).count(), 1);
      assert.equal(await bar.evaluate((el) => getComputedStyle(el).opacity), "1", "dernier tour : visible sans survol");
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
      await bar.getByRole("button", { name: "Copier" }).click();
      await bar.getByRole("button", { name: "Copié" }).waitFor();
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^Synthèse : Bois Rhône Négoce\.\n\n\| Fournisseur \| Prix HT \|/);
      assert.equal(await page.locator(".v2-umsg__bubble").textContent(), "Lequel des trois devis choisir pour la cuisine Garnier ?");

      const tabs = answer.getByRole("tablist", { name: "Avis par IA" }).getByRole("tab");
      assert.deepEqual(await tabs.allTextContents(), ["Claudejuge", "Gemini", "DeepSeek"]);
      assert.equal(await tabs.nth(0).getAttribute("aria-selected"), "true");
      const panel = answer.getByRole("tabpanel");
      await panel.getByText("Avis de Claude : Bois Rhône Négoce.").waitFor();
      await panel.getByText("Round 2 — critiques croisées").waitFor();
      // Les pensées restent dans chaque avis.
      await panel.getByRole("button", { name: /Réflexion/ }).click();
      await panel.getByText("Je compare les délais.").waitFor();
      await tabs.nth(1).click();
      await panel.getByText("Avis de Gemini : demander le certificat de séchage.").waitFor();
      assert.equal(await panel.getByText("Round 1 — réponses indépendantes").count(), 0, "un seul avis, pas de repère");
      await tabs.nth(1).press("ArrowRight");
      await panel.getByText("Avis de DeepSeek : ChêneDirect est trop cher.").waitFor();
      assert.equal(await tabs.nth(2).evaluate((el) => el === document.activeElement), true);
      await tabs.nth(2).press("ArrowLeft");
      assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
      assert.equal(await panel.locator(".v2-av:visible").count(), 0, "le portrait est dans l'onglet, pas répété");
      assert.equal(await tabs.nth(2).locator(".v2-av").getAttribute("title"), "DeepSeek");

      const before = (await api(page, "GET", "/api/conversations")).conversations.length;
      await bar.getByRole("button", { name: "Repartir d’ici" }).click();
      await page.waitForFunction(async (n) => {
        const r = await fetch("/api/conversations", { credentials: "same-origin" });
        return (await r.json()).conversations.length === n + 1;
      }, before);
    } finally {
      await ctx.close();
    }
  });

  it("conseil suivi d'une réponse hors tour (round 0) : elle a aussi sa barre d'actions", async () => {
    const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("d1-suite", "Conseil puis refus", "debate", at(500_000), new Date().toISOString());
      const msg = db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      msg.run("s-u", "d1-suite", "user", "user", "Vous", 1, 0, "Quel bois ?", "done", "{}", at(490_000), null);
      msg.run("s-1", "d1-suite", "assistant", "claude", "Claude", 1, 1, "Du chêne.", "done", "{}", at(480_000), null);
      msg.run("s-j", "d1-suite", "judge", "claude", "Claude (juge)", 1, 3, "Synthèse : du chêne.", "done", "{}", at(470_000), null);
      msg.run("s-0", "d1-suite", "assistant", "safety", "Safety (ASI01)", 1, 0, "Demande refusée.", "done", "{}", at(460_000), null);
    } finally {
      db.close();
    }
    const { ctx, page } = await openV2();
    try {
      await page.getByText("Demande refusée.").waitFor();
      const bars = page.locator(".v2-actions[role=group]");
      assert.deepEqual(await bars.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))),
        ["Actions sur la réponse de Claude (juge)", "Actions sur la réponse de Safety (ASI01)"]);
      await bars.nth(1).getByRole("button", { name: "Copier" }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("débat arrêté avant le juge : la barre suit l'avis affiché, « Copié » ne passe pas à l'avis suivant", async () => {
    const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("d1-sansjuge", "Débat interrompu", "debate", at(400_000), new Date().toISOString());
      const msg = db.prepare(`INSERT INTO messages
        (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      msg.run("n-u", "d1-sansjuge", "user", "user", "Vous", 1, 0, "Quel vernis ?", "done", "{}", at(390_000), null);
      msg.run("n-1", "d1-sansjuge", "assistant", "claude", "Claude", 1, 1, "Un vernis mat.", "done", "{}", at(380_000), null);
      msg.run("n-2", "d1-sansjuge", "assistant", "gemini", "Gemini", 1, 1, "Une huile dure.", "done", "{}", at(379_000), null);
      msg.run("n-n", "d1-sansjuge", "assistant", "council", "Council", 1, 1, "Consensus du council — Désaccord (1/2)", "done", "{}", at(378_000), null);
    } finally {
      db.close();
    }
    const { ctx, page } = await openV2();
    try {
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
      const tabs = page.getByRole("tablist", { name: "Avis par IA" }).getByRole("tab");
      await tabs.nth(0).click();
      await page.getByRole("group", { name: "Actions sur la réponse de Claude" }).getByRole("button", { name: "Copier" }).click();
      await page.getByRole("button", { name: "Copié" }).waitFor();
      await tabs.nth(1).click();
      const bar = page.getByRole("group", { name: "Actions sur la réponse de Gemini" });
      await bar.waitFor();
      assert.equal(await bar.getByRole("button", { name: "Copié" }).count(), 0);
      await bar.getByRole("button", { name: "Copier" }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("fil en discussion : réponses à la suite, repère de round, verdict de la porte de consensus", async () => {
    touch("d1-discussion");
    const { ctx, page } = await openV2();
    try {
      const gate = page.getByRole("region", { name: "Désaccord détecté" });
      await gate.getByRole("heading", { name: "Un point les divise", level: 3 }).waitFor();
      await gate.getByText("Le ton de la deuxième relance").waitFor();
      assert.deepEqual(await gate.locator(".v2-consensus__who > span").allTextContents(), ["Claude : d’accord", "Codex : en désaccord"]);
      assert.deepEqual(await page.locator(".v2-thread .round-sep").allTextContents(), ["Round 2 — critiques croisées"]);
      await page.locator('.v2-thread .msg[data-author="codex"] .msg__author', { hasText: "Codex" }).waitFor();
      assert.equal(await page.locator(".v2-tabs").count(), 0);
      // Une barre par réponse d'IA, aucune sous le verdict de la porte.
      assert.deepEqual(await page.locator(".v2-actions[role=group]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))),
        ["Actions sur la réponse de Claude", "Actions sur la réponse de Codex"]);
    } finally {
      await ctx.close();
    }
  });

  it("longue discussion : seuls les tours visibles sont montés, le dernier est ouvert, le premier se retrouve", async () => {
    touch("d1-long");
    const { ctx, page } = await openV2();
    try {
      const lastQ = page.locator(".v2-umsg__bubble", { hasText: /^Question numéro 29$/ });
      await lastQ.waitFor();
      await page.waitForFunction(() => {
        const q = [...document.querySelectorAll(".v2-umsg__bubble")].find((el) => el.textContent === "Question numéro 29");
        const b = document.querySelector(".bclaude__scroll").getBoundingClientRect();
        const r = q.getBoundingClientRect();
        return r.top >= b.top && r.bottom <= b.bottom;
      });
      // Hors du dernier tour, la barre attend le survol ou le focus.
      const older = page.locator(".v2-turn:not([data-last]) .v2-actions[role=group]").last();
      assert.equal(await older.evaluate((el) => getComputedStyle(el).opacity), "0");
      await older.locator("xpath=ancestor::div[contains(@class,'v2-turn')]").hover();
      await page.waitForFunction((el) => getComputedStyle(el).opacity === "1", await older.elementHandle());
      const mounted = await page.locator(".v2-turn").count();
      assert.ok(mounted < 30, `tours montés : ${mounted}`);
      await page.locator(".bclaude__scroll").evaluate((el) => { el.scrollTop = 0; });
      await page.locator(".v2-umsg__bubble", { hasText: /^Question numéro 0$/ }).waitFor();
      assert.equal(await lastQ.count(), 0, "le dernier tour n'est plus monté");
    } finally {
      await ctx.close();
    }
  });

  it("mobile 390 px : vide, réglages et conseil sans débordement, cibles de 44 px", async () => {
    touch("d1-conseil");
    const { ctx, page } = await openV2({ width: 390, height: 844 });
    try {
      await page.getByRole("tab", { name: /^Claude/ }).waitFor();
      assert.ok((await overflow(page)) <= 1, "débordement sur le fil");
      const small = () => page.evaluate(() => [...document.querySelectorAll(".v2-composer button, .v2-tab, .v2-umsg button, .v2-adv button")]
        .filter((el) => el.offsetParent !== null)
        .map((el) => [el.getAttribute("aria-label") || el.textContent.trim(), Math.round(el.getBoundingClientRect().height)])
        .filter(([, h]) => h < 44));
      assert.deepEqual(await small(), [], "cibles du fil");

      await page.getByRole("button", { name: "Ouvrir le menu" }).click();
      await newRequest(page);
      await page.locator(".v2-route").click();
      const panel = page.locator(".v2-adv");
      await panel.waitFor();
      // Débat : juge et partage des pensées s'ajoutent au panneau.
      await panel.getByRole("button", { name: /^Débat/ }).click();
      await panel.getByText("Juge — produit la synthèse du round 3").waitFor();
      assert.deepEqual(await small(), [], "cibles des réglages");
      const sel = await panel.locator("select").evaluate((el) => el.getBoundingClientRect().height);
      assert.ok(sel >= 44, `liste du juge (${sel})`);
      const r = await panel.evaluate((el) => { const b = el.getBoundingClientRect(); return [b.left, b.right, b.bottom]; });
      assert.ok(r[0] >= 0 && r[1] <= 390, `panneau dans l'écran (${r})`);
      const term = await page.evaluate(() => document.querySelector(".cc-terminal").getBoundingClientRect().top);
      assert.ok(r[2] <= term, "le panneau s'arrête au-dessus du terminal");
      assert.ok((await overflow(page)) <= 1, "débordement avec les réglages ouverts");

      // Écran très court, panneau ouvert : il se replace dans la place réelle,
      // d'un côté ou de l'autre.
      await page.setViewportSize({ width: 390, height: 420 });
      await page.waitForTimeout(300);
      const s = await page.evaluate(() => {
        const b = document.querySelector(".v2-adv").getBoundingClientRect();
        return [b.top, b.bottom, document.querySelector(".cc-terminal").getBoundingClientRect().top];
      });
      assert.ok(s[0] >= 52 && s[1] <= s[2], `panneau entre la barre d'outils et le terminal (${s})`);
    } finally {
      await ctx.close();
    }
  });
});
