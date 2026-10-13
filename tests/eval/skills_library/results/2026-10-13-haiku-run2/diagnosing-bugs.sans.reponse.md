Le bug vient de la relecture depuis le cache. `buildExportCsv` écrit `rows` dans `cache`, puis relit `cache.get(userId)`. Si cette relecture renvoie `undefined` (entrée expirée, évincée, set asynchrone non attendu, ou cache partagé entre instances), `toCsv([])` produit des en-têtes seuls. Ça colle avec un échec sur cinq en prod, mais je ne vois ni l'implémentation de `cache` ni `db`, donc c'est une déduction, pas une certitude.

Correctif minimal : utiliser directement `rows`.

```ts
export async function buildExportCsv(userId: string) {
  const rows = await db.rows(userId);
  cache.set(userId, rows);
  return toCsv(rows);
}
```

Si `cache.set` retourne une Promise dans ton implémentation, ajoute `await` devant. Sinon l'écriture peut ne pas être terminée au moment d'autres lectures.

Je n'ai pas lancé de test : je n'ai pas accès au repo. Pour verrouiller la régression, un test qui fait échouer l'ancien code suffit : mock de `cache.get` renvoyant `undefined`, puis assertion que le CSV contient les lignes de `db.rows`. Dis-moi le framework de test et je l'écris.

Question à vérifier de ton côté : qu'est-ce qui a changé dans `cache` mardi (TTL, taille max, passage à un store externe) ? Ça confirmerait la cause exacte, mais le correctif ci-dessus est bon dans tous les cas.