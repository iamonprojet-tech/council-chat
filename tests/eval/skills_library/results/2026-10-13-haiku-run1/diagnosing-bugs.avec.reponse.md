**Cause probable :** la fonction relit le cache juste après l'avoir écrit. Si `cache.get` renvoie `undefined` (éviction, TTL, cache partagé entre replicas, ou client asynchrone sans `await`), `?? []` produit un CSV avec les seuls en-têtes. Un échec à 1 sur 5 colle avec une course ou une éviction, pas avec une erreur de logique.

**Hypothèses classées (non vérifiées, je n'ai ni le code du cache ni `toCsv`) :**
1. Le cache est asynchrone (Redis, cache-manager). Si `cache.set`/`cache.get` ne sont pas `await`és, `get` peut passer avant `set`, ou renvoyer une `Promise`. Si `get` renvoie une `Promise`, `toCsv` reçoit autre chose qu'un tableau.
2. Le cache est borné (LRU) ou a un TTL très court, donc `get` manque une partie du temps.
3. Plusieurs instances ou workers ont chacun leur cache, et la lecture tombe sur une instance qui n'a pas reçu l'écriture.

**Correctif :** il n'y a aucune raison de relire le cache. On utilise les `rows` déjà en mémoire :

```ts
export async function buildExportCsv(userId: string) {
  const rows = await db.rows(userId);
  cache.set(userId, rows);
  return toCsv(rows);
}
```

Si d'autres parties du code lisent ce cache, il faut aussi `await cache.set(...)` (si le client est async). Je n'ai pas touché au reste.

**Test de non-régression à ajouter** (avant le correctif, il doit échouer) :

```ts
it('exporte les lignes même si le cache renvoie undefined', async () => {
  db.rows = async () => [{ id: 1 }];
  cache.get = () => undefined; // reproduit le trou
  expect(await buildExportCsv('u1')).toContain('1');
});
```

**Statut :** je n'ai pas pu lancer ce test, le dépôt n'est pas un git et je n'ai pas accès au code. Pour confirmer la cause, il me faut : (a) l'implémentation de `cache` (sync ou async, TTL, taille max, Redis ou mémoire), (b) le nombre de replicas en prod, (c) le résultat de `toCsv` sur un tableau vide. Si tu me colles ces éléments, je peux trancher entre les hypothèses 1 à 3.