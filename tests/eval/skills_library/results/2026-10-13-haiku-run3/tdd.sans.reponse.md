```ts
// slugify.ts
export function slugify(titre: string): string {
  return titre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
```

```ts
// slugify.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from './slugify.ts';

test('met en minuscules et remplace les espaces par des tirets', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});

test('retire les accents', () => {
  assert.equal(slugify('Été à Paris'), 'ete-a-paris');
  assert.equal(slugify('Héllo Wörld'), 'hello-world');
});

test('remplace une suite de caractères non alphanumériques par un seul tiret', () => {
  assert.equal(slugify('a   b'), 'a-b');
  assert.equal(slugify('Café & thé !? 2024'), 'cafe-the-2024');
});

test('supprime les tirets en début et en fin', () => {
  assert.equal(slugify('  --Ça va ?!  '), 'ca-va');
});

test('gère les chaînes vides ou sans alphanumérique', () => {
  assert.equal(slugify(''), '');
  assert.equal(slugify('!!!'), '');
});
```

Lancement : `node --test --experimental-strip-types slugify.test.ts` (Node ≥ 22.6). Je n'ai pas exécuté ces tests ici, je les ai vérifiés à la main sur les cas listés.

Choix à valider : `[^a-z0-9]` ne garde que l'ASCII. Une lettre sans décomposition (`œ`, `ø`, `ß`) devient donc un tiret, et les lettres non latines sont supprimées. Si tu veux garder ces lettres, il faut passer à `\p{L}\p{N}` avec le flag `u`.