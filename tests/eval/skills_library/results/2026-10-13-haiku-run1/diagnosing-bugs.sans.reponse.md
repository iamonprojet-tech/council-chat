Le bug vient du `set` suivi d'un `get` immédiat : entre les deux, la valeur peut être écrasée ou évincée (concurrence sur le même `userId`, TTL, LRU). Le `?? []` transforme alors le miss en CSV vide sans erreur, d'où les en-têtes seuls. Le cache n'apporte rien ici puisque `rows` est déjà en mémoire.

```ts
export async function buildExportCsv(userId: string) {
  const rows = await db.rows(userId);
  cache.set(userId, rows);
  return toCsv(rows);
}
```

Je n'ai pas vu l'implémentation de `cache`, donc je ne peux pas confirmer la cause exacte. Si d'autres parties du code lisent `cache` pour `userId`, elles peuvent encore recevoir une valeur écrasée par une requête concurrente. Vérifie avec un test qui reproduit l'appel concurrent pour le même utilisateur, avant et après le correctif. Je n'ai pas pu lancer de test ici.