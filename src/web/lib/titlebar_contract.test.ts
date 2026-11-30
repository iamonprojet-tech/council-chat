import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (p: string): string => readFileSync(new URL(p, import.meta.url), "utf8");

test("fenêtre Mac : l'en-tête de la colonne porte le repère que la fenêtre décale pour ses trois boutons", () => {
  const shell = read("../components/claude/ShellV3.tsx");
  const desktop = read("../../../desktop/src/main.ts");
  const css = read("../styles/v2.css");
  const header = shell.match(/className="(v3-side__top[^"]*)"/)?.[1];
  assert.ok(header, "ShellV3 : en-tête sans la classe v3-side__top");
  // Une marge en « ! » (utilitaire Tailwind important) gagnerait contre la règle de la fenêtre : les boutons recouvriraient le logo.
  assert.doesNotMatch(header, /\bp[xl]?-[^\s]*!/);
  assert.match(desktop, /\.v3-side__top[^{]*\{ padding-left: 76px !important;/);
  assert.doesNotMatch(css.match(/\.v3-side__top \{[^}]*\}/)?.[0] ?? "!important", /!important/);
});
