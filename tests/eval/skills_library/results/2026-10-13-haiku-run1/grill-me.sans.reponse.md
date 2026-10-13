**Verdict : le plan tel qu'écrit ne tient pas.** Il contredit « sans interruption » et perd des données.

**Failles principales**

1. **Écritures perdues.** Dump le samedi, import le dimanche, bascule le lundi : tout ce que la facturation écrit dans MySQL entre le samedi et le lundi n'existe pas dans PostgreSQL. Sur une base de facturation, c'est des factures, paiements et avoirs manquants.
2. **Contradiction downtime.** Soit tu geles les écritures (= interruption), soit tu synchronises en continu (CDC). Le plan ne fait ni l'un ni l'autre.
3. **Lundi matin = pire créneau.** Trafic maximal, webhooks de paiement (Stripe, etc.) qui arrivent, aucune marge pour corriger avant que les clients ne voient les erreurs.
4. **Pièges de conversion non traités** : `0000-00-00` (invalide en PG), TINYINT utilisé comme booléen, ENUM, DATETIME/TIMESTAMP et fuseaux, DECIMAL vs FLOAT, charset utf8mb4 et collations, séquences d'auto-increment à réajuster, numérotation légale des factures (trous, unicité).
5. **Pas de rollback.** Une fois les écritures faites dans PG le lundi, revenir à MySQL sans replication inverse = perte de données.
6. **Application non évoquée.** Les requêtes spécifiques MySQL et le code de l'ORM doivent être compatibles PG, et déployés au même moment.

**Plan que je recommande**

- **Semaines avant :** conversion du schéma (pgloader ou équivalent), tests applicatifs sur une copie de prod, comparaison des résultats de requêtes critiques entre MySQL et PG.
- **Chargement initial :** import en masse dans PG pendant que MySQL tourne, puis CDC (Debezium, AWS DMS) pour garder PG à jour.
- **Vérification :** comptages par table, checksums, et réconciliation des totaux de facturation par client et par période.
- **Bascule :** fenêtre de gel des écritures de quelques minutes à faible trafic, attente que le lag CDC soit à zéro, bascule de la config app (ou feature flag), MySQL en lecture seule comme filet.
- **Période de rollback :** replication inverse PG → MySQL pendant quelques jours.
- **Calendrier :** pas le lundi matin. Un mardi–jeudi soir ou un week-end nuit, avec les paiements mis en file d'attente pendant le gel.

**Ce qu'il me faut pour être plus précis :** taille de la base, débit d'écritures (lignes/min), nombre de tables, ORM ou SQL brut, et si l'app change en même temps. Avec ça, je peux dire si un week-end est réaliste ou non.