Je n'ai pas d'outil d'écriture ni d'exécution dans cette session, donc les fichiers ci-dessous ne sont pas écrits ni testés. Ordre TDD : d'abord le test, puis l'implémentation.

**`slugify.test.ts`** (rouge d'abord, seam = `slugify` exportée)

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from './slugify.ts';

test('met en minuscules et sépare les mots par un tiret', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});

test('retire les accents', () => {
  assert.equal(slugify('Élève à Paris'), 'eleve-a-paris');
});

test('remplace une suite de caractères non alphanumériques par un seul tiret', () => {
  assert.equal(slugify('a___b'), 'a-b');
  assert.equal(slugify('Ça coûte 5 €'), 'ca-coute-5');
});

test('supprime les tirets en début et en fin', () => {
  assert.equal(slugify('  --Déjà vu!!  '), 'deja-vu');
});

test('conserve les chiffres', () => {
  assert.equal(slugify('Route 66'), 'route-66');
});

test('renvoie une chaîne vide si rien d\'alphanumérique ne reste', () => {
  assert.equal(slugify(''), '');
  assert.equal(slugify('!!!'), '');
});
```

**`slugify.ts`** (vert)

```ts
export function slugify(titre: string): string {
  return titre
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
```

**Lancer les tests :** `node --test` (Node ≥ 23.6 gère le TypeScript nativement ; sur une version plus ancienne, `npx tsx --test`).

Choix que j'ai faits :
- Sortie ASCII uniquement (`[a-z0-9]`). Les lettres sans décomposition Unicode, comme `ß` ou `œ`, deviennent des tirets. Si tu veux garder les lettres non latines, il faut remplacer `[^a-z0-9]` par `[^\p{L}\p{N}]` avec le flag `u`. Dis-moi lequel tu veux.
- Les tests utilisent des valeurs attendues littérales, pas un recalcul de la même logique.