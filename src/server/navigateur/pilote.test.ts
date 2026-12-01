// Pilote contre de petits serveurs HTTP locaux. Le serveur « B » joue un réseau interne : la garde injectée
// (réservée à ce test) le refuse, comme la vraie garde refuse localhost en production.
// Saute si Chrome n'est pas installé (le dépôt est public, son CI n'est pas ce Mac).
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pilote, ressembleAUnEnvoi, trouverChrome } from "./pilote.ts";

const chrome = trouverChrome();
const ecoute = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));

describe("ressembleAUnEnvoi", () => {
  const base = { tag: "button", type: "", nom: "Suivant", dansFormulaire: false };
  it("reconnaît les envois, paiements et suppressions", () => {
    assert.equal(ressembleAUnEnvoi({ ...base, type: "submit" }), true);
    assert.equal(ressembleAUnEnvoi({ ...base, dansFormulaire: true }), true);
    assert.equal(ressembleAUnEnvoi({ ...base, nom: "Payer maintenant" }), true);
    assert.equal(ressembleAUnEnvoi({ ...base, tag: "a", nom: "Delete my account" }), true);
    assert.equal(ressembleAUnEnvoi({ ...base, tag: "div", nom: "Supprimer" }), true);
  });
  it("laisse passer un simple bouton ou lien", () => {
    assert.equal(ressembleAUnEnvoi(base), false);
    assert.equal(ressembleAUnEnvoi({ ...base, tag: "a", nom: "Plus d'informations" }), false);
    assert.equal(ressembleAUnEnvoi({ ...base, tag: "a", nom: "Pays et régions" }), false);
    assert.equal(ressembleAUnEnvoi({ ...base, dansFormulaire: true, type: "button" }), false);
  });
});

