Pas d'exécution ici : les fichiers ci-dessous sont à créer et lancer toi-même. Je n'ai pas vérifié les tests.

Hypothèses : slug en ASCII `a-z0-9` (les lettres non latines sont donc remplacées par des tirets), et Node ≥ 22.6 pour exécuter le TypeScript directement.

**`slugify.test.ts`** (écrit d'abord, pour qu'il échoue avant l'implémentation)

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from './slugify.ts';

test('met en minuscules et remplace les espaces par des tirets', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});

test('retire les accents', () => {
  assert.equal(slugify('Café Crème Brûlée'), 'cafe-creme-brulee');
  assert.equal(slugify('Été 2026'), 'ete-2026');
});

test('remplace toute suite de caractères non alphanumériques par un seul tiret', () => {
  assert.equal(slugify('a   b___c'), 'a-b-c');
});

test('supprime les tirets en début et en fin', () => {
  assert.equal(slugify('  --Ça va ?!  '), 'ca-va');
});

test('gère les chaînes vides ou sans caractère alphanumérique', () => {
  assert.equal(slugify(''), '');
  assert.equal(slugify('!!!'), '');
});
```

**`slugify.ts`**

```ts
export function slugify(titre: string): string {
  return titre
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
```

Lancement : `node --test slugify.test.ts`

Limite connue : `œ` et `æ` ne se décomposent pas en NFD, donc `Œuvre` donne `uvre`. Si tu veux les gérer, il faut une table de remplacement explicite.