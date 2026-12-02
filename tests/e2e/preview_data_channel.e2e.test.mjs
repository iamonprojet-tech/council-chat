import { strict as assert } from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, it } from "node:test";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 18989 }); }, { timeout: 180_000 });
after(async () => { await harness?.close(); });

for (const multi of [false, true]) {
  it(`les données d'un aperçu ${multi ? "multipage" : "simple"} passent par un port par demande`, async () => {
    const id = multi ? "apercu-multiple" : "apercu-simple";
    const root = join(dirname(harness.dbPath), "conversation-projects", id);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "index.html"), '<!doctype html><html lang="fr"><head><title>Liste</title></head><body><h1>Liste synthétique</h1></body></html>');
    if (multi) writeFileSync(join(root, "aide.html"), "<h1>Aide synthétique</h1>");
    const db = new DatabaseSync(harness.dbPath);
    const now = new Date().toISOString();
    try {
      db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run(id, id, "direct", now, now);
      db.prepare("INSERT INTO messages(id,conversation_id,role,author_id,author_name,content,meta,created_at) VALUES(?,?,?,?,?,?,?,?)")
        .run(id + "-livraison", id, "assistant", "claude", "Claude", "Votre page est prête.", JSON.stringify({ project: { files: multi ? 2 : 1, page: true } }), now);
    } finally { db.close(); }
    const { ctx, page } = await harness.newPage();
    try {
      await page.evaluate(() => {
        window.portsDeDonnees = [];
        window.addEventListener("message", (e) => {
          const frame = document.querySelector('iframe[title^="Aperçu du site"]');
          if (e.origin !== "null" || !frame || e.source !== frame.contentWindow) return;
          if (e.data?.bobyData === 1) window.portsDeDonnees.push(e.ports.length);
        });
      });
      await page.getByText(id, { exact: true }).first().click();
      const selector = 'iframe[title^="Aperçu du site"]';
      const outer = page.locator(selector);
      await outer.waitFor({ timeout: 10_000 });
      assert.equal(await outer.getAttribute("sandbox"), "allow-scripts allow-forms allow-modals");
      const preview = page.frameLocator(selector);
      const content = multi ? preview.frameLocator("iframe") : preview;
      const title = content.getByRole("heading", { name: "Liste synthétique" });
      await title.waitFor({ timeout: 12_000 });
      const result = await title.evaluate(async () => {
        const api = window.boby.donnees;
        const row = await api.ajouter("notes", { libelle: "Essai" });
        await api.modifier("notes", row.id, { libelle: "Vérifié" });
        const values = await api.lister("notes");
        await api.supprimer("notes", row.id);
        return [self.origin, values.map((v) => v.libelle), (await api.lister("notes")).length];
      });
      assert.deepEqual(result, ["null", ["Vérifié"], 0]);
      assert.deepEqual(await page.evaluate(() => window.portsDeDonnees), [1, 1, 1, 1, 1]);
    } finally { await ctx.close(); }
  });
}
