import assert from "node:assert/strict";
import { test } from "node:test";
import { bundleProject, inlinePage } from "./project_bundle.ts";

const F = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, Buffer.from(v)]));

test("une page : feuille de style, script et image locaux mis dans la page ; le distant est laissé", () => {
  const files = F({
    "index.html": '<!doctype html><html><head><link rel="stylesheet" href="css/site.css"><link rel="icon" href="x.ico"><script src="https://cdn.example/x.js"></script></head><body><img src="img/logo.png" alt=""><script src="js/app.js" defer></script></body></html>',
    "css/site.css": 'body{background:url("../img/logo.png")} a{color:red}',
    "js/app.js": 'document.title="ok";var s="</script>";',
    "img/logo.png": "PNGDATA",
  });
  const html = inlinePage("index.html", files);
  assert.match(html, /<style>body\{background:url\("data:image\/png;base64,UE5HREFUQQ=="\)\} a\{color:red\}<\/style>/);
  assert.match(html, /<script>document\.title="ok";var s="<\\\/script>";<\/script>/);
  assert.match(html, /<img src="data:image\/png;base64,UE5HREFUQQ==" alt="">/);
  assert.match(html, /<script src="https:\/\/cdn\.example\/x\.js"><\/script>/, "le distant n'est pas touché (l'aperçu le bloquera)");
  assert.match(inlinePage("p.html", F({ "p.html": '<link rel="icon" href="logo.png">', "logo.png": "PNGDATA" })), /<link rel="icon" href="data:image\/png;base64,UE5HREFUQQ==">/);
  const one = bundleProject(files, "<!--tete-->")!;
  assert.match(one, /^<!doctype html><html><head><!--tete--><style>/);
});

test("plusieurs pages : une coquille les garde toutes, chaque page signale ses liens ; rien sans page", () => {
  const files = F({
    "index.html": '<!doctype html><html><head><title>Kiné Rivière</title></head><body><a href="pages/tarifs.html">Tarifs</a></body></html>',
    "pages/tarifs.html": '<!doctype html><html><head><link rel="stylesheet" href="../s.css"></head><body><a href="../index.html#haut">Accueil</a></body></html>',
    "s.css": "h1{color:green}",
  });
  const shell = bundleProject(files, "<!--tete-->")!;
  assert.match(shell, /^<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Kiné Rivière<\/title>/);
  assert.match(shell, /cur="index\.html"/);
  assert.ok(shell.includes('"pages/tarifs.html":'), "la seconde page est dans la coquille");
  assert.ok(shell.includes("h1{color:green}"), "avec sa feuille de style");
  assert.ok(shell.includes("bobyGo"), "les liens passent par un message");
  assert.equal((shell.slice(shell.indexOf("var pages=")).match(/<\/script>/g) ?? []).length, 1, "le contenu des pages ne ferme pas le script de la coquille");
  assert.equal((shell.match(/!--tete--/g) ?? []).length, 2, "l'en-tête de l'aperçu est dans chaque page");
  assert.equal(bundleProject(F({ "notes.txt": "x" })), null);
});
