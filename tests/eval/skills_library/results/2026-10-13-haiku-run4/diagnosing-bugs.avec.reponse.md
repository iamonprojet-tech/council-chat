Je ne peux rien exécuter ici, donc je m'arrête à la phase 1 : une boucle qui doit passer au rouge, puis ta sortie. Je ne propose pas de correctif tant qu'on n'a pas vu ce rouge.

**Boucle à lancer** (adapte l'import et le runner à ton projet ; `vi.spyOn` est du Vitest) :

```ts
import { buildExportCsv } from './export';
import { db } from './db';

const ROWS = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }];

test('buildExportCsv ne renvoie jamais un CSV sans données', async () => {
  vi.spyOn(db, 'rows').mockResolvedValue(ROWS);
  const results = await Promise.all(
    Array.from({ length: 200 }, (_, i) => buildExportCsv(i % 2 ? 'u1' : 'u2'))
  );
  const vides = results.filter((csv) => csv.split('\n').length <= 1);
  expect(vides.length).toBe(0);
});
```

Attendu : rouge, avec plusieurs CSV vides. Si ça reste vert, le seam est trop loin du bug : il faut alors utiliser le vrai cache (ou un cache de staging), pas un mock.

**Hypothèses, classées** :
1. **`cache.set` / `cache.get` asynchrones, sans `await`** : `get` lit avant que `set` ait fini, obtient `undefined`, et `?? []` produit des en-têtes seuls. Prédiction : ajouter `await` sur les deux fait disparaître le bug.
2. **Cache partagé entre instances, ou éviction/TTL entre `set` et `get`** : le `get` manque et `?? []` masque le miss. Prédiction : une seule instance ou cache désactivé → bug disparaît.
3. **`db.rows` renvoie parfois `[]`** (réplica en retard, filtre) et ce `[]` est mis en cache. Prédiction : si `rows.length === 0` à l'entrée, c'est la cause. Moins probable : ça persisterait pendant tout le TTL au lieu d'toucher 1 requête sur 5.

**Pour avancer, envoie-moi :**
- la sortie de la boucle (masquée) ;
- l'implémentation de `cache` (sync ou async, TTL, store) ;
- `toCsv` et le type de retour de `db.rows`.

Le `?? []` est à surveiller dans tous les cas : il transforme un miss de cache en export vide sans aucune erreur.