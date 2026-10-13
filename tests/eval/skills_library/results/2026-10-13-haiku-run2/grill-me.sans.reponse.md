**Verdict : le plan ne tient pas tel quel.** Il contredit ses deux contraintes.

1. **« Sans interruption » est incompatible avec « dump samedi, bascule lundi ».** Toutes les écritures faites entre le dump de samedi et la bascule de lundi (nouvelles factures, paiements, avoirs) sont absentes de PostgreSQL, ou divergent de MySQL si l'ancienne base reste ouverte. Pour un vrai zéro coupure, il faut une réplication continue (CDC via binlog ROW, par exemple Debezium ou AWS DMS, à valider sur votre stack) jusqu'à la bascule.

2. **C'est de la facturation.** Une erreur silencieuse de montant ou de doublon de paiement coûte plus cher qu'une coupure de 20 minutes. Le plan ne prévoit aucune vérification : comptages par table, sommes des montants par facture et par client, contrôle des soldes.

**Pièges MySQL 5.7 → PG16 à traiter avant tout :**
- Dates zéro (`0000-00-00`) : refusées par PostgreSQL.
- `TINYINT(1)` vs `boolean`, `ENUM`, `UNSIGNED`, `utf8` (3 octets) vs `utf8mb4`.
- `AUTO_INCREMENT` : il faut recaler les séquences après import, sinon collisions à la première insertion.
- `ON DUPLICATE KEY UPDATE`, `IFNULL`, backticks, `LIMIT` dans les requêtes applicatives, plus le niveau d'isolation par défaut différent.
- Triggers, procédures stockées, events MySQL : à réécrire, pas à migrer tels quels.
- Le rollback : une fois les écritures sur PG, revenir sur MySQL sans perte exige une réplication inverse. Sans elle, le rollback perd les données du jour.

**Plan que je recommande :**
1. **Inventaire (cette semaine) :** taille de la base, débit d'écriture, ORM, procédures/triggers, dépendances (webhooks Stripe, exports comptables).
2. **Répétition :** au moins deux migrations complètes sur staging, avec chronométrage réel du dump, de l'import et des index.
3. **Réplication continue** jusqu'à la bascule, en shadow read sur PG pendant 2 à 4 semaines, avec script de réconciliation qui doit donner zéro écart.
4. **Bascule :** fenêtre de gel en écriture courte (5 à 15 min, heure creuse), réconciliation, go/no-go écrit, puis bascule.
5. **Rollback :** réplication inverse ou fenêtre de rollback documentée et testée.

Si l'objectif est de tenir un week-end, la seule version honnête est : **fenêtre de maintenance planifiée et annoncée** (ce qui abandonne « sans interruption »), répétée au moins deux fois, avec réconciliation et rollback testés. Vous devez trancher entre ces deux options.

**Question pour avancer :** quelle est la raison de migrer maintenant (fin de support de MySQL 5.7, ou autre) ? Cela fixe la date limite réelle et donc la marge pour le plan progressif.