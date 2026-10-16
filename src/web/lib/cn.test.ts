// `cn` (clsx + tailwind-merge aux tailles de boby), forme commune des champs,
// et règles des primitives v3 : aucune couleur littérale, aucun `title` natif.

import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { controlVariants } from "../components/ui/control.ts";
import { cn } from "./cn.ts";

test("cn : une taille de texte boby et une encre se gardent toutes les deux", () => {
  assert.equal(cn("text-ui text-ink-2"), "text-ui text-ink-2");
  assert.equal(cn("text-meta", "text-ui"), "text-ui", "deux tailles : la dernière gagne");
  assert.equal(cn("px-3!", false && "x", "px-0!"), "px-0!");
  assert.equal(cn("h-8", ["rounded-md", { hidden: false, block: true }]), "h-8 rounded-md block");
});

test("champs : bord line-strong au repos, danger en erreur, jamais les deux", () => {
  const calm = controlVariants().split(" ");
  const invalid = controlVariants({ invalid: true }).split(" ");
  assert.ok(calm.includes("border-line-strong") && calm.includes("focus:border-accent"));
  assert.ok(invalid.includes("border-danger") && !invalid.includes("border-line-strong"));
  for (const cls of ["rounded-md", "bg-surface", "px-2.5!", "text-ui!"]) assert.ok(calm.includes(cls), cls);
});

test("primitives v3 : aucune couleur littérale ni `title` natif", () => {
  const dir = new URL("../components/ui/", import.meta.url);
  const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length >= 9);
  for (const file of files) {
    const src = readFileSync(new URL(file, dir), "utf8");
    assert.doesNotMatch(src, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, file);
    assert.doesNotMatch(src, /<[a-z][\w-]*\s[^>]*\btitle=/, file); // élément HTML, pas la prop d'un composant
  }
});