describe("Pilote (vrai Chrome)", { skip: chrome ? false : "Chrome absent" }, () => {
  let a: Server, b: Server, portA: number, portB: number, dossier: string;
  const vusB: string[] = [];
  const posts: string[] = [];
  const vusA: string[] = [];
  let pilote: Pilote;

  before(async () => {
    b = createServer((req, res) => { vusB.push(req.url ?? ""); res.end("secret interne"); });
    b.on("upgrade", (req, sock) => { vusB.push(`ws ${req.url}`); sock.destroy(); });
    portB = await ecoute(b);
    a = createServer((req, res) => {
      const url = req.url ?? "/";
      vusA.push(url);
      if (req.method === "POST") { posts.push(url); res.setHeader("content-type", "text/html; charset=utf-8"); res.end("<title>Reçu</title>ok"); return; }
      if (url === "/sw.js") { res.setHeader("content-type", "text/javascript"); res.end(`self.addEventListener("install", () => { fetch("http://127.0.0.1:${portB}/par-sw", { mode: "no-cors" }); fetch("/sw-get"); });`); return; }
      if (url === "/avec-sw") { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(`<title>SW</title><script>navigator.serviceWorker && navigator.serviceWorker.register("/sw.js")</script>`); return; }
      if (url === "/rebond") { res.setHeader("content-type", "text/html; charset=utf-8"); res.end("<title>Rebond</title>contenu interne"); return; }
      if (url === "/gros") { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(`<title>${"T".repeat(3_000_000)}</title>${"x".repeat(50_000)}<button>${"B".repeat(500)}</button>`); return; }
      if (url === "/redir") { res.writeHead(302, { location: `http://127.0.0.1:${portB}/via-redirection` }); res.end(); return; }
      res.setHeader("content-type", "text/html; charset=utf-8");
      if (url === "/suite") { res.end("<title>Suite</title><h1>Deuxième page</h1>"); return; }
      res.end(`<title>Accueil test</title><h1>Bonjour</h1><a href="/suite">Aller à la suite</a>
        <input name="nom" placeholder="Votre nom"><input type="password" placeholder="Code"><input name="carte" placeholder="Numéro">
        <form method="post" action="/envoi"><button>Envoyer le formulaire</button></form>
        <button onclick="document.title='clic'">Simple bouton</button>
        <iframe src="http://127.0.0.1:${portB}/dans-iframe"></iframe><iframe src="http://localhost:${portB}/autre-site"></iframe><img src="http://127.0.0.1:${portB}/image.png">
        <script>const w = new Worker(URL.createObjectURL(new Blob(['fetch("http://127.0.0.1:${portB}/par-worker"); fetch("http://127.0.0.1:${portA}/worker-get"); fetch("http://127.0.0.1:${portA}/worker-post", { method: "POST", body: "x" });']))); new WebSocket("ws://127.0.0.1:${portB}/par-ws"); fetch("http://127.0.0.1:${portB}/par-script"); fetch("/beacon", { method: "POST", body: "x" });</script>`);
    });
    portA = await ecoute(a);
    dossier = mkdtempSync(join(tmpdir(), "nav-test-"));
    // Garde injectée : seul « B » est considéré comme réseau interne.
    // « /rebond » joue un nom public qui, côté Chrome, aboutit à une adresse interne (rebinding DNS).
    pilote = await Pilote.lancer({ dossier, garde: async (u) => { if (new URL(u).port === String(portB)) throw new Error("réseau interne"); }, ipInterdite: (_ip, u) => new URL(u).pathname === "/rebond" });
  });
  after(async () => { await pilote?.fermer(); a.close(); b.close(); });

  it("ouvre, lit les numéros, suit un lien, revient en arrière", async () => {
    await pilote.ouvrir(`http://127.0.0.1:${portA}/`);
    const page = await pilote.lire();
    assert.equal(page.titre, "Accueil test");
    assert.match(page.texte, /Bonjour/);
    const lien = page.elements.find((e) => e.nom === "Aller à la suite")!;
    assert.equal(lien.sorte, "lien");
    await pilote.cliquer(lien.numero);
    assert.match((await pilote.lire()).texte, /Deuxième page/);
    await pilote.retour();
    assert.equal((await pilote.lire()).titre, "Accueil test");
  });

  it("fait une vraie capture PNG", async () => {
    const png = await pilote.capture();
    assert.equal(png.subarray(1, 4).toString(), "PNG");
  });

  it("n'atteint jamais le réseau interne : redirection, iframe, image, script", async () => {
    await pilote.ouvrir(`http://127.0.0.1:${portA}/`);
    const msg = await pilote.ouvrir(`http://127.0.0.1:${portA}/redir`).catch((e: Error) => e.message);
    assert.match(msg, /bloqué par boby|inaccessible/);
    assert.deepEqual(vusB, []);
  });

  it("ni un Worker ne contourne la garde (témoin : son appel permis, lui, arrive)", () => {
    assert.equal(vusA.includes("/worker-get"), true);
    assert.equal(posts.includes("/worker-post"), false);
  });

  it("refuse file://, chrome:// et les adresses non http", async () => {
    for (const u of ["file:///etc/hosts", "chrome://version", "javascript:alert(1)", "ftp://x.test/"]) {
      await assert.rejects(() => pilote.ouvrir(u), /http/);
    }
  });

  it("refuse un mot de passe ou un numéro de carte, écrit dans un champ ordinaire", async () => {
    await pilote.ouvrir(`http://127.0.0.1:${portA}/`);
    const { elements } = await pilote.lire();
    const [nom, code, carte] = ["Votre nom", "Code", "Numéro"].map((n) => elements.find((e) => e.nom === n)!.numero);
    await pilote.ecrire(nom!, "Camille");
    await assert.rejects(() => pilote.ecrire(code!, "1234"), /jamais/);
    await assert.rejects(() => pilote.ecrire(carte!, "4000"), /jamais/);
  });

  it("coupe l'envoi d'un formulaire sans accord, le laisse partir avec accord", async () => {
    await pilote.ouvrir(`http://127.0.0.1:${portA}/`);
    const { elements } = await pilote.lire();
    const bouton = elements.find((e) => e.nom === "Envoyer le formulaire")!.numero;
    assert.equal((await pilote.decrire(bouton)).envoi, true);
    await assert.rejects(() => pilote.cliquer(bouton), /accord/);
    assert.deepEqual(posts.filter((p) => p === "/envoi"), []);
    await pilote.cliquer(bouton, true);
    assert.deepEqual(posts.filter((p) => p === "/envoi"), ["/envoi"]);
    assert.equal((await pilote.lire()).titre, "Reçu");
  });

  it("n'envoie pas de données en cachette (balise POST d'une page)", () => {
    assert.equal(posts.includes("/beacon"), false);
  });

  it("un service worker ne contourne pas la garde (témoin : son appel permis arrive)", async () => {
    await pilote.ouvrir(`http://127.0.0.1:${portA}/avec-sw`);
    for (let i = 0; i < 40 && !vusA.includes("/sw-get"); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(vusA.includes("/sw-get"), true, "le service worker n'a pas tourné");
    assert.equal(vusB.includes("/par-sw"), false);
    assert.deepEqual(vusB, []);
  });

  it("ferme une page venue d'une adresse interne (rebinding) sans en rendre le contenu", async () => {
    await assert.rejects(() => pilote.ouvrir(`http://127.0.0.1:${portA}/rebond`), /réseau interne/);
    const page = await pilote.lire();
    assert.equal(page.url, "about:blank");
    assert.doesNotMatch(page.texte, /contenu interne/);
  });

  it("borne titre, texte et noms côté serveur", async () => {
    await pilote.ouvrir(`http://127.0.0.1:${portA}/gros`);
    const page = await pilote.lire();
    assert.equal(page.titre.length, 300);
    assert.equal(page.texte.length <= 20_000, true);
    assert.equal(page.elements[0]!.nom.length, 80);
    assert.equal((await pilote.decrire(1)).nom.length, 80);
  });

  it("ferme Chrome et efface le profil", async () => {
    const autre = await Pilote.lancer({ dossier });
    const avant = readdirSync(dossier).length;
    await autre.fermer();
    assert.equal(readdirSync(dossier).length, avant - 1);
    assert.equal(existsSync(dossier), true);
  });
});
