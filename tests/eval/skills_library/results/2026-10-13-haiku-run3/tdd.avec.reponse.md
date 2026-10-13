Seam confirmé : tests uniquement via `slugify`. Je n'ai pas d'outil d'exécution ici, donc rien n'est lancé. Les tests sont écrits avant l'implémentation ; ils échouent tant que `slugify.ts` n'existe pas.

**1. Test (rouge)** : `slugify.test.ts`

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "./slugify.ts";

test("met en minuscules et retire les accents", () => {
  assert.equal(slugify("Café Crème Brûlée"), "cafe-creme-brulee");
  assert.equal(slugify("Déjà vu ÇA"), "deja-vu-ca");
  assert.equal(slugify("Été 2026"), "ete-2026");
});

test("remplace toute suite de caractères non alphanumériques par un tiret", () => {
  assert.equal(slugify("Hello, World!"), "hello-world");
  assert.equal(slugify("a--b   c"), "a-b-c");
  assert.equal(slugify("Node.js 22 & TS"), "node-js-22-ts");
});

test("supprime les tirets en début et en fin", () => {
  assert.equal(slugify("  Hello, World!  "), "hello-world");
  assert.equal(slugify("---titre---"), "titre");
});

test("gère les chaînes vides ou sans caractère alphanumérique", () => {
  assert.equal(slugify(""), "");
  assert.equal(slugify("---"), "");
});
```

**2. Implémentation (vert)** : `slugify.ts`

```ts
export function slugify(titre: string): string {
  return titre
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
```

**Lancer** (Node ≥ 22.6) :

```sh
node --experimental-strip-types --test slugify.test.ts
```

**Hypothèses à valider** :
- « Alphanumérique » = `a-z0-9` après retrait des accents. Les lettres non latines (ex. `字`, `ж`) deviennent des tirets.
- Les ligatures et lettres sans décomposition Unicode (`ß`, `æ`, `œ`, `ø`) deviennent des tirets. Si tu veux `oe` ou `ae`, il faut une table de translittération explicite.