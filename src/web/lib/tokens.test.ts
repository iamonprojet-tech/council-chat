// Jetons v3 (styles/tokens.css) : chaque encre qui porte une information reste
// lisible (WCAG 2.1, 4,5:1) sur le fond et sur une surface, en clair comme en
// sombre, et le texte posé sur l'accent aussi (`--on-accent`).

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");

/** Valeurs hexadécimales du premier bloc dont le sélecteur commence ainsi. */
function block(selector: string): Record<string, string> {
  const at = css.indexOf(`${selector},`);
  assert.ok(at >= 0, selector);
  const body = css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6});/g)].map((m) => [m[1], m[2]]));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

for (const [name, t] of [["clair", block(":root.v3")], ["sombre", block(':root.v3[data-theme="dark"]')]] as const) {
  test(`jetons v3 ${name} : encres d'information à 4,5:1 au moins, sur le fond et sur une surface`, () => {
    for (const ink of ["text-1", "text-2", "text-3", "ok", "warn", "danger"]) {
      for (const ground of ["bg", "surface", "side"]) {
        const ratio = contrast(t[ink], t[ground]);
        assert.ok(ratio >= 4.5, `${ink} sur ${ground} : ${ratio.toFixed(2)}`);
      }
    }
    assert.ok(contrast(t["on-accent"], t.accent) >= 4.5, `texte sur l'accent : ${contrast(t["on-accent"], t.accent).toFixed(2)}`);
    assert.ok(contrast(t["on-accent"], t["accent-hover"]) >= 4.5, "texte sur l'accent survolé");
    // L'accent sert aussi de contour de focus et de bouton : 3:1 sur le fond (composant d'interface).
    assert.ok(contrast(t.accent, t.bg) >= 3, "accent sur le fond");
  });
}

test("jetons v3 : `--on-accent` blanc en clair, #1A120C en sombre (texte sur l'accent)", () => {
  assert.equal(block(":root.v3")["on-accent"], "#FFFFFF");
  assert.equal(block(':root.v3[data-theme="dark"]')["on-accent"], "#1A120C");
});
