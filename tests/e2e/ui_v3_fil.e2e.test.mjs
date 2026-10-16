// Interface v3, le fil d'un débat (vague 1.5 du plan v3), contre le vrai serveur
// de labo : le conseil en langage clair (« Les 3 IA sont d'accord. », « 2e tour
// — chacun relit les autres »), la synthèse en Newsreader 17/27, les avis en
// Hanken 14,5/22, un fondu de 24 px au-dessus du composer, et ni jetons ni
// contexte en mode Simple (le mode Expert les montre).

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

before(async () => {
  harness = await startHarness({ port: 8985, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("f1", "Fournisseur de chêne", "debate", at(600_000), at(1_000));
    const msg = db.prepare(`INSERT INTO messages
      (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at,thinking)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    msg.run("f-u", "f1", "user", "user", "Vous", 1, 0, "Lequel des trois devis choisir ?", "done", "{}", at(590_000), null);
    msg.run("f-1a", "f1", "assistant", "claude", "Claude", 1, 1, "Avis de Claude : Bois Rhône Négoce.", "done", "{}", at(580_000), null);
    msg.run("f-1b", "f1", "assistant", "gemini", "Gemini", 1, 1, "Avis de Gemini : le certificat d’abord.", "done", "{}", at(579_000), null);
    msg.run("f-n", "f1", "assistant", "council", "Council", 1, 1, "🟡 Consensus du council — Consensus MAJORITAIRE (2/3) : pour. Dissensus : gemini", "done", "{}", at(577_000), null);
    msg.run("f-2a", "f1", "assistant", "claude", "Claude", 1, 2, "Critique de Claude : la condition d’humidité.", "done", "{}", at(576_000), null);
    msg.run("f-j", "f1", "judge", "claude", "Claude (juge)", 1, 3, "Synthèse : Bois Rhône Négoce.", "done", "{}", at(575_000), null);
  } finally {
    db.close();
  }
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);

describe("interface v3 : le fil d'un débat", () => {
  it("langage clair, serif pour la synthèse, fondu, ni jetons ni contexte en Simple", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      for (const [k, v] of [["ui.v2.enabled", true], ["ui.v3.enabled", true], ["ui.expert.enabled", false]]) assert.equal((await setFeature(page, k, v)).ok, true, k);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
      await page.locator(".bclaude__side").getByText("Fournisseur de chêne").click();
      const answer = page.getByRole("article", { name: "Réponse de boby" });
      await answer.getByRole("heading", { name: "Synthèse par Claude", level: 2 }).waitFor();

      assert.equal(await answer.locator(".v2-consensus__note").textContent(), "Un point les divise : 2 IA sur 3 sont d’accord.");
      assert.equal(await page.getByText(/council|UNANIME|MAJORITAIRE|Round/).count(), 0, "plus de jargon du conseil");
      await answer.getByRole("tabpanel").getByText("2e tour — chacun relit les autres").waitFor();

      const font = (sel) => answer.locator(sel).first().evaluate((el) => { const s = getComputedStyle(el); return [s.fontFamily, s.fontSize, s.lineHeight]; });
      const [synthFamily, synthSize, synthLine] = await font(".v2-answer__lead .msg__body");
      assert.match(synthFamily, /^"?Newsreader"?/);
      assert.deepEqual([synthSize, synthLine], ["17px", "27px"]);
      const [opFamily, opSize, opLine] = await font(".v2-opinion .msg__body");
      assert.match(opFamily, /^"?Hanken Grotesk"?/);
      assert.deepEqual([opSize, opLine], ["14.5px", "22px"]);

      const fade = await page.locator(".bclaude__dock").evaluate((el) => getComputedStyle(el, "::before").height);
      assert.equal(fade, "24px");
      assert.equal(await page.locator(".v2-tbar__meta", { hasText: "jetons" }).count(), 0, "pas de jetons en Simple");
    } finally {
      await ctx.close();
    }
  });
});
