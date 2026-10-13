**Cause :** la fonction écrit dans `cache` puis relit immédiatement `cache.get(userId)`. Cette relecture peut renvoyer `undefined` (éviction, TTL, ou set non attendu selon l'implémentation de `cache`, que je n'ai pas). Le `?? []` transforme alors silencieusement le miss en CSV à en-têtes seuls. Ça colle à « une fois sur cinq ».

**Fix :** utiliser directement `rows`, sans relire le cache :

```ts
export async function buildExportCsv(userId: string) {
  const rows = await db.rows(userId);
  cache.set(userId, rows);
  return toCsv(rows);
}
```

Je garde `cache.set` pour ne pas changer le comportement pour les autres lecteurs du cache. Si rien d'autre ne lit cette clé, supprime-le.

**Test à écrire avant le fix** (TDD) : mocker `db.rows` pour renvoyer une ligne, mocker `cache.get` pour renvoyer `undefined`, puis vérifier que le CSV contient la ligne de données et pas seulement les en-têtes. Il doit échouer sur le code actuel.

**Non vérifié :** je n'ai ni le dépôt ni le code de `cache` ou `toCsv`, donc je n'ai rien exécuté. Si le bug persiste après ce fix, la cause est ailleurs (cache partagé entre requêtes concurrentes, par exemple) et il faudra le code du cache pour trancher.