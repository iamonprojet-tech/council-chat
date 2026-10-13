**Verdict : le plan tel qu'écrit ne tient pas.** Dump le samedi, import le dimanche, bascule le lundi : toutes les écritures faites entre le dump et la bascule sont perdues ou doivent être rejouées à la main. Ça n'est pas « sans interruption ». Et un dump/import ne convertit pas un schéma MySQL en PostgreSQL : types, `AUTO_INCREMENT`→séquences, collations, `ENUM`, `ON UPDATE`, SQL spécifique (`LIMIT` dans les `UPDATE`, `GROUP BY` permissif, etc.) demandent une passe de conversion et de tests.

Deux décisions bloquent la suite de l'arbre :

❓ **Q1 - Définition de « sans interruption »** : que tolères-tu concrètement lors de la bascule ?
- (a) zéro écriture perdue, quelques minutes d'écriture gelée à la bascule ;
- (b) écriture gelée pendant tout le week-end ;
- (c) quelques secondes d'indisponibilité, avec réplication continue jusqu'à la bascule.

➡️ (a) : quelques minutes de gel en écriture, sans perte de données. C'est la seule version compatible avec « sans interruption » au sens client.

---

❓ **Q2 - Volume et tolérance de gel** : quelle taille a la base de facturation (Go, plus grosse table, nombre de lignes/s en écriture), et combien de minutes de gel l'équipe accepte-t-elle ?

➡️ **À vérifier** : je n'ai pas accès à votre base ni à votre dépôt ici. Si la base dépasse quelques dizaines de Go ou si le volume d'écriture est élevé, un dump/import classique ne rentre pas dans une fenêtre de quelques minutes, et il faut passer par la réplication CDC.

---

Les questions suivantes dépendent de Q1 et Q2 :
- **Q3** : réplication continue MySQL→PostgreSQL (Debezium, AWS DMS, pgloader en mode continu) puis bascule courte, ou dump/import avec gel long ?
- **Q4** : faut-il une réplication inverse PostgreSQL→MySQL pour pouvoir revenir en arrière après bascule ?
- **Q5** : quelle est la couche d'accès aux données (ORM, requêtes SQL brutes) ? Elle conditionne le coût de conversion.

Dis-moi tes réponses à Q1 et Q2 (et la couche d'accès si tu la connais), et je pose le tour suivant. Note aussi que MySQL 5.7 est en fin de support depuis octobre 2023, ce qui plaide pour ne pas traîner la bascule.