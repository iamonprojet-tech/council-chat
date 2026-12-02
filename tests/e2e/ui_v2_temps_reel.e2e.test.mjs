// Interface v2, temps réel contre le vrai serveur de labo : un workflow annulé
// côté serveur (route existante, rien de simulé) quitte l'Accueil, Le bureau et
// À valider, et le compteur de la barre latérale baisse, sur l'événement
// WebSocket, bien avant la relecture périodique (30 s, 60 s pour À valider).

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const ahead = (ms) => new Date(Date.now() + ms).toISOString();
const WORKFLOWS = [
  ["rt-home", "Relire le contrat Martin"],
  ["rt-bureau", "Préparer la tournée de jeudi"],
  ["rt-inbox", "Archiver les relevés d’octobre"],
];
/** Bien en deçà de la plus courte relecture périodique (30 s). */
const LIVE_MS = 6_000;

before(async () => {
  harness = await startHarness({ v3: false, port: 8907, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath);
  try {
    const wf = db.prepare(`INSERT INTO workflows
      (id,user_id,title,goal,dag_json,status,current_step,test_mode,cost_usd,created_at,payload_sha256,expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const [id, title] of WORKFLOWS) {
      wf.run(id, "bibi", title, title, JSON.stringify([{ index: 0, tool_id: "fs.write", args: {}, depends_on: [], description: "Écrire" }]),
        "pending_approval", 0, 1, 0, ago(10 * 60_000), "h", ahead(6 * 3_600_000));
    }
  } finally {
    db.close();
  }
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

/** Attend une trame WebSocket reçue par la page. */
async function waitFrame(frames, match) {
  const end = Date.now() + LIVE_MS;
  while (!frames.some(match)) {
    assert.ok(Date.now() < end, "trame attendue non reçue");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const post = (page, url) => page.evaluate(async (u) => (await fetch(u, { method: "POST", credentials: "same-origin" })).json(), url);

/** Annule côté serveur et mesure le temps jusqu'à la disparition de `gone` (et l'arrivée de la trame). */
async function cancelAndWait(page, frames, id, gone) {
  const t0 = Date.now();
  const stopped = await post(page, `/api/workflows/${id}/cancel`);
  assert.deepEqual([stopped.ok, stopped.status], [true, "cancelled"]);
  await gone.waitFor({ state: "detached", timeout: LIVE_MS });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < LIVE_MS, `${id} : ${elapsed} ms`);
  await waitFrame(frames, (f) => f.type === "workflow.update" && f.workflowId === id && f.status === "cancelled");
  await waitFrame(frames, (f) => f.type === "to_validate.changed");
}

describe("interface v2, temps réel", () => {
  it("annulation serveur : Accueil, Le bureau, À valider et le compteur suivent sans attendre la relecture", async () => {
    const frames = [];
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (p) => {
        p.on("websocket", (ws) => ws.on("framereceived", (f) => {
          try { frames.push(JSON.parse(String(f.payload))); } catch { /* trame illisible */ }
        }));
      },
    });
    try {
      const r = await page.evaluate(async () => (await fetch("/api/settings/features", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "ui.v2.enabled", value: true }),
      })).json());
      assert.equal(r.ok, true, JSON.stringify(r));
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".bclaude--v2 .v2-tbar");
      const side = page.locator(".v2-side");
      const count = side.locator(".v2-count");

      // Accueil : la proposition est listée parmi les tâches, le compteur en compte trois.
      const home = page.locator(".v2h-run", { hasText: WORKFLOWS[0][1] });
      await home.waitFor();
      await count.filter({ hasText: "3" }).waitFor();

      // Routine exécutée côté serveur : l'Accueil relit ses routines sur l'événement.
      const send = (url, body) => page.evaluate(async ([u, b]) => (await fetch(u, {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(b),
      })).json(), [url, body]);
      assert.equal((await send("/api/routines/enabled", { enabled: true })).ok, true);
      const created = await send("/api/routines", {
        name: "Point du soir", cron: "0 18 * * *", tz: "Europe/Paris", action: { kind: "notify", text: "Bonsoir" }, deliver: { telegram: false, push: false }, enabled: false,
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      const reread = page.waitForRequest((q) => new URL(q.url()).pathname === "/api/routines" && q.method() === "GET", { timeout: LIVE_MS });
      frames.length = 0;
      assert.equal((await send(`/api/routines/${created.routine.id}/run`, {})).ok, true);
      await reread;
      // Trames et réponse HTTP arrivent par des connexions distinctes : on attend la trame de fin.
      await waitFrame(frames, (f) => f.type === "routine.run" && f.status === "ok");
      assert.deepEqual(frames.filter((f) => f.type === "routine.run").map((f) => f.status), ["running", "ok"]);

      frames.length = 0;
      await cancelAndWait(page, frames, "rt-home", home);
      await count.filter({ hasText: "2" }).waitFor({ timeout: LIVE_MS });

      // Le bureau.
      await side.getByRole("button", { name: "Travaux" }).click();
      await side.getByRole("button", { name: "Le bureau" }).click();
      const desk = page.locator(".v2-rrow--task", { hasText: WORKFLOWS[1][1] });
      await desk.waitFor();
      frames.length = 0;
      await cancelAndWait(page, frames, "rt-bureau", desk);
      await count.filter({ hasText: "1" }).waitFor({ timeout: LIVE_MS });

      // À valider.
      await side.getByRole("button", { name: /^À valider/ }).click();
      const inbox = page.locator(".v2av-row", { hasText: WORKFLOWS[2][1] });
      await inbox.waitFor();
      frames.length = 0;
      await cancelAndWait(page, frames, "rt-inbox", inbox);
      await count.waitFor({ state: "detached", timeout: LIVE_MS });
    } finally {
      await ctx.close();
    }
  });
});
