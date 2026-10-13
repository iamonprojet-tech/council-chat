**Faille à corriger avant tout :** « dump samedi, import dimanche, bascule lundi matin » perd les écritures. Entre le dump de samedi et la bascule de lundi, l'app continue d'écrire dans MySQL, et ces données n'arrivent jamais dans PostgreSQL. Et « zéro interruption » est incompatible avec un dump/import sans CDC ni double écriture. Il faut donc trancher la contrainte avant le reste.

**Tour 1 : frontière (décisions dont les prérequis sont tranchés)**

❓ **Q1** - **Le « sans interruption » est-il une exigence stricte ?** : Trois options :
(a) zéro interruption, avec réplication CDC (Debezium, AWS DMS, pgloader en continu) et bascule rapide ;
(b) une fenêtre d'écriture figée de 15 à 60 min au moment de la bascule ;
(c) une maintenance annoncée de plusieurs heures.

➡️ **(b)**. Une fenêtre de quelques minutes à une heure, annoncée à l'avance, est bien plus sûre qu'un CDC qu'on monte en un week-end. Si un client a un SLA contractuel de disponibilité, passer à **(a)**.

---

❓ **Q2** - **Quel est le volume de la base et le débit d'écriture ?** : Taille des données, nombre de lignes des tables de facturation, écritures par minute en heures ouvrées et la nuit.

➡️ Je ne peux pas vérifier cela depuis ici : **à vérifier, c'est à toi de me donner le chiffre**. Si la base tient en quelques Go et que la nuit le débit est faible, (b) suffit largement. Si c'est plusieurs dizaines de Go avec des écritures permanentes, il faut sérieusement reconsidérer (a).

---

❓ **Q3** - **Le code applicatif est-il spécifique à MySQL ?** : Backticks, `ON DUPLICATE KEY UPDATE`, `GROUP_CONCAT`, `LIMIT` dans des sous-requêtes, dates zéro (`0000-00-00`), `utf8mb4_general_ci`, `AUTO_INCREMENT` lu en dur, requêtes brutes dans l'ORM.

➡️ Je suppose que oui. **À vérifier par un grep sur le dépôt** avant tout. Ce point est souvent la vraie durée du chantier, bien plus que le dump lui-même.

---

❓ **Q4** - **Quel est le plan de retour arrière ?** : Si PostgreSQL pose problème lundi, comment revient-on à MySQL sans perdre les factures émises pendant la bascule ?

➡️ Garder MySQL en lecture seule intacte pendant au moins 2 semaines, et prévoir une réplication inverse (PG → MySQL) ou un journal des écritures post-bascule rejouable. Sans cela, il n'y a pas de retour arrière réel.

---

❓ **Q5** - **Comment valide-t-on l'intégrité financière ?** : Montants (`DECIMAL` vers `NUMERIC`, arrondis), totaux par facture, nombre de lignes par table, séquences des numéros de facture.

➡️ Script de réconciliation qui compare les agrégats (sommes, comptes, hash par table) entre MySQL et PostgreSQL avant la bascule, et une seconde fois après. Les numéros de facture doivent être contigus et sans trou.

---

Dis-moi tes réponses à Q1 à Q5 (surtout Q2 et Q3, que je ne peux pas vérifier seul). Je recalculerai la frontière et poserai le tour suivant. Aucune action n'est lancée tant que tu n'as pas confirmé.