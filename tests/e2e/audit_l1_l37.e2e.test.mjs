// L37 : vraies discussions et vrais ordres en SQLite jetable ; génération fournisseur simulée.
import { strict as assert } from "node:assert";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, it } from "node:test";
import { startHarness } from "./harness.mjs";

let harness, db;
const uiBuildCache = {};
beforeEach(async () => {
  harness = await startHarness({ port: 9101, uiBuildCache });
  db = new DatabaseSync(harness.dbPath);
  for (const id of ["a", "b"]) db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run(id, `Discussion ${id.toUpperCase()}`, "direct", new Date().toISOString(), new Date().toISOString());
}, { timeout: 120_000 });
afterEach(async () => { db?.close(); await harness?.close(); });
const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
const plan = { project_name: "Chantier A", project_path: "/tmp/chantier-a", goal: "Plan propre à la discussion A", executor: "codex",
  tasks: ["Préparer le devis A"], constraints: [], files_to_create: [], files_to_modify: [], acceptance_criteria: ["Devis relu"], risk_level: "low", requires_human_approval: true };
const captures = process.env.BOBY_AUDIT_CAPTURES;

async function open(width = 1440, height = 900, theme = "light") {
  const state = { calls: 0, delay: null, runs: [], socket: null };
  const { ctx, page } = await harness.newPage({ width, height, beforeGoto: async (p) => {
    await p.routeWebSocket(/\/ws$/, (ws) => { state.socket = ws; });
    await p.addInitScript((t) => localStorage.setItem("boby.claudeTheme", t), theme);
    await p.route("**/api/settings", async (r) => json(r, { ...await (await r.fetch()).json(), allowedRoots: ["/tmp/chantier-a"] }));
    await p.route("**/api/workorder", async (r) => {
      state.calls++;
      const id = `wo-a-${state.calls}`;
      const cid = r.request().postDataJSON().conversationId;
      if (state.delay) await state.delay;
      db.prepare("INSERT INTO work_orders(id,conversation_id,payload,status,created_at) VALUES(?,?,?,?,?)")
        .run(id, cid, JSON.stringify(plan), "draft", new Date().toISOString());
      const generator = { id: "codex", name: "Codex" };
      db.prepare("INSERT INTO messages(id,conversation_id,role,author_id,author_name,content,status,meta,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(`msg-${id}`, cid, "system", "system", "Work order", "Plan généré par Codex", "done", JSON.stringify({ workOrderId: id, generator }), new Date().toISOString());
      return json(r, { ok: true, row: { id, status: "draft", conversation_id: cid }, workOrder: plan, generator });
    });
    await p.route("**/api/executor/run", (r) => { state.runs.push(r.request().postDataJSON()); return json(r, { ok: false, error: "Exécution arrêtée à la frontière de test" }, 409); });
  } });
  for (const key of ["ui.v2.enabled", "ui.v3.enabled", "ui.expert.enabled"]) {
    assert.equal((await page.request.post(`${harness.baseUrl}/api/settings/features`, { data: { key, value: true } })).status(), 200);
  }
  await page.reload({ waitUntil: "networkidle" });
  const menu = async () => { if (width === 390) await page.getByRole("button", { name: "Ouvrir le menu" }).click(); };
  const select = async (id) => {
    await menu();
    const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/conversations/${id}`);
    await page.locator(".bclaude__side").getByText(`Discussion ${id.toUpperCase()}`, { exact: true }).click();
    await loaded;
  };
  const panel = page.getByRole("region", { name: "Ordres de travail" });
  const orders = async () => {
    await menu();
    await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Travaux" }).click();
    await page.getByRole("button", { name: "Ordres de travail", exact: true }).click();
    await panel.waitFor();
  };
  const generate = async () => {
    await panel.getByRole("textbox").first().fill(plan.project_path);
    await panel.getByRole("button", { name: "Générer l'ordre de travail", exact: true }).click();
  };
  return { ctx, page, state, select, orders, panel, generate };
}

for (const [theme, width, height, status] of [["light", 1440, 900, "approved"], ["dark", 1440, 900, "rejected"], ["light", 390, 844, "draft"], ["dark", 390, 844, "consumed"]]) {
  it(`A → B → A et rechargement, ${theme} ${width} ${status}`, async () => {
    const { ctx, page, state, select, orders, panel, generate } = await open(width, height, theme);
    const failures = [];
    const check = (fn) => { try { fn(); } catch (error) { failures.push(error.message); } };
    const shot = async (step) => {
      if (!captures) return;
      mkdirSync(captures, { recursive: true });
      const order = panel.locator(".wo-display");
      if (await order.count()) await order.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(captures, `${theme}-${width}-${step}.png`) });
    };
    try {
      await select("a"); await orders(); await generate();
      await panel.getByText(plan.goal, { exact: false }).waitFor();
      db.prepare("UPDATE work_orders SET status = ? WHERE id = ?").run(status, "wo-a-1");
      await select("b"); await orders();
      await page.waitForTimeout(150);
      await shot("discussion-b");
      check(() => assert.equal(state.calls, 1));
      check(() => assert.equal(db.prepare("SELECT conversation_id FROM work_orders WHERE id = ?").get("wo-a-1").conversation_id, "a"));
      const leaked = await panel.getByText(plan.goal, { exact: false }).count();
      check(() => assert.equal(leaked, 0, "le plan A ne se présente pas dans B"));
      for (const reload of [false, true]) {
        if (reload) await page.reload({ waitUntil: "networkidle" });
        else await select("a");
        await orders(); await page.waitForTimeout(150);
        if (reload) await shot("retour-a");
        const goalCount = await panel.getByText(plan.goal, { exact: false }).count();
        const statusText = await panel.locator(".wo-display .wo-status").first().textContent({ timeout: 1000 }).catch(() => null);
        check(() => assert.equal(goalCount, 1, "le plan est relu sans génération"));
        assert.ok(await panel.getByText("Générateur du plan : Codex", { exact: true }).isVisible());
        check(() => assert.equal(statusText, status, "le statut est celui du serveur"));
        check(() => assert.equal(state.calls, 1, "aucun appel de génération supplémentaire"));
      }
      if (status === "approved" && failures.length === 0) {
        await panel.getByRole("button", { name: /Lancer Codex/ }).click();
        await panel.getByRole("alert").filter({ hasText: "Exécution arrêtée à la frontière de test" }).waitFor();
        assert.deepEqual(state.runs, [{ workOrderId: "wo-a-1" }]);
        assert.match(await panel.locator(".execution-section").innerText(), /\/tmp\/chantier-a/);
      }
      if (failures.length === 0 && status !== "approved") {
        assert.equal(await panel.locator(".execution-section").count(), 0);
        assert.equal(await panel.getByRole("button", { name: "Approuver", exact: true }).isEnabled(), status === "draft");
      }
      assert.deepEqual(failures, []);
    } finally { await ctx.close(); }
  });
}

it("une génération tardive de A ne remplace jamais B", async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  let release;
  try {
    await select("a"); await orders();
    state.delay = new Promise((resolve) => { release = resolve; });
    const started = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/workorder");
    await generate(); await started;
    await select("b"); await orders();
    const completed = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/workorder");
    release(); await completed; await page.waitForTimeout(150);
    assert.equal(await panel.getByText(plan.goal, { exact: false }).count(), 0);
    await select("a"); await orders();
    await panel.getByText(plan.goal, { exact: false }).waitFor();
    assert.equal(state.calls, 1);
  } finally { release?.(); await ctx.close(); }
});

it("lecture serveur isolée : session, conversation, ordre le plus récent, validation", async () => {
  const { ctx, page } = await harness.newPage();
  const read = (id) => page.request.get(`${harness.baseUrl}/api/conversations/${encodeURIComponent(id)}/workorder`);
  try {
    assert.equal((await fetch(`${harness.baseUrl}/api/conversations/a/workorder`)).status, 401);
    assert.equal((await read("absente")).status(), 404);
    assert.equal((await read("a' OR 1=1--")).status(), 404);
    assert.deepEqual(await (await read("b")).json(), { ok: true });
    for (const id of ["ancien", "recent"]) db.prepare("INSERT INTO work_orders(id,conversation_id,payload,status,created_at) VALUES(?,?,?,?,?)")
      .run(id, "a", JSON.stringify(plan), "approved", "2026-10-17T00:00:00.000Z");
    const result = await (await read("a")).json();
    assert.equal(result.row.id, "recent");
    assert.equal(result.row.conversation_id, "a");
    assert.equal(result.row.status, "approved");
    assert.deepEqual(result.workOrder, plan);
    assert.deepEqual(await (await read("b")).json(), { ok: true });
    db.prepare("UPDATE work_orders SET payload = ? WHERE id = ?").run("{}", "recent");
    assert.equal((await read("a")).status(), 422);
    db.prepare("UPDATE work_orders SET payload = ? WHERE id = ?").run("{invalide", "recent");
    assert.equal((await read("a")).status(), 500);
  } finally { await ctx.close(); }
});

it("une décision tardive de A ne décide pas B ; le retour relit son résultat", async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  let release;
  try {
    await select("a"); await orders(); await generate();
    await panel.getByText(plan.goal, { exact: false }).waitFor();
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/workorder/*/decision", async (r) => { await held; return r.continue(); });
    const sent = page.waitForRequest((r) => r.url().endsWith("/decision"));
    await panel.getByRole("button", { name: "Approuver", exact: true }).click(); await sent;
    await select("b"); await orders();
    const completed = page.waitForResponse((r) => r.url().endsWith("/decision"));
    release(); await completed; await page.waitForTimeout(150);
    assert.equal(await panel.locator(".wo-display, .execution-section").count(), 0);
    assert.equal(db.prepare("SELECT status FROM work_orders WHERE id = ?").get("wo-a-1").status, "approved");
    await select("a"); await orders();
    await panel.locator(".execution-section").waitFor();
    assert.equal(state.calls, 1);
  } finally { release?.(); await ctx.close(); }
});

it("lecture tardive ou refusée : aucun plan d'une autre discussion", async () => {
  const { ctx, page, select, orders, panel, generate } = await open();
  let release;
  try {
    await select("a"); await orders(); await generate();
    await panel.getByText(plan.goal, { exact: false }).waitFor();
    await select("b"); await orders();
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/conversations/a/workorder", async (r) => {
      const response = await r.fetch(); await held; return r.fulfill({ response });
    });
    const sent = page.waitForRequest((r) => r.url().endsWith("/a/workorder"));
    await select("a"); await sent;
    await select("b"); await orders();
    const completed = page.waitForResponse((r) => r.url().endsWith("/a/workorder"));
    release(); await completed; await page.waitForTimeout(150);
    assert.equal(await panel.locator(".wo-display").count(), 0);
    await page.unroute("**/api/conversations/a/workorder");
    await page.route("**/api/conversations/a/workorder", (r) => json(r, { ok: false, error: "Lecture refusée" }, 500));
    await select("a"); await orders();
    await panel.getByText(/Lecture du plan impossible : Lecture refusée/).waitFor();
    assert.equal(await panel.locator(".wo-display, .execution-section").count(), 0);
  } finally { release?.(); await ctx.close(); }
});

it("les événements tardifs d’exécution A ne peuplent pas B", async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  try {
    await select("a"); await orders(); await generate();
    await panel.getByText(plan.goal, { exact: false }).waitFor();
    await select("b"); await orders(); await generate();
    await panel.getByText(plan.goal, { exact: false }).waitFor();
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".wo-display .wo-status")?.textContent === "approved");
    state.socket.send(JSON.stringify({ type: "executor.log", workOrderId: "wo-a-1", runId: "run-a", stream: "stdout", line: "Journal confidentiel A" }));
    state.socket.send(JSON.stringify({ type: "executor.status", workOrderId: "wo-a-1", runId: "run-a", status: "done", exitCode: 0 }));
    await page.waitForTimeout(150);
    assert.equal(await panel.getByText("Journal confidentiel A", { exact: false }).count(), 0);
    state.socket.send(JSON.stringify({ type: "executor.log", workOrderId: "wo-a-2", runId: "run-b", stream: "stdout", line: "Journal courant B" }));
    await panel.getByText("Journal courant B", { exact: false }).waitFor();
  } finally { await ctx.close(); }
});
it("la génération attend aussi la réponse de lancement", async () => {
  const { ctx, page, select, orders, panel, generate } = await open();
  let release;
  try {
    await select("a"); await orders(); await generate();
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    const pending = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/executor/run", async (r) => { await pending; await json(r, { ok: false, error: "Lancement refusé de test" }, 409); });
    await panel.getByRole("button", { name: /^Lancer Codex/ }).click();
    assert.equal(await panel.getByRole("button", { name: "Générer l'ordre de travail", exact: true }).isDisabled(), true);
    release();
    await panel.getByText("Lancement refusé de test", { exact: false }).waitFor();
    await generate();
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    assert.equal(await panel.getByRole("button", { name: /^Lancer Codex/ }).isEnabled(), true);
  } finally { release?.(); await ctx.close(); }
});
for (const replacement of ["aucun", "prêt", "en cours"]) it(`retour à A avant confirmation : nouveau plan ${replacement}`, async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  let release, finishGeneration;
  try {
    await select("a"); await orders(); await generate();
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/api/workorder/*/decision", async (r) => { await held; await r.continue(); });
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    await select("b"); await orders(); await select("a"); await orders();
    await panel.getByRole("button", { name: "Approuver", exact: true }).waitFor();
    if (replacement !== "aucun") {
      if (replacement === "en cours") state.delay = new Promise((resolve) => { finishGeneration = resolve; });
      await generate();
      if (replacement === "prêt") await panel.getByRole("button", { name: "Approuver", exact: true }).waitFor();
    }
    const confirmed = page.waitForResponse((r) => r.url().endsWith("/decision"));
    release(); await confirmed;
    if (replacement === "aucun") {
      await page.waitForFunction(() => document.querySelector(".wo-display .wo-status")?.textContent === "approved", null, { timeout: 3000 });
    } else {
      finishGeneration?.();
      await panel.getByRole("button", { name: "Approuver", exact: true }).waitFor();
      assert.equal(await panel.locator(".wo-display .wo-status").first().textContent(), "draft");
    }
    assert.equal(state.calls, replacement === "aucun" ? 1 : 2);
  } finally { release?.(); finishGeneration?.(); await ctx.close(); }
});
it("une décision confirmée reste visible si le réessai concurrent reçoit 409", async () => {
  const { ctx, page, select, orders, panel, generate } = await open();
  let approve, reject;
  try {
    await select("a"); await orders(); await generate();
    const first = new Promise((r) => { approve = r; }), second = new Promise((r) => { reject = r; });
    await page.route("**/api/workorder/*/decision", async (r) => { await (r.request().postDataJSON().decision === "approved" ? first : second); await r.continue(); });
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    await select("b"); await select("a"); await orders();
    await panel.getByRole("button", { name: "Rejeter", exact: true }).click();
    approve();
    await page.waitForFunction(() => document.querySelector(".wo-display .wo-status")?.textContent === "approved", null, { timeout: 3000 });
    reject();
    await panel.getByRole("alert").waitFor();
    assert.equal(await panel.locator(".wo-display .wo-status").first().textContent(), "approved");
  } finally { approve?.(); reject?.(); await ctx.close(); }
});
for (const mutation of ["decision", "generation"]) for (const lateRead of [false, true]) it(`retour A : ${mutation}, lecture périmée ${lateRead ? "tardive" : "terminée"}`, async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  let releaseMutation, releaseRead;
  try {
    await select("a"); await orders();
    const heldMutation = new Promise((r) => { releaseMutation = r; });
    if (mutation === "generation") { state.delay = heldMutation; await generate(); }
    else {
      await generate();
      await page.route("**/api/workorder/*/decision", async (r) => { await heldMutation; await r.continue(); });
      await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    }
    await select("b"); await orders();
    const heldRead = new Promise((r) => { releaseRead = r; });
    let reads = 0, readStarted;
    const captured = new Promise((r) => { readStarted = r; });
    await page.route("**/api/conversations/a/workorder", async (r) => {
      const response = await r.fetch();
      if (++reads === 1) { readStarted(); if (lateRead) await heldRead; }
      await r.fulfill({ response });
    });
    await select("a"); await orders(); await captured;
    if (!lateRead) await page.waitForTimeout(100);
    const completed = page.waitForResponse((r) => new URL(r.url()).pathname === (mutation === "generation" ? "/api/workorder" : "/api/workorder/wo-a-1/decision"));
    releaseMutation(); await completed; releaseRead();
    await page.waitForFunction((status) => document.querySelector(".wo-display .wo-status")?.textContent === status, mutation === "generation" ? "draft" : "approved", { timeout: 3000 });
    assert.equal(state.calls, 1, "aucune génération supplémentaire pour réconcilier");
  } finally { releaseMutation?.(); releaseRead?.(); await ctx.close(); }
});

it("retour A silencieux restaure le run, ses journaux et son arrêt", async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  const cancelled = [];
  try {
    await page.route("**/api/executor/run", r => json(r, { ok: true, run: { id: "run-a" } }));
    await page.route("**/api/executor/cancel", r => { cancelled.push(r.request().postDataJSON().runId); return json(r, { ok: true }); });
    await select("a"); await orders(); await generate();
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    await panel.getByRole("button", { name: /Lancer/ }).click();
    state.socket.send(JSON.stringify({ type: "executor.log", workOrderId: "wo-a-1", runId: "run-a", stream: "stdout", line: "Travail A en cours" }));
    await panel.getByText("Travail A en cours", { exact: false }).waitFor();
    await select("b"); await orders();
    assert.equal(await panel.getByText("Travail A en cours", { exact: false }).count(), 0);
    await select("a"); await orders();
    await panel.getByText("Travail A en cours", { exact: false }).waitFor({ timeout: 3000 });
    await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
    assert.deepEqual(cancelled, ["run-a"]);
    assert.equal(state.calls, 1);
  } finally { await ctx.close(); }
});

it("le lancement confirmé hors écran reste arrêtable puis reçoit son statut hors écran", async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const cancelled = [];
  try {
    await page.route("**/api/executor/run", async r => { await delayed; return json(r, { ok: true, run: { id: "run-a" } }); });
    await page.route("**/api/executor/cancel", r => { cancelled.push(r.request().postDataJSON().runId); return json(r, { ok: true }); });
    await select("a"); await orders(); await generate();
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    await panel.getByRole("button", { name: /Lancer/ }).click();
    await select("b"); await orders();
    const launched = page.waitForResponse("**/api/executor/run"); release(); await launched;
    assert.equal(await panel.getByRole("button", { name: "Arrêter", exact: true }).count(), 0);
    await select("a"); await orders();
    await panel.getByRole("button", { name: "Arrêter", exact: true }).click();
    assert.deepEqual(cancelled, ["run-a"]);
    await select("b"); await orders();
    state.socket.send(JSON.stringify({ type: "executor.log", workOrderId: "wo-a-1", runId: "run-a", stream: "stdout", line: "Fin du travail A" }));
    state.socket.send(JSON.stringify({ type: "executor.status", workOrderId: "wo-a-1", runId: "run-a", status: "done", exitCode: 0 }));
    await select("a"); await orders();
    await panel.getByText("Fin du travail A", { exact: false }).waitFor();
    await panel.getByText("done", { exact: true }).waitFor();
    assert.equal(await panel.getByRole("button", { name: "Arrêter", exact: true }).count(), 0);
    assert.equal(state.calls, 1);
  } finally { release(); await ctx.close(); }
});

for (const [failure, confirmed, away] of [["abort", false, true], ["abort", true, true], ["500", false, true], ["500", true, true], ["500", true, false]]) it(`lancement interrompu ${failure}, hors écran ${away}, run confirmé ${confirmed}`, async () => {
  const { ctx, page, state, select, orders, panel, generate } = await open();
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  try {
    await page.route("**/api/executor/run", async r => { await delayed; if (failure === "abort") await r.abort("failed"); else await json(r, { ok: false, error: "Réponse perdue" }, 500); });
    await select("a"); await orders(); await generate();
    await panel.getByRole("button", { name: "Approuver", exact: true }).click();
    await panel.getByRole("button", { name: /Lancer/ }).click();
    if (confirmed) {
      state.socket.send(JSON.stringify({ type: "executor.status", workOrderId: "wo-a-1", runId: "run-a", status: "running" }));
      await panel.getByText("running", { exact: true }).waitFor();
    }
    if (away) { await select("b"); await orders(); }
    const failed = failure === "abort" ? page.waitForEvent("requestfailed", r => r.url().endsWith("/api/executor/run")) : page.waitForResponse("**/api/executor/run");
    release(); await failed;
    if (away) { await select("a"); await orders(); }
    await page.waitForFunction(() => document.querySelector(".wo-display .wo-status")?.textContent === "approved");
    assert.equal(await panel.getByRole("button", { name: "Arrêter", exact: true }).count(), confirmed ? 1 : 0);
  } finally { release(); await ctx.close(); }
});
