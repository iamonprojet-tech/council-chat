**Le plan ne tient pas tel quel. Il contredit ton exigence "sans interruption".**

- **Dump samedi → import dimanche → bascule lundi** : entre le dump et la bascule, toutes les écritures faites sur MySQL (nouvelles factures, paiements, avoirs) sont perdues ou doivent être rejouées à la main. Soit tu geles les écritures (= interruption), soit tu as un réplicateur de changements (CDC) qui synchronise en continu jusqu'à la bascule.
- **Facturation = données financières.** Sans rapprochement vérifiable (nombre de lignes par table, sommes de montants par période, somme des soldes clients, checksums), tu ne peux pas savoir si la migration est correcte. Le prévoir avant, pas après.
- **Différences MySQL 5.7 → PG 16 qui cassent souvent en silence** :
  - dates `0000-00-00` et `TIMESTAMP` (fuseau, plage) ;
  - `utf8` (3 octets) vs `utf8mb4` et collations (tri, égalité insensible à la casse) ;
  - `TINYINT(1)` booléens, `ENUM`, colonnes `UNSIGNED` ;
  - `AUTO_INCREMENT` → séquences à réinitialiser au `MAX(id)+marge` ;
  - requêtes du code ORM/SQL brut (guillemets backtick, `GROUP BY` non strict en MySQL, casts implicites) ;
  - montants : vérifier `DECIMAL` précision/échelle, pas de `FLOAT`.
- **Intégrations** : webhooks Stripe/paiement, jobs cron, réplicas de lecture, outils de BI : ils doivent pointer sur la bonne base au bon moment, sinon double facturation ou événements perdus.

**Ce que je ferais à la place :**

1. **Préparation (2 à 4 semaines)** : schéma PG, adaptations du code, tests d'intégration sur une copie de prod. Outils possibles : pgloader pour la reprise initiale, Debezium ou AWS DMS pour la réplication continue. Je n'ai pas vérifié les versions actuelles de ces outils ni leur compatibilité exacte avec MySQL 5.7, à confirmer avant de choisir.
2. **Répétitions** : au moins 2 ou 3 migrations à blanc chronométrées, avec le script de rapprochement.
3. **Bascule** : une fenêtre de maintenance courte (15 à 60 min) en creux de trafic, pas le lundi matin. Mode lecture seule, attente que le CDC rattrape le retard, vérification, bascule de la config.
4. **Retour arrière** : garder MySQL en écriture possible plusieurs jours, ou un CDC PG → MySQL, pour pouvoir revenir sans perte.
5. **Critères de go/no-go** écrits à l'avance : écart zéro sur les totaux, temps de bascule mesuré, erreurs applicatives sous seuil.

**Le point à trancher avec toi :** « sans interruption » est-il une vraie contrainte client (SLA contractuel) ou une intention ? Si c'est une vraie contrainte, le plan ci-dessus reste nécessaire mais avec une bascule quasi transparente, et le budget/temps grimpe. Si une fenêtre de maintenance de 30 min est acceptable, la migration est beaucoup plus simple et plus sûre.