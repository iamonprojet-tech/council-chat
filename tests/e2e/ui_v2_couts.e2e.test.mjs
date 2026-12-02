// Interface v2, coût par tâche contre le vrai serveur de labo : coûts semés en base
// (runs agentiques d'une mission, auto-fix compris, et run qui attend), affichés
// « estimé » dans l'Accueil (colonne, détail, « Dépensé » du projet) et dans
// Le bureau ; rien d'affiché pour une tâche ou un projet sans coût mesuré
// (workflow à 0 sans nature, mission sans run chiffré).

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ v3: false, port: 8943, fixtureConnector: true });
  seed();
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const MIN = 60_000;
const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

function seed() {
  const db = new DatabaseSync(harness.dbPath);
  try {
    const project = db.prepare("INSERT INTO projects(id,name,created_at,updated_at) VALUES(?,?,?,?)");
    project.run("cout-p-martin", "Terrasse Martin", at(5 * MIN), at(5 * MIN));
    project.run("cout-p-roux", "Clôture Roux", at(10 * MIN), at(10 * MIN));
    const mission = db.prepare(`INSERT INTO engine_runs
      (id,conversation_id,project_id,goal,status,phase,agentic_run_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`);
    mission.run("cout-m-martin", "cout-c1", "cout-p-martin", "Chiffrer la terrasse Martin", "executing", "execute", "cout-ar-fix", at(4 * MIN), at(2 * MIN));
    mission.run("cout-m-roux", "cout-c1", "cout-p-roux", "Chiffrer la clôture Roux", "executing", "execute", null, at(3 * MIN), at(2 * MIN));
    const run = db.prepare(`INSERT INTO agentic_runs
      (id,user_id,conversation_id,goal,model,status,iterations,tool_calls,cost_usd,cost_kind,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    // Exécution puis auto-fix de la mission Martin : 0,12 + 0,03 = 0,15 $ estimés.
    run.run("cout-ar-exec", "bibi", "engine:cout-m-martin", "exécution", "simulation:local", "done", 4, 6, 0.12, "estimated", at(4 * MIN), at(3 * MIN));
    run.run("cout-ar-fix", "bibi", "engine:cout-m-martin", "auto-fix", "simulation:local", "done", 2, 1, 0.03, "estimated", at(3 * MIN), at(2 * MIN));
    run.run("cout-ar-wait", "bibi", "agentic:cout", "Classer les factures", "simulation:local", "needs_confirm", 1, 1, 0.05, "estimated", at(9 * MIN), at(8 * MIN));
    db.prepare(`INSERT INTO workflows (id,user_id,title,goal,dag_json,status,current_step,cost_usd,created_at,started_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run("cout-wf", "bibi", "Relancer les impayés", "Relancer les impayés",
      JSON.stringify([{ tool_id: "fs.write", args: {}, description: "Lister" }]), "running", 0, 0, at(6 * MIN), at(6 * MIN));
  } finally {
    db.close();
  }
}

const text = async (loc) => (await loc.innerText()).replace(/[\u00a0\u202f]/g, " ");
const row = (page, title) => page.locator(".v2h-run", { hasText: title });

describe("interface v2 : coût par tâche", () => {
  it("affiché quand il est mesuré (estimé), absent sinon : accueil, détail, projet, bureau", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: (p) => p.addInitScript(() => { localStorage.setItem("boby.claudeTheme", "light"); localStorage.setItem("boby.claudeSys", "0"); }),
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    try {
      const api = (url) => page.evaluate(async (u) => (await fetch(u, { credentials: "same-origin" })).json(), url);
      const on = await page.evaluate(async () => (await fetch("/api/settings/features", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
      })).json());
      assert.equal(on.ok, true, JSON.stringify(on));

      // Routes existantes : champs additifs, null quand rien n'est mesuré.
      const martin = (await api("/api/engine/runs/cout-m-martin")).run;
      assert.ok(Math.abs(martin.cost_usd - 0.15) < 1e-9, String(martin.cost_usd));
      assert.equal(martin.cost_kind, "estimated");
      const roux = (await api("/api/engine/runs/cout-m-roux")).run;
      assert.deepEqual([roux.cost_usd, roux.cost_kind], [null, null]);
      assert.deepEqual([(await api("/api/workflows/cout-wf")).workflow.cost_kind], [null]);

      await page.reload({ waitUntil: "networkidle" });
      await page.locator(".v2h-runs").waitFor();
      const cost = (title) => text(row(page, title).locator(".v2h-run__cost"));
      await row(page, "Chiffrer la terrasse Martin").locator(".v2h-run__cost", { hasText: "0,15" }).waitFor();
      assert.equal(await cost("Chiffrer la terrasse Martin"), "0,15 $ estimé");
      assert.equal(await cost("Classer les factures"), "0,05 $ estimé");
      assert.equal(await cost("Chiffrer la clôture Roux"), "", "mission sans run chiffré : rien");
      assert.equal(await cost("Relancer les impayés"), "", "workflow à 0 sans nature : rien");

      await row(page, "Chiffrer la terrasse Martin").locator(".v2h-run__main").click();
      const panel = page.getByRole("dialog", { name: "Chiffrer la terrasse Martin" });
      assert.match(await text(panel.locator("p.v2h-muted").first()), / · 0,15 \$ estimé$/);
      await panel.getByRole("button", { name: "Fermer le détail" }).click();
      await row(page, "Relancer les impayés").locator(".v2h-run__main").click();
      const wfPanel = page.getByRole("dialog", { name: "Relancer les impayés" });
      assert.doesNotMatch(await text(wfPanel.locator("p.v2h-muted").first()), /\$/);
      await wfPanel.getByRole("button", { name: "Fermer le détail" }).click();

      const projet = async (name) => {
        const btn = page.locator(".v2h-proj__row", { hasText: name });
        await btn.click();
        const more = page.locator(`[id="${await btn.getAttribute("aria-controls")}"]`);
        await more.getByText(/Dernière mission/).waitFor();
        return text(more);
      };
      assert.match(await projet("Terrasse Martin"), /Dépensé : 0,15 \$ estimé/);
      assert.doesNotMatch(await projet("Clôture Roux"), /Dépensé/);

      // Le bureau : aucune de ces tâches n'a d'IA identifiée (simulation), coût dans le détail.
      const side = page.locator(".v2-side");
      await side.getByRole("button", { name: "Travaux" }).click();
      await side.getByRole("button", { name: "Le bureau" }).click();
      await page.locator(".v2-roster").waitFor();
      await page.locator(".v2-rrow--task", { hasText: "Chiffrer la terrasse Martin" }).click();
      const focus = page.locator(".v2-focus", { hasText: "Coût de la tâche" });
      assert.match(await text(focus), /Coût de la tâche 0,15 \$ \(estimé\)/);
      await page.locator(".v2-rrow--task", { hasText: "Chiffrer la clôture Roux" }).click();
      await page.locator(".v2-focus", { hasText: "Exécuter" }).waitFor();
      assert.equal(await page.locator(".v2-focus", { hasText: "Coût de la tâche" }).count(), 0, "mission sans coût mesuré : rien");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
