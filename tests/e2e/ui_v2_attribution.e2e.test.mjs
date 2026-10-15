// Interface v2 : attribution réelle (`agent_ids`) dans l'Accueil et Le bureau,
// contre le vrai serveur de labo. Données semées en base : une mission menée par
// Codex et Gemini, un run agentique de Claude, un workflow sans IA enregistrée.
// Seuls les connecteurs sont simulés (labo sans fournisseur).

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goBureau, json, row } from "./ui_v2_bureau_lab.mjs";

let harness;
const at = (offsetMs) => new Date(Date.now() - offsetMs).toISOString();

before(async () => {
  harness = await startHarness({ port: 8943, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath, { timeout: 5_000 });
  try {
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("attr-c1", "Atelier", "direct", at(600_000), at(600_000));
    db.prepare(`INSERT INTO engine_runs (id,conversation_id,goal,status,phase,created_at,updated_at,agent_ids_json) VALUES(?,?,?,?,?,?,?,?)`)
      .run("attr-m1", "attr-c1", "Chiffrer la cuisine Garnier", "executing", "execute", at(240_000), at(5_000), '["codex","gemini"]');
    db.prepare(`INSERT INTO agentic_runs (id,user_id,conversation_id,goal,model,status,iterations,tool_calls,created_at,updated_at,agent_ids_json)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run("attr-ar1", "bibi", "agentic:attr", "Rédiger le devis Perrin", "opus", "running", 2, 3, at(120_000), at(5_000), '["claude"]');
    // Ancien enregistrement : aucune IA, même si son titre ou son modèle en évoquerait une.
    db.prepare(`INSERT INTO workflows (id,user_id,title,goal,dag_json,status,current_step,cost_usd,created_at,started_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run("attr-wf1", "bibi", "Veille des prix du chêne", "Veille", "[]", "running", 0, 0, at(180_000), at(170_000));
  } finally {
    db.close();
  }
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const healthy = { ok: true, detail: "", available: true, authenticated: true, inference_tested: true, failed: false };
const connector = (id, displayName) => ({
  id, displayName, tier: 1, kind: "cli", experimental: false, requiresManualLogin: false, supportsGroupDebate: true,
  supportsStreaming: true, enabled: true, request_ready: true, health: healthy,
});

async function open() {
  const opened = await harness.newPage({
    beforeGoto: (p) => p.route(/\/api\/connectors(?:\?|$)/, (r) => json(r, { connectors: [connector("claude", "Claude"), connector("codex", "Codex"), connector("gemini", "Gemini")] })),
  });
  const r = await opened.page.evaluate(async () => (await fetch("/api/settings/features", {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
  })).json());
  assert.equal(r.ok, true, JSON.stringify(r));
  await opened.page.reload({ waitUntil: "networkidle" });
  return opened;
}

describe("interface v2 : attribution réelle des travaux", () => {
  it("Accueil : avatars des IA enregistrées, sinon « sans IA identifiée » ; Bureau : chaque travail chez ses IA", async () => {
    const { ctx, page } = await open();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    try {
      const task = (title) => page.locator(".v2h-run", { hasText: title });
      const faces = (title) => task(title).locator(".v2h-av .v2-av").evaluateAll((els) => els.map((e) => e.getAttribute("title")));
      await task("Chiffrer la cuisine Garnier").waitFor();
      assert.deepEqual(await faces("Chiffrer la cuisine Garnier"), ["Codex", "Gemini"]);
      assert.doesNotMatch(await task("Chiffrer la cuisine Garnier").textContent(), /sans IA identifiée/);
      assert.deepEqual(await faces("Rédiger le devis Perrin"), ["Claude"]);
      assert.deepEqual(await faces("Veille des prix du chêne"), []);
      assert.match(await task("Veille des prix du chêne").textContent(), /Workflow · sans IA identifiée/);

      await goBureau(page, 1440);
      await row(page, "codex").and(page.locator(".v2-rrow--working")).waitFor();
      for (const key of ["codex", "gemini"]) assert.match(await row(page, key).innerText(), /Chiffrer la cuisine Garnier/, key);
      assert.match(await row(page, "claude").innerText(), /Rédiger le devis Perrin/);
      const group = page.locator(".v2-roster__group", { has: page.getByRole("heading", { name: "Sans IA identifiée" }) });
      assert.equal(await group.locator(".v2-rrow--task", { hasText: "Veille des prix du chêne" }).count(), 1);
      assert.equal(await group.locator(".v2-rrow--task", { hasText: "Chiffrer la cuisine Garnier" }).count(), 0, "travail attribué : pas dans le groupe");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
