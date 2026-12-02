// Carte de décision v3 (1.6), labo : À valider, Accueil, fil (réponse réelle) ; runs agentiques simulés, corps vérifiés.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
before(async () => {
  harness = await startHarness({ port: 8996, fixtureConnector: true });
  const db = new DatabaseSync(harness.dbPath);
  try {
    const at = new Date(Date.now() - 60_000).toISOString();
    db.prepare("INSERT INTO conversations(id,title,mode,created_at,updated_at) VALUES(?,?,?,?,?)").run("dc-conv", "Pose chez M. Garnier", "direct", at, at);
    db.prepare(`INSERT INTO messages (id,conversation_id,role,author_id,author_name,tier,round,content,status,meta,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run("dc-m1", "dc-conv", "user", "user", "Vous", 1, 1, "Planifie la pose chez M. Garnier", "done", "{}", at);
    db.prepare("INSERT INTO approvals(id,kind,ref_id,subject,payload_json,status,created_at) VALUES(?,?,?,?,?,?,?)").run("dc-q", "question", "dc-conv",
      "Quel jour pour la pose ?", JSON.stringify({ conversation_id: "dc-conv", question: "Quel jour pour la pose ?", options: ["Mardi", "Jeudi", "Vendredi"] }), "pending", at);
  } finally { db.close(); }
}, { timeout: 120_000 });
after(async () => harness?.close());

const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }).catch(() => undefined);
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const RUNS = { "dc-a": "Relancer M. Lefèvre pour la facture F-2026-118", "dc-b": "Envoyer le devis Perrin" };
// dc-a : accord avant tout effet (cancellable) ; dc-b : effet déjà parti.
const REPLY = { "dc-a": { cancellable: true, effect_started_at: null }, "dc-b": { cancellable: false, effect_started_at: new Date().toISOString() } };

async function mock(page, sent) {
  await page.route(/\/api\/(day$|day\/fiche\/agentic_run|agentic\/runs\/dc-|tools\/pending)/, async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname);
    const id = Object.keys(RUNS).find((k) => path.includes(k));
    if (path === "/api/day") {
      const day = await route.fetch().then((r) => r.json()).catch(() => null);
      const items = Object.keys(RUNS).filter((k) => !sent.gone.includes(k)).map((k, i) => ({ id: `agentic_run:${k}`, title: RUNS[k], status: "needs_confirm",
        at: ago(5 + i), target: { nav: "agentic-runs" }, agent_ids: [] }));
      return day && json(route, { ...day, to_validate: { items, total: items.length, ready: items.length, to_renew: 0 } });
    }
    if (path === "/api/tools/pending") return json(route, { ok: true, pending: Object.keys(RUNS).map((k) => ({ id: `cf-${k}`, tool_id: "gmail.send",
      risk_level: "high", status: "pending", expires_at: new Date(Date.now() + 3_600_000).toISOString(), action_sha256: k.slice(-1).repeat(64), args_json: "{}" })) });
    const v = (valeur) => ({ valeur });
    if (path.startsWith("/api/day/fiche/")) return json(route, { ok: true, fiche: { type: "agentic_run", id, confirm_id: `cf-${id}`, quoi: v("Envoyer un e-mail"),
      cible: v(null), cout: v(null), reversible: v(null), prepare_par: v("claude"), apercu: v(`{ "objet": "${RUNS[id]}" }`) } });
    if (path.endsWith("/approve") || path.endsWith("/stop")) {
      sent.posts.push([path, req.postDataJSON()]);
      if (path.endsWith("/stop")) return json(route, { ok: true, confirmed: true });
      sent.gone.push(id);
      return json(route, { ok: true, status: "running", run_id: id, ...REPLY[id] });
    }
    return json(route, { ok: true, events: [], run: { id, conversation_id: "dc-conv", goal: RUNS[id], model: "claude", status: "needs_confirm",
      pending_tool_id: "gmail.send", confirm_id: `cf-${id}`, created_at: ago(5) } });
  });
}

const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);

async function openV3(space, size = {}) {
  const sent = { gone: [], posts: [] };
  const { ctx, page } = await harness.newPage({ ...size, beforeGoto: (p) => mock(p, sent) });
  for (const k of ["ui.v2.enabled", "ui.v3.enabled"]) assert.equal((await setFeature(page, k, true)).ok, true, k);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
  if (size.width) await page.getByRole("button", { name: "Ouvrir le menu" }).click();
  await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: space }).click();
  return { ctx, page, sent };
}

/** Entièrement dans la fenêtre, sans défiler. */
const inView = (loc) => loc.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });

/** « Approuvé à 16 h 20 » : l'heure réelle de la décision, à la minute près. */
function assertHour(text, verb) {
  const m = /(Approuvé|Répondu) à (\d{1,2}) h (\d{2})/.exec(text);
  assert.equal(m?.[1], verb, text);
  const now = new Date();
  const diff = Math.abs(now.getHours() * 60 + now.getMinutes() - (Number(m[2]) * 60 + Number(m[3])));
  assert.ok(diff <= 1 || diff >= 1439, text);
}

const card = (page) => page.locator("[data-slot=decision-card]:not([inert] *)"); // pas la carte qui part

// Le labo limite à 240 requêtes par minute et par session ; chaque cas recharge l'application :
// le serveur repart entre deux cas pour que la série tienne, sans rien changer à ce qui est vérifié.
afterEach(async () => { await harness.restartServer(); });

describe("interface v3 : carte de décision", () => {
  it("À valider : 1 clic approuve, repli « Approuvé à … · Annuler » qui appelle l'arrêt ; la suivante se décide par un geste, sans Annuler (effet parti)", async () => {
    const { ctx, page, sent } = await openV3(/^À valider/);
    try {
      await card(page).getByRole("heading", { name: RUNS["dc-a"] }).waitFor();
      await card(page).getByRole("button", { name: /Approuver/ }).click();
      const done = page.locator("[data-slot=decided-line]", { hasText: RUNS["dc-a"] });
      assertHour(await done.innerText(), "Approuvé");
      // La suivante passe devant mais n'a PAS le focus : un second Entrée ne doit pas l'approuver sans lecture (audit D14).
      await card(page).getByRole("heading", { name: RUNS["dc-b"] }).waitFor();
      assert.notEqual(await page.evaluate(() => document.activeElement?.getAttribute("data-slot")), "decision-card");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(500);
      assert.equal(sent.posts.filter(([p]) => p === "/api/agentic/runs/dc-b/approve").length, 0, "Entrée n'approuve pas la suivante");
      await card(page).getByRole("button", { name: /Approuver/ }).click();
      const second = page.locator("[data-slot=decided-line]", { hasText: RUNS["dc-b"] });
      assertHour(await second.innerText(), "Approuvé");
      assert.equal(await second.getByRole("button", { name: "Annuler" }).count(), 0, "effet parti : pas d'Annuler");
      await done.getByRole("button", { name: "Annuler" }).click();
      await done.getByText(/Approuvé puis arrêté à/).waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-slot") === "decided-line"); // le focus revient à la ligne
      assert.deepEqual(sent.posts.map(([p, b]) => [p, b.decision ?? null]), [
        ["/api/agentic/runs/dc-a/approve", "approved"], ["/api/agentic/runs/dc-b/approve", "approved"], ["/api/agentic/runs/dc-a/stop", null]]);
      assert.equal(sent.posts[0][1].action_sha256, "a".repeat(64), "l'accord porte l'empreinte de l'action affichée");
    } finally { await ctx.close(); }
  });

  it("À valider, onglet Actions : la dernière action approuvée garde « Annuler » quand l'onglet se vide", async () => {
    const { ctx, page } = await openV3(/^À valider/);
    try {
      // Onglets en 1.6, contrôle segmenté en 1.7 : même nom.
      await page.getByRole("tab", { name: /^Actions/ }).or(page.getByRole("radio", { name: /^Actions/ })).first().click();
      await page.getByRole("button", { name: new RegExp(RUNS["dc-b"]) }).first().click();
      await card(page).getByRole("heading", { name: RUNS["dc-b"] }).waitFor();
      await card(page).getByRole("button", { name: /^Approuver/ }).click();
      await card(page).getByRole("heading", { name: RUNS["dc-a"] }).waitFor();
      await card(page).getByRole("button", { name: /^Approuver/ }).click();
      const done = page.locator("[data-slot=decided-line]", { hasText: RUNS["dc-a"] });
      await done.getByRole("button", { name: "Annuler" }).waitFor();
    } finally { await ctx.close(); }
  });

  it("Accueil : « Vous attendent » en pile ; Entrée approuve la carte de devant, la suivante passe devant", async () => {
    const { ctx, page, sent } = await openV3("Accueil");
    try {
      const wait = page.locator("[data-slot=waiting]");
      await wait.getByRole("heading", { name: "Vous attendent" }).waitFor();
      assert.equal(await wait.locator("[data-slot=card-stack]").getAttribute("data-stack-count"), "2");
      await card(page).getByRole("heading", { name: RUNS["dc-a"] }).waitFor();
      for (const t of ["dc-b", "dc-a"]) {
        await card(page).getByRole("button", { name: "Suivante" }).click();
        await card(page).getByRole("heading", { name: RUNS[t] }).waitFor();
      }
      // Repliée, l'action ne s'approuve pas : ni le bouton ni Entrée, tant que le détail n'est pas ouvert.
      assert.equal(await card(page).getByRole("button", { name: /^Approuver/ }).isDisabled(), true);
      await card(page).focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      assert.equal(sent.posts.length, 0, "rien ne part sans le détail");
      await card(page).getByRole("button", { name: "Voir le détail" }).click();
      await card(page).getByRole("button", { name: /^Approuver/ }).waitFor(); // détail lu : Entrée peut décider
      await card(page).focus();
      await page.keyboard.press("Enter");
      await card(page).getByRole("heading", { name: RUNS["dc-b"] }).waitFor();
      assertHour(await wait.locator("[data-slot=decided-line]").innerText(), "Approuvé");
      assert.deepEqual(sent.posts.map(([p]) => p), ["/api/agentic/runs/dc-a/approve"]);
    } finally { await ctx.close(); }
  });

  it("fil : la question se décide sur place, 2 répond « Jeudi » (réponse réelle), repli « Répondu à … »", async () => {
    const { ctx, page } = await openV3("Discussions");
    try {
      await page.locator(".bclaude__side").getByText("Pose chez M. Garnier").click();
      await card(page).getByRole("heading", { name: "Quel jour pour la pose ?" }).waitFor();
      await card(page).focus();
      await page.keyboard.press("2");
      const done = page.locator("[data-slot=thread-decisions] [data-slot=decided-line]");
      assertHour(await done.innerText(), "Répondu");
      const q = await page.evaluate(async () => (await fetch("/api/questions?status=pending", { credentials: "same-origin" })).json());
      assert.equal(q.questions.some((x) => x.id === "dc-q"), false, "la question n'est plus en attente");
      await page.getByText("Jeudi", { exact: true }).first().waitFor();
    } finally { await ctx.close(); }
  });

  it("téléphone 390 px, Accueil : « Approuver » à l'écran sans défiler ; après décision, la ligne repliée aussi", async () => {
    const { ctx, page } = await openV3("Accueil", { width: 390, height: 844 });
    try {
      await card(page).getByRole("heading", { name: RUNS["dc-a"] }).waitFor();
      await card(page).getByRole("button", { name: "Voir le détail" }).click();
      const go = card(page).getByRole("button", { name: /^Approuver/ });
      await go.waitFor();
      assert.equal(await inView(go), true, "Approuver visible sans défiler");
      await go.click();
      const line = page.locator("[data-slot=decided-line]").first();
      await line.waitFor();
      assert.equal(await inView(line), true, "ligne repliée visible");
    } finally { await ctx.close(); }
  });
});
