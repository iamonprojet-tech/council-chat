Le bug vient du round-trip `cache.set` puis `cache.get`. Entre les deux, une autre requête concurrente pour le même `userId`, ou une éviction TTL/LRU, peut vider ou remplacer l'entrée. `cache.get` renvoie alors `undefined`, et `?? []` produit un CSV avec en-têtes seuls. Ça colle avec « une fois sur cinq » sous charge.

Correction : utiliser directement `rows`, sans relire le cache.

```ts
export async function buildExportCsv(userId: string) {
  const rows = await db.rows(userId);
  cache.set(userId, rows);
  return toCsv(rows);
}
```

Si `cache` n'a pas d'autre usage dans cette fonction, la ligne `cache.set` ne sert plus à rien ici. Je la garde car je ne connais pas les autres lecteurs du cache.

Test de non-régression (écrit avant le fix, il doit échouer sur l'ancien code) : un cache qui renvoie `undefined` au `get` simule l'éviction.

```ts
it('ne renvoie pas un CSV vide si le cache est évincé entre set et get', async () => {
  db.rows = async () => [{ id: 1 }];
  cache.get = () => undefined;
  const csv = await buildExportCsv('u1');
  expect(csv).toContain('1');
});
```

Limites : je n'ai pas vu l'implémentation de `cache`, `toCsv` ni les logs de production. Je n'ai pas pu lancer ce test. Pour confirmer la cause, il faut vérifier la politique d'éviction (TTL/taille) et si `cache` est partagé entre requêtes.