**Choix retenu :** « alphanumérique » = `[a-z0-9]` après retrait des accents. Les lettres non latines (ex. `日本`) deviennent donc des tirets. Si tu veux garder les lettres Unicode, il faut passer à `\p{L}\p{N}` avec le flag `u`.

**Test (rouge d'abord)** : `slugify.test.ts`

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "./slugify.ts";

test("met en minuscules et remplace les espaces par des tirets", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});

test("retire les accents", () => {
  assert.equal(slugify("Café à l'été"), "cafe-a-l-ete");
});

test("remplace une suite de caractères non alphanumériques par un seul tiret", () => {
  assert.equal(slugify("a  --  b!!!c"), "a-b-c");
});

test("supprime les tirets en début et en fin", () => {
  assert.equal(slugify("  --Titre--  "), "titre");
});

test("conserve les chiffres", () => {
  assert.equal(slugify("Version 2.0 finale"), "version-2-0-finale");
});

test("chaîne vide ou uniquement non alphanumérique", () => {
  assert.equal(slugify(""), "");
  assert.equal(slugify("!!!"), "");
});
```

**Implémentation (vert)** : `slugify.ts`

```ts
export function slugify(titre: string): string {
  return titre
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
```

**Lancer les tests** (Node ≥ 22.6, pour le support TypeScript natif) :

```sh
node --experimental-strip-types --test slugify.test.ts
```

Je n'ai ni écrit ces fichiers sur disque ni exécuté les tests dans ce tour. Les valeurs attendues ont été vérifiées à la main, mais le passage au vert reste à confirmer avec la commande ci-dessus.