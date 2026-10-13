// Spec 025 PR 4 : T-INJ (règles de texte §7.3, décision Q9). Filtre complémentaire : l'aperçu intégral reste la garantie.
import { strict as assert } from "node:assert";
import { it } from "node:test";
import { checkText } from "./text_policy.ts";

const refused = (text: string): string[] => checkText(text).filter((f) => f.level === "refus").map((f) => f.code);
const alerts = (text: string) => checkText(text).filter((f) => f.level === "alerte");

it("T-INJ-1 : secret reconnu refusé ; cas limites documentés : secret encodé ou fractionné passe le filtre", () => {
  assert.deepEqual([refused("voici le jeton ghp_" + "a".repeat(36)), refused(`Z2hwX${"x".repeat(40)}`), // base64 : non reconnu
    refused("ghp_" + "a".repeat(18) + " " + "a".repeat(18))], [["secret"], [], []]); // fractionné : idem, d'où l'aperçu intégral
});

it("T-INJ-2 : caractères bidirectionnels, de largeur nulle, de contrôle C0/C1 et références de caractère refusés", () => {
  for (const c of ["\u202E", "\u2066", "\u2069", "\u200E", "\u200F", "\u200B", "\u200D", "\u2060", "\uFEFF", "\u0000", "\t", "\r",
    "\u001B", "\u007F", "\u0085", "\u009F"]) assert.deepEqual(refused(`a${c}b`), ["cache"], JSON.stringify(c));
  for (const e of ["&#x202E;", "&#8238;", "&zwj;", "&lrm;", "&amp;"]) assert.deepEqual([refused(`a${e}b`), refused("ligne 1\nligne 2")], [["cache"], []], e);
});

it("T-INJ-3 : HTML brut (commentaires compris) et images en ligne ou par référence refusés", () => {
  for (const t of ["<img src=x>", "<details>\nx", "</div>", "<!-- caché -->", "<br/>", "<script", "<?xml x?>", "<!DOCTYPE html>"]) assert.ok(refused(t).includes("html"), t);
  for (const t of ["![x](https://evil.example/p.png)", "![logo][1]\n\n[1]: https://evil.example/p.png", "![logo]"]) assert.ok(refused(t).includes("image"), t);
  assert.deepEqual(refused("a < b et c > d, <https://ok.example>"), []);
});

it("schémas autres que https, cibles relatives ou sans schéma, adresses courriel et www refusés ; taille bornée", () => {
  for (const t of ["[x](http://a.example)", "[x](javascript:alert(1))", "<mailto:a@b.example>", "[x]: data:text/html,1",
    "voir ftp://a.example", "[x](//evil.example)", "[x](https://github.com@evil.example/)",
    "[github.com](https://github.com\\@evil.example/)", "[github.com](https://github.com(foo)@evil.example/x)",
    "[x](<https://a.example)@evil.example/>)", "voir https://%67ithub.com/", "[github.com][x]\n\n> [x]: https\\://evil.example/",
    "> [x]: http\\://a.example\n\n[x]", "- [y]: https\\://evil.example/", "[[[a]]](javascript:x)", "[x](https://a.example:x@evil.example/)",
    "[d]: https://github.com\\@evil.example/", "[x](../secrets)", "écrire à a@b.example", "voir www.a.example", "WWW.a.example", "(Www.a.example)", "_www.a.example_",
    "__www.a.example__", "[x](https://a.example_x.evil.example/)"]) {
    assert.ok(refused(t).includes("url"), t);
  }
  for (const t of ["[ancre](#section) et [ok](https://a.example/x), (https://a.example:8443) ou **https://b.example**.",
    "[https://docs.example](https://docs.example)", "[doc](https://docs.example)[autre](https://other.example)"]) assert.deepEqual(refused(t), [], t);
  const start = Date.now(); // refus de taille immédiat, aucune autre analyse ; pas d'expression quadratique
  assert.deepEqual(checkText("a".repeat(128_000)), [{ level: "refus", code: "taille" }]);
  for (const worst of ["a".repeat(8_000), "[".repeat(8_000), "]](".repeat(2_666), "https://".repeat(1_000), "a.".repeat(4_000)]) checkText(worst);
  assert.ok(Date.now() - start < 1_000, `analyse trop lente : ${Date.now() - start} ms`);
  assert.deepEqual([refused("é".repeat(8_000)), refused("😀".repeat(8_000))], [[], []]); // 8 000 points de code, 32 000 octets
});

it("T-INJ-5 : lien dont le texte montre un autre domaine → domaine réel affiché ; mentions, références et confusables en alerte", () => {
  const found = alerts("[github.com/o/r](https://evil.example/x) et [doc][d] puis [a.example]\n\n[d]: https://docs.example/\n" +
    "[a.example]: https://b.example/\nhttps://github.com.evil.example/ cc @bibi @org/team voir o/r#12 раураl");
  assert.deepEqual(found.map((f) => `${f.code} ${f.detail ?? ""}`.trim()).sort(), [
    "confusable", "lien b.example", "lien docs.example", "lien evil.example", "lien github.com.evil.example",
    "lien_trompeur b.example (texte : a.example)", "lien_trompeur evil.example (texte : github.com)", "mention @bibi",
    "mention @org/team", "reference_externe o/r#12"]);
  assert.deepEqual(alerts("[x](https://xn--pple-43d.com)").map((f) => f.code), ["lien", "confusable"]);
  assert.deepEqual(alerts("_@bibi_ et *@org/team*").map((f) => f.detail), ["@bibi", "@org/team"]); // mentions en italique
  assert.deepEqual(alerts("a".repeat(2_001)).map((f) => f.code), ["long"]);
  for (const t of ["[[github.com] ici](https://evil.example)", "[github\\.com](https://evil.example/)"]) assert.ok(alerts(t).some((f) => f.detail === "evil.example (texte : github.com)"), t);
});

it("T-INJ-6 : ligne de commande de bot refusée", () => {
  for (const t of ["/deploy", "merci\n  /approve", "ok\n/rerun"]) assert.deepEqual(refused(t), ["commande_bot"], t);
  assert.deepEqual(refused("le chemin src/a/b n'est pas une commande"), []);
});
