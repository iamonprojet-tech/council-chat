import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { mkdirSync, renameSync, existsSync } from "node:fs";
import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let h;
before(async () => { h = await startHarness({ port: 19571, fixtureConnector: true }); });
after(async () => { if (h) await h.close(); });
async function openPage(t, options) {
  const result = await h.newPage(options);
  t.after(() => result.ctx.close());
  result.page.setDefaultTimeout(7000);
  return result;
}
const send = (page) => page.getByRole("button", { name: "Envoyer", exact: true }).click();
const box = (page) => page.locator(".bclaude__dock textarea").first();
async function chat(page, text) {
  await page.getByRole("button", { name: "Nouvelle demande", exact: true })
    .filter({ has: page.locator("kbd") }).click();
  await box(page).fill(text);
  await send(page);
  await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).first().waitFor();
}
test("assistants : arbitrer le rôle conserve le carnet modifié dans l’autre fenêtre", async t => {
  const { page: a } = await openPage(t);
  const { page: b } = await openPage(t);
  const data = { name: "Fiche conflit", role: "Rôle initial", connectorId: "claude" };
  const id = (await (await a.request.post(h.baseUrl + "/api/assistants", { data })).json()).assistant.id;
  const card = (p) => p.getByRole("region", { name: "Assistant Fiche conflit", exact: true });
  const clickSave = async (p, label) => {
    const saved = p.waitForResponse(r => r.url().endsWith("/api/assistants/" + id) && r.request().method() === "PATCH");
    await card(p).getByRole("button", {name: label, exact: true}).click();
    return (await saved).status();
  };
  await Promise.all([goTo(a, "Assistants"), goTo(b, "Assistants")]);
  await card(a).getByLabel("Son rôle").fill("Version A");
  await card(b).getByLabel("Son rôle").fill("Version B");
  await card(b).getByLabel(/Son carnet/).fill("Note B");
  assert.equal(await clickSave(b, "Enregistrer"), 200);
  assert.equal(await clickSave(a, "Enregistrer"), 409);
  await card(a).getByLabel("Son rôle : garder ma saisie").check({timeout:3000});
  assert.equal(await clickSave(a, "Enregistrer la résolution"), 200);
  assert.equal(await card(a).getByLabel(/Son carnet/).inputValue(), "Note B");
  await b.reload();
  await goTo(b, "Assistants");
  await card(b).getByLabel("Son rôle").waitFor();
  assert.equal(await card(b).getByLabel("Son rôle").inputValue(), "Version A");
  assert.equal(await card(b).getByLabel(/Son carnet/).inputValue(), "Note B");

  // Deux conflits indépendants : retenir le rôle du serveur et son propre carnet.
  await card(a).getByLabel("Son rôle").fill("Nouveau rôle A");
  await card(a).getByLabel(/Son carnet/).fill("Nouveau carnet A");
  await card(b).getByLabel("Son rôle").fill("Nouveau rôle B");
  await card(b).getByLabel(/Son carnet/).fill("Nouveau carnet B");
  assert.equal(await clickSave(b, "Enregistrer"), 200);
  assert.equal(await clickSave(a, "Enregistrer"), 409);
  const resolve = card(a).getByRole("button", {name:"Enregistrer la résolution"});
  assert.equal(await resolve.isDisabled(), true);
  await card(a).getByLabel("Son rôle : prendre la version enregistrée").check();
  assert.equal(await resolve.isDisabled(), true);
  await card(a).getByLabel("Son carnet : garder ma saisie").check();
  assert.equal(await clickSave(a, "Enregistrer la résolution"), 200);
  const saved = (await (await a.request.get(h.baseUrl + "/api/assistants")).json()).assistants.find(row => row.id === id);
  assert.deepEqual([saved.role, saved.notes], ["Nouveau rôle B", "Nouveau carnet A"]);
});

