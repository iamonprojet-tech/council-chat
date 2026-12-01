import assert from "node:assert/strict";
import { test } from "node:test";
import { extractDeliveries } from "./answer_deliveries.ts";

const F = "```";
test("page complète dans la réponse : sortie du texte et livrée ; un extrait de code reste du code", () => {
  const page = "<!doctype html>\n<html><head><title>x</title></head><body><h1>Bonjour</h1></body></html>";
  const r = extractDeliveries(`Voici le site.\n\n${F}html\n${page}\n${F}\n\nÀ adapter : les horaires.`);
  assert.deepEqual(r?.files, [{ name: "index.html", data: page }]);
  assert.match(r!.content, /^Voici le site\.\n\n_La page est affichée ci-dessous \(index\.html\)\._\n\nÀ adapter/);
  assert.doesNotMatch(r!.content, /<h1>/);
  assert.equal(extractDeliveries(`Ajoute ceci :\n${F}html\n<div class="carte">x</div>\n${F}`), null, "un extrait n'est pas une page");
  assert.equal(extractDeliveries(`${F}js\nconsole.log(1)\n${F}`), null);
  assert.equal(extractDeliveries("pas de code"), null);
});

test("dessin SVG complet : livré comme image ; plusieurs livraisons numérotées, trois au plus", () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
  const r = extractDeliveries(`Logo :\n${F}svg\n${svg}\n${F}\net\n${F}xml\n${svg}\n${F}`);
  assert.deepEqual(r?.files.map((f) => f.name), ["image.svg", "image-2.svg"]);
  const many = extractDeliveries([1, 2, 3, 4].map(() => `${F}svg\n${svg}\n${F}`).join("\n"));
  assert.equal(many?.files.length, 3);
  assert.equal((many!.content.match(/<svg/g) ?? []).length, 1, "le quatrième reste dans la réponse");
});
