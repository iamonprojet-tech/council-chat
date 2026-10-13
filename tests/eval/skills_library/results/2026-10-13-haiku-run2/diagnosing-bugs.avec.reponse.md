Je ne peux pas exécuter de commande ici, donc je m'arrête à la phase 1 : pas de correctif tant qu'on n'a pas vu la boucle rougir.

**Hypothèses, classées**

1. **Le cache ne renvoie pas ce qui vient d'être écrit.** Si `cache` est un client async (Redis, memcached) et que `set` n'est pas `await`é, `get` peut lire avant l'écriture ou une valeur absente. Prédiction : ajouter `await` sur `cache.set` ou lire `rows` directement fait disparaître le bug.
2. **Le cache a une éviction ou un TTL trop court, ou une taille max.** Un LRU à capacité faible peut évincer la clé entre `set` et `get` sous charge. Prédiction : le bug disparaît avec un cache sans éviction, et apparaît plus souvent quand plusieurs exports tournent en même temps.
3. **`db.rows` renvoie parfois `[]` ou `undefined`.** Un replica en retard, un filtre ou un timeout avalé suffit. Le cache n'y serait pour rien, et le `?? []` masque l'erreur. Prédiction : le bug est présent dans les logs de `db.rows` avec un résultat vide, et disparaît si on journalise le nombre de lignes avant le `set`.

**Boucle à lancer** (à adapter : le nom du paramètre `userId` et l'auth sont des suppositions)

```bash
#!/usr/bin/env bash
# usage: BASE_URL=... TOKEN=... USER_ID=... ./repro-export.sh
# Les secrets restent dans l'environnement, rien n'est affiché.
ok=0; empty=0
for i in $(seq 1 100); do
  lines=$(curl -s -H "Authorization: Bearer $TOKEN" \
    "$BASE_URL/api/export?userId=$USER_ID" | wc -l)
  if [ "$lines" -le 1 ]; then empty=$((empty+1)); else ok=$((ok+1)); fi
done
echo "ok=$ok empty=$empty"
```

Le critère : `empty` doit être non nul sur ce bug (on attend environ 20 sur 100). Si la sortie est `empty=0`, la boucle ne reproduit pas le bug et il faut la changer avant de continuer.

**Ce qu'il me faut pour resserrer la boucle et départager les hypothèses**

- Le type de `cache` (Map, lru-cache, Redis, autre) et sa configuration (TTL, `max`).
- Le retour de `db.rows` quand il est vide : est-ce `[]` ou une erreur avalée ?
- Le nombre d'instances en production (un cache en mémoire par instance avec un load balancer peut aussi expliquer des réponses vides).
- Une sortie de la boucle, masquée (`<MASQUÉ>` pour les tokens et en-têtes).