test("dossier : garde le chemin refusé, accepte sa correction et propose le fichier local", async t => {
  const { page } = await openPage(t);
  await chat(page, "Joindre les documents de recette");
  await page.getByRole("button",{name:/^Joindre un dossier/}).click();
  const dialog = page.getByRole("dialog");
  const field = dialog.getByRole("textbox");
  await field.fill("/exemple-inexistant-fiche");
  const submit = dialog.getByRole("button", {name:"Joindre",exact:true});
  await submit.click();
  await dialog.getByRole("alert").waitFor({timeout:2500});
  assert.equal(await field.inputValue(), "/exemple-inexistant-fiche");
  const folder = join(dirname(h.dbPath), "projects", "dossier-édition");
  mkdirSync(folder, {recursive:true});
  await field.fill(folder); await submit.click();
  await dialog.waitFor({state:"hidden",timeout:3500});
  await page.getByRole("button", {name:"Retirer le dossier dossier-édition"}).waitFor();
  await page.getByRole("button",{name:/^Joindre un dossier/}).click();
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", {name:"Choisir un fichier sur cet ordinateur"}).click();
  const upload = page.waitForResponse(r => r.url().endsWith("/files") && r.request().method() === "POST");
  await (await chooser).setFiles({name:"preuve.txt",mimeType:"text/plain",buffer:Buffer.from("pièce de recette")});
  const stored = await upload;
  assert.equal(stored.status(), 201, await stored.text());
  await page.getByRole("button", {name:"Retirer preuve.txt"}).waitFor();
});

test("éditeur : enregistrer un brouillon obsolète laisse le fichier renommé à sa place", async t => {
  const { page } = await openPage(t);
  const name = "rapport-edition.md";
  const created = await page.request.post(h.baseUrl + "/api/editor/file", {data:{path:name,content:"Départ"}});
  assert.equal(created.status(),200);
  await goTo(page,"Studio");
  const nav = page.getByRole("navigation",{name:"Surfaces du Studio"});
  if (await nav.count()) await nav.getByRole("button",{name:/^Code/}).click();
  await page.locator(".editor-panel__file").filter({hasText:name}).click();
  const field = page.getByRole("textbox",{name:"Éditeur de code — "+name,exact:true});
  await field.fill("Brouillon de la fenêtre");
  const folder = join(dirname(h.dbPath),"editor-workspace");
  const old = join(folder,name); const moved = join(folder,"rapport-renomme.md");
  renameSync(old,moved);
  await page.getByRole("button",{name:"Sauver",exact:true}).click();
  await page.getByText(/Ce fichier a été supprimé ou renommé/).first().waitFor({timeout:2500});
  assert.equal(existsSync(old),false); assert.equal(existsSync(moved),true);
  assert.equal(await field.inputValue(),"Brouillon de la fenêtre");
  await page.getByRole("button",{name:"Recréer ce fichier avec mon brouillon"}).click();
  await page.getByText("Sauvé : "+name,{exact:true}).waitFor();
  assert.equal((await (await page.request.get(h.baseUrl+"/api/editor/file?path="+name)).json()).content,"Brouillon de la fenêtre");
});

for (const delivered of [false,true]) test("reconnexion et rechargement, trame livrée : "+delivered, async t => {
  const text = "Demande à acquitter, livraison "+delivered;
  let once = false; let target; let count = 0;
  const { page } = await openPage(t, {beforeGoto:async p => {
    await p.routeWebSocket("**/ws", route => {
      count++; const backend = route.connectToServer(); let dropReplies=false;
      backend.onMessage(data => { if (!dropReplies) route.send(data); });
      route.onMessage(data => {
        const cmd = JSON.parse(String(data));
        if (cmd.type === "send" && cmd.text === text && !once) {
          once=true; target=cmd.conversationId; dropReplies=true;
          if(delivered) backend.send(data);
          setTimeout(()=>{ route.close({code:1001});backend.close({code:1001}); },80);
        } else backend.send(data);
      });
    });
  }});
  await chat(page, "Discussion de recette "+delivered);
  await box(page).fill(text); await send(page);
  for(let i=0;i<60&&count<2;i++) await page.waitForTimeout(100);
  assert.ok(once && count>=2);
  await page.reload({waitUntil:"networkidle"});
  if (!(await box(page).isVisible())) await page.getByText("Discussion de recette "+delivered,{exact:true}).first().click();
  const messages = async () => (await (await page.request.get(h.baseUrl+"/api/conversations/"+target)).json()).messages.filter(m=>m.role==="user"&&m.content===text);
  if (!delivered) {
    await page.waitForFunction(t=>Array.from(document.querySelectorAll(".bclaude__dock textarea")).some(el=>el.value===t),text,{timeout:3500});
    await send(page);
  }
  for(let i=0;i<30 && !(await messages()).length;i++) await page.waitForTimeout(100);
  const rows=await messages(); assert.equal(rows.length,1); assert.ok(rows[0].meta.client_request_id);
  assert.equal(await box(page).inputValue(),"");
});

