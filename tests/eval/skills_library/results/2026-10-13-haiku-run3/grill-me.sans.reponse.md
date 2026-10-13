Ton plan ne tient pas tel quel. Il contient une contradiction : un dump le samedi puis un import le dimanche ne donne pas « sans interruption ». Toutes les écritures faites entre le dump et la bascule seraient perdues, ou il faudrait geler l'application pendant tout le week-end.

**Problèmes principaux**
- **Pas de delta.** Il faut un mécanisme de synchronisation continue (CDC type Debezium, ou un outil de réplication) pour rattraper les écritures pendant la copie. Sans ça, le « sans interruption » est faux.
- **Différences de SQL.** Il faut vérifier au moins : `ON DUPLICATE KEY UPDATE`, `REPLACE INTO`, `GROUP_CONCAT`, backticks, guillemets doubles, dates `0000-00-00`, `TINYINT(1)`, collations et sensibilité à la casse, et les conversions implicites que MySQL tolère et PostgreSQL refuse.
- **Séquences.** Les `AUTO_INCREMENT` doivent être recalés en `setval` après import, sinon collisions dès le premier insert.
- **Facturation.** Tu dois réconcilier par table : nombre de lignes, sommes des montants, totaux par jour, numérotation des factures. Les types `DECIMAL` et les fuseaux horaires doivent être vérifiés, pas supposés.
- **Webhooks en vol** (paiement, Stripe, etc.) pendant la bascule : risque de doublons ou de pertes si l'idempotence n'est pas garantie.
- **Rollback.** Après bascule sur PostgreSQL, revenir sur MySQL impose soit une synchro inverse, soit d'accepter la perte des écritures récentes. Ça doit être décidé avant, pas pendant.

**Ce que je ferais à la place**
1. Inventaire : taille de la base, nombre de requêtes SQL spécifiques à MySQL dans le code, ORM utilisé.
2. Question de fond : PostgreSQL 16 est-il nécessaire maintenant ? MySQL 5.7 est en fin de vie depuis octobre 2023, donc une mise à niveau vers MySQL 8.4 règle l'urgence de sécurité avec beaucoup moins de risque. La migration vers PostgreSQL peut venir après, sur un calendrier posé.
3. Si PostgreSQL reste l'objectif : import initial plusieurs jours avant, synchro continue, validation par réconciliation, répétitions en staging chronométrées (au moins deux ou trois passes).
4. Bascule : gel court en écriture (quelques minutes, à mesurer en répétition) pour le dernier delta, puis bascule de configuration. Un zéro coupure strict demande du double-écriture applicatif, c'est nettement plus cher et plus risqué.
5. Fenêtre : nuit en semaine à faible trafic, pas lundi matin. MySQL reste en lecture seule comme filet de sécurité pendant plusieurs jours.

Pour aller plus loin, il me faut la taille de la base, le volume d'écritures par minute, l'ORM, et la durée d'interruption que tu acceptes (quelques minutes, ou zéro réel).