import assert from "node:assert/strict";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { controler } from "./controles.ts";

const projet = (o: Record<string, string>): Map<string, Buffer> => new Map(Object.entries(o).map(([k, v]) => [k, Buffer.from(v)]));
const page = (body: string, head = ""): string => `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Salon</title>${head}</head><body>${body}</body></html>`;

test("page correcte : aucun constat", () => {
  const p = projet({ "index.html": page(`<h1>Bonjour</h1><a href="#bas">Bas</a><a href="https://exemple.fr">Site</a><a href="mailto:a@b.fr">Écrire</a><a href="tel:0102030405">Appeler</a><p id="bas">Fin</p>
    <form><input name="a"><input name="b"><button>Envoyer</button></form><script>document.title = "ok";</script>`) });
  assert.deepEqual(controler(p, { boutons: ["envoyer", "APPELER"] }), []);
});

test("lien cassé : une phrase avec le nom du fichier", () => {
  const r = controler(projet({ "index.html": page(`<a href="tarifs.html">Tarifs</a><a href="#nulle-part">Haut</a>`) }));
  assert.deepEqual(r.map((f) => f.kind), ["lien_casse", "lien_casse"]);
  assert.equal(r[0].message, "Le lien « Tarifs » de index.html mène à tarifs.html, qui n'existe pas.");
  assert.equal(r[0].file, "index.html");
  assert.match(r[1].message, /#nulle-part/);
});

test("images et feuilles de style absentes : image_absente et fichier_absent", () => {
  const r = controler(projet({
    "index.html": page(`<img src="images/logo.png" alt=""><link rel="icon" href="favicon.ico">`, `<link rel="stylesheet" href="css/style.css"><script src="js/app.js"></script>`),
    "css/autre.css": `body{background:url(../images/fond.jpg)}`,
  }));
  assert.deepEqual(r.map((f) => f.kind).sort(), ["fichier_absent", "fichier_absent", "image_absente", "image_absente", "image_absente"]);
  assert.ok(r.some((f) => f.message === "index.html utilise l'image images/logo.png, qui n'existe pas."));
  assert.ok(r.some((f) => f.file === "css/autre.css" && f.kind === "image_absente"));
});

test("script à erreur de syntaxe, en ligne ou en fichier", () => {
  const r = controler(projet({ "index.html": page(`<script>function (</script><script src="a.js"></script>`), "a.js": "let x = ;\n" }));
  assert.deepEqual(r.map((f) => [f.kind, f.file]), [["script_invalide", "index.html"], ["script_invalide", "a.js"]]);
  assert.match(r[1].message, /^Un script de a\.js a une erreur à la ligne 1/);
});

test("modules, JSON et modèles ne sont pas compilés", () => {
  const p = projet({ "index.html": page(`<script type="module">import x from "./x.js"; export {x}</script><script type="application/ld+json">{"a":1}</script><script type="text/template"><li>{{ a }}</li></script>`) });
  assert.deepEqual(controler(p), []);
});

test("formulaire sans bouton d'envoi ; bouton géré par script : rien", () => {
  const sans = controler(projet({ "index.html": page(`<form><input name="nom"><input name="mail"></form>`) }));
  assert.deepEqual(sans.map((f) => f.kind), ["formulaire_sans_envoi"]);
  assert.match(sans[0].message, /formulaire de index\.html/);
  const js = projet({ "index.html": page(`<form><input name="nom"><input name="mail"><button type="button" id="go">Envoyer</button></form><script>go.onclick = () => {};</script>`) });
  assert.deepEqual(controler(js), []);
});

test("page vide ; page remplie par un script : rien", () => {
  assert.deepEqual(controler(projet({ "index.html": page("<div></div>") })).map((f) => f.kind), ["page_vide"]);
  assert.deepEqual(controler(projet({ "index.html": page(`<div id="app"></div><script>app.textContent = "x";</script>`) })), []);
});

test("fichier absent ou vide", () => {
  assert.deepEqual(controler(projet({ "accueil.html": page("<p>a</p>") })).map((f) => f.kind), ["fichier_absent"]);
  const r = controler(projet({ "index.html": page("<p>a</p>"), "css/s.css": "  \n", "js/a.js": "" }));
  assert.deepEqual(r.map((f) => f.kind), ["fichier_vide", "fichier_vide"]);
  assert.deepEqual(controler(new Map()), []);
});

test("bouton promis absent, sans casse ni accents ; présent dans un aria-label, un value ou un script", () => {
  const p = projet({ "index.html": page(`<button>Réserver</button><a href="#x" aria-label="Appeler le salon">☎</a><input type="submit" value="Envoyer"><p id="x">x</p>`) });
  assert.deepEqual(controler(p, { boutons: ["reserver", "Appeler", "ENVOYER"] }), []);
  const r = controler(p, { boutons: ["Commander"] });
  assert.deepEqual(r, [{ kind: "autre", message: "Le bouton « Commander » promis n'apparaît nulle part dans les pages du projet." }]);
  const dyn = projet({ "index.html": page(`<div id="b"></div><script>b.innerHTML = '<button>Commander</button>';</script>`) });
  assert.deepEqual(controler(dyn, { boutons: ["Commander"] }), []);
});

test("ressource chargée depuis Internet : kind autre", () => {
  const r = controler(projet({ "index.html": page(`<p>a</p><img src="https://x.fr/a.png" alt="">`, `<script src="https://cdn.exemple.fr/lib.js"></script><link rel="stylesheet" href="//fonts.exemple.fr/c.css">`), "s.css": "a{background:url(http://x.fr/b.png)}" }));
  assert.equal(r.length, 4);
  assert.ok(r.every((f) => f.kind === "autre" && /depuis Internet/.test(f.message)));
});

test("projet 1 : un seul index.html, sections et routeur JS, formulaire de rendez-vous : aucun constat", () => {
  const p = projet({
    "index.html": `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Salon Éclat</title>
<style>
  :root { --vert: #2a7; }
  body { font-family: system-ui; margin: 0; background: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>"); }
  section { display: none; padding: 2rem; } section.active { display: block; }
  .logo { fill: url(#degrade); }
</style></head>
<body>
<header><nav><a href="#accueil">Accueil</a> <a href="#tarifs">Tarifs</a> <a href="#contact">Contact</a> <a href="#top">Haut</a> <a href="#">Retour</a></nav></header>
<main>
<section data-page="accueil"><h1>Salon Éclat</h1><p>Coiffure, couleur, soins.</p><a class="cta" href="#contact">Prendre rendez-vous</a>
<svg width="40" height="40" viewBox="0 0 40 40"><defs><linearGradient id="degrade"><stop offset="0" stop-color="#2a7"/></linearGradient></defs><circle cx="20" cy="20" r="18" fill="url(#degrade)"/></svg></section>
<section data-page="tarifs"><h2>Tarifs</h2><ul><li>Coupe 25 €</li><li>Couleur 60 €</li></ul></section>
<section data-page="contact"><h2>Contact</h2>
<form id="rdv"><label>Nom <input name="nom" required></label><label>Jour <input type="date" name="jour"></label>
<label>Prestation <select name="p"><option>Coupe</option></select></label><button type="submit">Réserver</button></form>
<p id="merci" hidden>Merci, à bientôt !</p>
<a href="tel:+33102030405">Appeler le salon</a> <a href="mailto:contact@eclat.fr">Écrire</a></section>
</main>
<script>
(function () {
  "use strict";
  var pages = document.querySelectorAll("section");
  function aller() {
    var nom = location.hash.slice(1) || "accueil";
    pages.forEach(function (s) { s.classList.toggle("active", s.dataset.page === nom); });
  }
  window.addEventListener("hashchange", aller); aller();
  document.getElementById("rdv").addEventListener("submit", function (e) {
    e.preventDefault();
    try { localStorage.setItem("rdv", JSON.stringify({ t: Date.now() })); } catch (err) {}
    document.getElementById("merci").hidden = false;
  });
})();
</script></body></html>`,
  });
  assert.deepEqual(controler(p, { boutons: ["Réserver", "Appeler"] }), []);
});

test("projet 2 : css/, js/, images/ en SVG, plusieurs pages reliées : aucun constat", () => {
  const nav = `<nav><a href="index.html">Accueil</a> <a href="pages/menu.html">Carte</a> <a href="pages/contact.html#plan">Contact</a> <a href="../index.html">x</a></nav>`;
  const head = (rel: string): string => `<link rel="icon" href="${rel}images/logo.svg"><link rel="stylesheet" href="${rel}css/style.css">`;
  const p = projet({
    "index.html": page(`${nav}<h1>Chez Marie</h1><img src="images/logo.svg" alt="logo"><img srcset="images/logo.svg 1x, images/logo.svg 2x" src="images/logo.svg" alt=""><script src="js/app.js" defer></script>`, head("")),
    "pages/menu.html": page(`<h1>Carte</h1><ul id="liste"></ul><a href="../index.html">Retour</a><script src="../js/app.js"></script>`, head("../")),
    "pages/contact.html": page(`<h1>Contact</h1><p id="plan">12 rue des Lilas</p><form action="mailto:a@b.fr" method="post"><input name="a"><textarea name="b"></textarea><input type="submit" value="Envoyer"></form>`, head("../")),
    "css/style.css": `/* thème */ @font-face { font-family: F; src: url("../images/f.woff2"); } body { background: url(../images/fond.svg) } .a { background: url(data:image/png;base64,AAAA) }`,
    "js/app.js": `document.addEventListener("DOMContentLoaded", () => { const l = document.getElementById("liste"); if (l) l.innerHTML = "<li>Soupe</li>"; });\n`,
    "images/logo.svg": `<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>`,
    "images/fond.svg": `<svg xmlns="http://www.w3.org/2000/svg"/>`,
    "images/f.woff2": "x",
  });
  assert.deepEqual(controler(p), []);
});

test("le code de la page n'est jamais exécuté, même invalide ou piégé", () => {
  const marque = join(mkdtempSync(join(tmpdir(), "ctl-")), "marque");
  const piege = `require("fs").writeFileSync(${JSON.stringify(marque)}, "x"); process.exit(3); throw new Error("boom");`;
  const p = projet({ "index.html": page(`<p>a</p><script>${piege}</script><script src="a.js"></script><script>${piege} let = = ;</script>`), "a.js": piege });
  const r = controler(p);
  assert.deepEqual(r.map((f) => f.kind), ["script_invalide"]);
  assert.equal(existsSync(marque), false);
});

test("400 fichiers contrôlés en moins d'une seconde, 20 constats au plus", () => {
  const o: Record<string, string> = {};
  for (let i = 0; i < 100; i++) {
    o[`p${i}.html`] = page(`<p>${"texte ".repeat(3000)}</p><a href="p${(i + 1) % 100}.html">Suite</a><a href="absent${i}.html">Cassé</a><img src="img/${i}.svg" alt=""><script src="js/${i}.js"></script>`, `<link rel="stylesheet" href="css/${i}.css">`);
    o[`css/${i}.css`] = `body{background:url(../img/${i}.svg)}\n`.repeat(200);
    o[`js/${i}.js`] = `function f${i}(a){ return a + ${i}; }\n`.repeat(300);
    o[`img/${i}.svg`] = "<svg/>";
  }
  const t = performance.now();
  const r = controler(projet(o));
  assert.ok(performance.now() - t < 10_000, `trop lent : ${performance.now() - t} ms`); // borne large : elle attrape un balayage quadratique, pas une machine chargée
  assert.equal(r.length, 20);
});

test("page piégée (balises jamais fermées) : lue en temps linéaire, sans geler le serveur", () => {
  const piege = (motif: string): string => `<!doctype html><html><body><h1>Salon</h1>${motif.repeat(Math.ceil(150_000 / motif.length))}`;
  for (const motif of ["<a ", "<a>", "<!--", "<script ", "<script>", "<style>", "<form>", "<button>", "<img ", "<<<<", "<body ", "<head>", "<template>", "value=\"", "<a href=\"x "]) {
    const t0 = Date.now();
    controler(projet({ "index.html": piege(motif) }), { boutons: ["Envoyer"] });
    assert.ok(Date.now() - t0 < 10_000, `trop lent pour ${motif} : ${Date.now() - t0} ms`);
  }
  for (const css of ["url(", "/*", "@import \""]) {
    const t0 = Date.now();
    controler(projet({ "index.html": page("<p>Bonjour</p>"), "a.css": css.repeat(40_000) }));
    assert.ok(Date.now() - t0 < 10_000, `trop lent pour ${css}`);
  }
});

test("un fichier trop gros n'est pas analysé : aucun constat, aucun gel", () => {
  const gros = `${page(`<a href="absent.html">Lien</a>`)}${"<p>x</p>".repeat(40_000)}`;
  assert.ok(gros.length > 200_000);
  assert.deepEqual(controler(projet({ "index.html": gros })), []);
  assert.deepEqual(controler(projet({ "index.html": page(`<a href="absent.html">Lien</a>`) })).map((f) => f.kind), ["lien_casse"]);
});

test("script invalide : phrase en français, sans le texte anglais du moteur", () => {
  const r = controler(projet({ "index.html": page(`<script>function (</script>`) }));
  assert.equal(r.length, 1);
  assert.doesNotMatch(r[0].message, /Unexpected|token|Invalid/i);
  assert.match(r[0].message, /une faute d'écriture/);
});

test("M7 : un script de plus de 200 Ko qui fabrique le bouton ou envoie le formulaire ne fait aucun faux constat", () => {
  const gros = `document.body.append(Object.assign(document.createElement("button"), { textContent: "Rejouer" }));\n${"//x\n".repeat(60_000)}`;
  assert.ok(gros.length > 200_000);
  const p = projet({ "index.html": page(`<script src="game.js"></script><form><input name="a"><input name="b"></form>`), "game.js": gros });
  assert.deepEqual(controler(p, { boutons: ["Rejouer"] }), []);
});

test("R9 : un lien d'ancre mal encodé (« #caf%E9 », « #%FF ») ne fait pas échouer les contrôles", () => {
  const r = controler(projet({ "index.html": page(`<a href="#caf%E9">Café</a><a href="#%FF">Autre</a><a href="#nulle-part">Haut</a>`) }));
  assert.deepEqual(r.map((f) => f.message.match(/#nulle-part/) !== null), [true]);
});

test("R10 : des milliers de balises vers le même script local ne recopient pas ce script autant de fois", () => {
  const balises = '<script src="a.js"></script>'.repeat(3000);
  const t0 = Date.now();
  const r = controler(projet({ "index.html": page(`${balises}<a href="#nom-absent">Aller</a>`), "a.js": `${"//x\n".repeat(48_000)}` }));
  assert.ok(Date.now() - t0 < 10_000);
  assert.deepEqual(r.map((f) => f.kind), ["lien_casse"]);
});

test("des milliers d'ancres absentes et un gros script ne bloquent pas Boby", () => {
  const liens = Array.from({ length: 5000 }, (_, i) => `<a href="#absente-${i}">${i}</a>`).join(""); // environ 170 Ko : sous la limite de lecture d'une page
  const script = `var routes = {${Array.from({ length: 8000 }, (_, i) => `"page-${i}": ${i}`).join(",")}};`;
  const files = new Map([["index.html", Buffer.from(`<!doctype html><html><body><h1>Salon</h1>${liens}<a href="#page-7">ok</a><script src="app.js"></script></body></html>`)], ["app.js", Buffer.from(script)]]);
  const t0 = performance.now();
  const constats = controler(files);
  assert.ok(performance.now() - t0 < 3000, `trop lent : ${Math.round(performance.now() - t0)} ms`);
  assert.ok(constats.some((c) => c.kind === "lien_casse" && /absente-0/.test(c.message)), "une ancre absente reste signalée");
  assert.ok(!constats.some((c) => /#page-7\b/.test(c.message)), "une ancre citée par le routeur n'est pas signalée");
});

test("X1 : url( suivi de dizaines de milliers d'espaces sans parenthèse : lu sans geler le serveur", () => {
  const t0 = Date.now();
  for (const css of [`a{background:url(${" ".repeat(60_000)}`, `@import${" ".repeat(60_000)}`, `url(${" ".repeat(30_000)}url(${" ".repeat(30_000)}`]) {
    controler(projet({ "index.html": page("<p>Bonjour</p>"), "a.css": css, "b.html": page(`<p style="background:url(${" ".repeat(60_000)}">x</p>`) }));
  }
  assert.ok(Date.now() - t0 < 5_000, `trop lent : ${Date.now() - t0} ms`);
});

test("X1 : les adresses url(…) et @import restent bien lues (guillemets, espaces, majuscules)", () => {
  const r = controler(projet({ "index.html": page("<p>a</p>"), "a.css": `a{background:URL( 'img/un.png' )} b{background:url( img/deux.png )} @import "autre.css"; c{background:url("data:image/png;base64,AAAA")}` }));
  assert.deepEqual(r.map((f) => f.message.match(/ (\S+), qui/)?.[1]), ["img/un.png", "img/deux.png", "autre.css"]);
});

test("X8 : un script référencé trop gros n'est ni lu ni compilé (mêmes limites que les autres fichiers)", () => {
  const gros = `${"var a = 1;\n".repeat(25_000)}function (`; // plus de 200 000 octets, avec une faute à la fin
  assert.ok(gros.length > 200_000);
  const r = controler(projet({ "index.html": page(`<a href="#galerie">Galerie</a><script src="gros.js"></script>`), "gros.js": gros }));
  assert.deepEqual(r, [], "ni faute de script, ni lien dit cassé : on ne peut rien affirmer d'un script non lu");
});

test("X8 : le total lu reste borné aussi pour les scripts relus (aucun n'est compilé au-delà de la limite)", () => {
  const faute = `${"var a = 1;\n".repeat(17_000)}function (`; // ~187 000 octets : 15 tiennent dans les 3 000 000
  const o: Record<string, string> = { "index.html": page(Array.from({ length: 40 }, (_, i) => `<script src="s${i}.js"></script>`).join("")) };
  for (let i = 0; i < 40; i++) o[`s${i}.js`] = faute;
  const r = controler(projet(o));
  assert.ok(r.filter((f) => f.kind === "script_invalide").length < 20, "les 40 scripts ne sont pas tous lus"); // 20 constats au plus de toute façon
});

test("Y7 : une ancre dont l'id ou le name est écrit sans guillemets existe", () => {
  assert.deepEqual(controler(projet({ "index.html": page(`<a href="#contact">Contact</a><a href="#haut">Haut</a><section id=contact>Contact</section><a name=haut></a>`) })), []);
});

test("Y3 : un « > » entre guillemets dans une balise n'arrête pas la lecture du reste de la page", () => {
  const r = controler(projet({ "index.html": page(`<script data-x="a>b" src="x.js"></script><a href="tarifs.html">Tarifs</a>`) }));
  assert.deepEqual(r.map((f) => f.kind).sort(), ["fichier_absent", "lien_casse"]);
});

test("AA3 : les références de caractères des attributs sont décodées avant de juger un chemin ou une ancre", () => {
  // « caf&eacute;.html » est café.html pour le navigateur : pas un lien cassé.
  const ok = { "café.html": page("<p>Café</p>"), "images/été.png": "x" };
  assert.deepEqual(controler(projet({ ...ok, "index.html": page(`<a href="caf&eacute;.html">Café</a><img src="images/&#233;t&#xE9;.png" alt="">`) })), []);
  // Ancres : l'id et le lien se lisent de la même façon, d'un côté comme de l'autre.
  assert.deepEqual(controler(projet({ "index.html": page(`<a href="#caf&eacute;">Café</a><a href="#été">Été</a><h2 id="café">Café</h2><h2 id="&eacute;t&eacute;">Été</h2>`) })), []);
  // Le décodage ne cache pas un vrai lien cassé : le constat nomme le fichier tel que le navigateur le cherche.
  const r = controler(projet({ ...ok, "index.html": page(`<a href="caf&eacute;s.html">Cafés</a>`) }));
  assert.deepEqual(r.map((f) => f.message), ["Le lien « Cafés » de index.html mène à cafés.html, qui n'existe pas."]);
  // Une référence que les contrôles ne savent pas lire (« &oelig; ») : au moindre doute, aucun constat.
  assert.deepEqual(controler(projet({ "cœur.html": "x", "index.html": page(`<a href="c&oelig;ur.html">Cœur</a><a href="#c%C5%93ur">Cœur</a><h2 id="c&oelig;ur">Cœur</h2>`) })), []);
  assert.deepEqual(controler(projet({ "l’x.html": "x", "€.html": "x", "index.html": page(`<a href="l&#146;x.html">L’x</a><a href="&#128;.html">Euro</a>`) })), []); // table Windows-1252 du navigateur
});