test("une nouvelle demande saisie avant la fin du démarrage garde sa cible et peut partir", async t => {
  let entered, release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const { page } = await openPage(t, {beforeGoto: async p => {
    await p.route("**/api/conversations", async route => {
      if (route.request().method() === "GET") { entered(); await held; }
      await route.continue();
    });
  }});
  const text = "Préparer mon devis dès l’ouverture";
  try {
    await waiting;
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await box(page).fill(text);
    assert.equal(await box(page).inputValue(), text);
  } finally { release(); }
  await page.waitForFunction(() => localStorage.getItem("boby.equipe") !== null);
  assert.equal(await box(page).inputValue(), text);
  await send(page);
  await page.getByText("Réponse locale du fournisseur simulé.", {exact:true}).first().waitFor();
});

test("un second onglet acquitte uniquement le brouillon repris, même si le premier a manqué la trame", async t => {
  const title = "Recette de reprise entre onglets";
  const texts = ["Reprendre la même demande", "Reprendre malgré une nouvelle saisie"];
  const dropped = new Set();
  let silent = false;
  let sockets = 0;
  let target;
  const {page:a, ctx} = await openPage(t, {beforeGoto:async p => {
    await p.routeWebSocket("**/ws", route => {
      sockets++;
      const backend = route.connectToServer();
      backend.onMessage(data => { if (!silent) route.send(data); });
      route.onMessage(data => {
        const cmd = JSON.parse(String(data));
        if (cmd.type === "send" && texts.includes(cmd.text) && !dropped.has(cmd.text)) {
          dropped.add(cmd.text); target = cmd.conversationId;
          setTimeout(() => { route.close({code:1001}); backend.close({code:1001}); },80);
        } else backend.send(data);
      });
    });
  }});
  await chat(a, title);
  const b = await ctx.newPage();
  await b.goto(h.baseUrl, {waitUntil:"domcontentloaded"});
  await b.getByRole("button", {name:"Rechercher", exact:true}).click();
  const palette = b.getByRole("dialog", {name:"Palette de commandes"});
  await palette.getByRole("textbox").fill(title);
  await palette.getByRole("button", {name:new RegExp(title)}).first().click();
  const current = (p, value) => p.waitForFunction(v =>
    Array.from(document.querySelectorAll(".bclaude__dock textarea")).some(el => el.value === v), value, {timeout:7000});
  for (const [i, text] of texts.entries()) {
    await box(a).fill(text);
    await send(a);
    for (let k=0; k<50 && sockets<i+2; k++) await a.waitForTimeout(100);
    assert.ok(sockets >= i+2);
    await current(a,text);
    silent = true;
    await b.reload({waitUntil:"domcontentloaded"});
    await b.getByRole("button", {name:"Rechercher",exact:true}).click();
    await palette.getByRole("textbox").fill(title);
    await palette.getByRole("button", {name:new RegExp(title)}).first().click();
    await current(b,text);
    const next = i === 1 ? "Nouveau brouillon à préserver" : "";
    if (next) await box(a).fill(next);
    await send(b);
    await b.waitForFunction(() => !Object.keys(localStorage).some(k => k.startsWith("boby.send.")));
    await current(a,next);
    silent = false;
    const state = await (await b.request.get(h.baseUrl+"/api/conversations/"+target)).json();
    assert.equal(state.messages.filter(m => m.role==="user" && m.content===text).length,1);
  }
});

test("la déconnexion explicite efface les demandes non acquittées et les brouillons de ce navigateur", async t => {
  const { page } = await openPage(t);
  await page.evaluate(() => {
    localStorage.setItem("boby.send.fiche.demande", JSON.stringify({requestId:"demande",text:"Demande confidentielle de recette",fileIds:[]}));
    localStorage.setItem("boby.draft.fiche", "Brouillon de la même session");
    localStorage.setItem("boby.draft.nouvelle", "Nouvelle discussion");
    localStorage.setItem("boby.preference.recette", "préférence");
  });
  await goTo(page, "Réglages");
  await page.getByRole("navigation", {name:"Sections des réglages"}).getByRole("button", {name:"Compte",exact:true}).click();
  const logout = page.waitForResponse(r => r.url().endsWith("/api/auth/logout"));
  await page.getByRole("button", {name:"Se déconnecter",exact:true}).click();
  assert.equal((await logout).status(),200);
  await page.locator("#login-cl-token").waitFor();
  const keys = await page.evaluate(() => Object.keys(localStorage));
  assert.equal(keys.some(k => k.startsWith("boby.draft.") || k.startsWith("boby.send.")), false);
  assert.ok(keys.includes("boby.preference.recette"));
});
