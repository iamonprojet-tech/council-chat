---
name: tdd
description: "Développement piloté par les tests. À utiliser quand l'utilisateur veut construire une fonctionnalité ou corriger un bug en commençant par les tests, parle de « red-green-refactor » ou veut des tests d'intégration."
license: MIT
metadata:
  pack: ingenieur
  source: https://github.com/mattpocock/skills
  source_path: "skills/engineering/tdd/SKILL.md (+ tests.md, mocking.md)"
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française ; tests.md et mocking.md intégrés en fin de skill (boby n'injecte pas les fichiers annexes) ; la skill codebase-design, non importée, est remplacée par son vocabulaire minimal ; GLOSSARY.md et ADR restent des conventions facultatives"
---

# Développement piloté par les tests

Le TDD, c'est la boucle rouge → vert. Cette skill est la référence qui fait produire à cette boucle des tests qui valent d'être gardés : ce qu'est un bon test, où vont les tests, les anti-patterns et les règles de la boucle. Chaque section s'applique à chaque cycle : consulte-les avant et pendant la boucle, pas après.

En explorant le code, lis `GLOSSARY.md` (s'il existe) pour que les noms de tests et le vocabulaire des interfaces collent au langage métier du projet, et respecte les ADR (décisions d'architecture, s'il y en a) de la zone que tu touches.

## Ce qu'est un bon test

Les tests vérifient le comportement à travers les interfaces publiques, pas les détails d'implémentation. Le code peut changer du tout au tout ; les tests ne devraient pas. Un bon test se lit comme une spécification : « l'utilisateur peut payer avec un panier valide » dit exactement quelle capacité existe, et il survit aux refactorisations parce qu'il ne se soucie pas de la structure interne.

Voir « Exemples » et « Quand utiliser des doublures » plus bas.

## Seams : où vont les tests

Un **seam** est la frontière publique où tu testes : l'interface où tu observes le comportement sans entrer à l'intérieur. Les tests vivent aux seams, jamais contre les entrailles.

**Ne teste qu'aux seams convenus d'avance.** Avant d'écrire le moindre test, écris les seams visés et fais-les confirmer par l'utilisateur. Aucun test n'est écrit sur un seam non confirmé. On ne peut pas tout tester : convenir des seams d'abord, c'est ce qui fait porter l'effort de test sur les chemins critiques et la logique complexe plutôt que sur chaque cas limite.

Demande : « Quelle est l'interface publique, et quels seams devons-nous tester ? » Donne pour chaque seam proposé une note d'une ligne sur ce qu'il attrape et ce qu'il laisse passer.

Quand la forme de cette interface est elle-même en question (profondeur du module, place du seam, ce que l'interface doit exposer), raisonne avec ce vocabulaire : un **module** a une **interface** (ce que l'appelant doit savoir) et une implémentation ; il est **profond** quand une petite interface cache beaucoup de comportement ; un **adaptateur** isole une dépendance externe derrière une interface à toi. C'est une référence à consulter, pas une séance à mener.

## Anti-patterns

- **Couplé à l'implémentation** : simule des collaborateurs internes, teste des méthodes privées, ou vérifie par un canal détourné (interroger la base au lieu de passer par l'interface). Le signe : le test casse quand tu refactorises alors que le comportement n'a pas changé.
- **Tautologique** : l'assertion recalcule la valeur attendue comme le fait le code (`expect(add(a, b)).toBe(a + b)`, un instantané dérivé à la main de la même façon, une constante comparée à elle-même) ; il passe par construction et ne peut jamais contredire le code. Les valeurs attendues doivent venir d'une source de vérité indépendante : un littéral connu, un exemple calculé, la spec.
- **Découpage horizontal** : écrire tous les tests d'abord, puis toute l'implémentation. Des tests en masse vérifient un comportement _imaginé_ : tu testes la _forme_ des choses plutôt que le comportement visible, les tests deviennent insensibles aux vrais changements, et tu figes la structure des tests avant de comprendre l'implémentation. Travaille plutôt en **tranches verticales** : un test → une implémentation → on recommence, chaque test étant une **balle traçante** qui répond à ce que le cycle précédent a appris.

## Règles de la boucle

- **Rouge avant vert.** Écris d'abord le test qui échoue, puis juste assez de code pour le faire passer. N'anticipe pas les tests futurs, n'ajoute pas de fonctionnalité spéculative.
- **Une tranche à la fois.** Un seam, un test, une implémentation minimale par cycle.
- **La refactorisation ne fait pas partie de la boucle.** Elle appartient à l'étape de revue (voir la skill `code-review`), pas au cycle d'implémentation rouge → vert.

## Exemples

Bon test, de style intégration, à travers les vraies interfaces :

```typescript
// BON : teste un comportement observable
test("l'utilisateur peut payer avec un panier valide", async () => {
  const cart = createCart();
  cart.add(product);
  const result = await checkout(cart, paymentMethod);
  expect(result.status).toBe("confirmed");
});
```

Il teste ce qui compte pour l'appelant, n'utilise que l'API publique, survit aux refactorisations internes, décrit le QUOI et pas le COMMENT, une seule assertion logique par test.

Mauvais tests : simuler des collaborateurs internes, tester des méthodes privées, compter les appels ou vérifier leur ordre, casser à la refactorisation sans changement de comportement, un nom qui décrit le COMMENT, vérifier par un moyen externe au lieu de l'interface :

```typescript
// MAUVAIS : contourne l'interface pour vérifier
test("createUser enregistre en base", async () => {
  await createUser({ name: "Alice" });
  const row = await db.query("SELECT * FROM users WHERE name = ?", ["Alice"]);
  expect(row).toBeDefined();
});

// BON : vérifie à travers l'interface
test("createUser rend l'utilisateur récupérable", async () => {
  const user = await createUser({ name: "Alice" });
  const retrieved = await getUser(user.id);
  expect(retrieved.name).toBe("Alice");
});

// MAUVAIS (tautologique) : attendu recalculé comme le code
expect(calculateTotal(items)).toBe(items.reduce((s, i) => s + i.price, 0));
// BON : littéral indépendant
expect(calculateTotal([{ price: 10 }, { price: 5 }])).toBe(15);
```

## Quand utiliser des doublures

Ne simule (mock) qu'aux **frontières du système** : API externes (paiement, e-mail…), bases de données (parfois ; préfère une base de test), le temps et l'aléatoire, le système de fichiers (parfois). Ne simule pas tes propres classes ou modules, ni les collaborateurs internes, ni rien de ce que tu contrôles.

Aux frontières, conçois des interfaces faciles à simuler : injecte les dépendances externes au lieu de les créer en interne (`processPayment(order, paymentClient)` plutôt qu'un `new StripeClient(...)` caché), et préfère des interfaces de type SDK, une fonction par opération externe (`getUser`, `getOrders`, `createOrder`), à un `fetch` générique : chaque doublure renvoie une seule forme, sans logique conditionnelle dans la mise en place du test, on voit quels points d'accès un test exerce, et le typage suit chaque point d'accès.
