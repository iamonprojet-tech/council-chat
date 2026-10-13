Je ne peux rien exécuter ici, donc je m'arrête à la phase 1 de la procédure : la boucle de reproduction. Je ne propose pas de correctif tant que tu n'as pas vu la boucle passer au rouge.

**Hypothèses classées** (à départager par la boucle)

1. **Miss de cache entre `set` et `get`** (TTL, éviction LRU, ou `cache` partagé entre requêtes). Si c'est vrai, `cache.get` renvoie `undefined`, `?? []` produit un CSV d'en-têtes seuls, et l'erreur est silencieuse. Prédiction : réduire le TTL à quelques ms ou forcer une éviction fait apparaître le CSV vide à coup sûr.
2. **Requêtes concurrentes pour le même `userId`.** Une requête écrase le cache d'une autre avec un résultat vide ou différent. Prédiction : lancer N appels parallèles pour un même user fait apparaître des sorties vides.
3. **`db.rows` renvoie `[]` de façon transitoire** (replica en retard, pool épuisé, timeout avalé). Prédiction : instrumenter `rows.length` à la sortie de `db.rows` montre des `0` quand le CSV est vide.

Le `?? []` est ce qui rend le bug silencieux. C'est un point à garder en tête pour la phase 5.

**Boucle à lancer** (suppose que `db.rows` et `cache` peuvent être remplacés en test ; je n'ai pas vu leur implémentation)

```ts
import { buildExportCsv } from './export'

it('ne renvoie jamais un CSV vide quand des lignes existent', async () => {
  db.rows = async () => [{ id: 1 }, { id: 2 }]
  const results = await Promise.all(
    Array.from({ length: 200 }, () => buildExportCsv('u-1'))
  )
  const empty = results.filter(csv => csv.split('\n').length <= 1)
  expect(empty).toHaveLength(0)
})
```

Elle doit échouer sur le bug. Si elle passe, la cause n'est pas la concurrence ; passe alors à la reproduction en prod (hypothèse 3).

**Ce qui me manque pour resserrer la boucle :**
- L'implémentation de `cache` (lib, TTL, scope module ou par requête).
- Le code de `db.rows`.
- Un extrait de logs prod (masqués) avec `userId`, timestamp et nombre de lignes, si tu peux les sortir.

Lance le test et colle-moi la sortie, ou dis-moi si tu veux que je reprenne avec les fichiers.