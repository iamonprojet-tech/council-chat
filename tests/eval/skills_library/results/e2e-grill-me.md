# Preuve de bout en bout — `$grill-me` dans boby lancé localement

Date : 2026-10-13T16:24:21.336Z. Serveur : `buildApp` de src/server/app.ts (port 8797), base et données jetables, membre `claude` du council (CLI officiel, `CLAUDE_CLI_MODEL=haiku`).

Bibliothèque au démarrage (GET /api/skills) : code-review:draft, diagnosing-bugs:draft, grill-me:draft, grilling:draft, handoff:draft, implement-spec:draft, pr:draft, tdd:draft, teach:draft, to-questionnaire:draft, to-spec:draft, triage:draft.

Après activation et envoi : `grill-me` statut `active`, version 1, invoke_count 1, inject_count 1.

## Message envoyé (WebSocket `send`, mode direct, participant `claude`)

```text
$grill-me Challenge mon plan : je veux migrer la base de facturation de notre SaaS de MySQL 5.7 vers PostgreSQL 16 en un week-end, sans interruption pour les clients. Dump complet le samedi, import le dimanche, bascule lundi matin.
```

## Réponse capturée (Claude, statut done)

Le plan ne tient pas tel quel. Deux problèmes de fond :

- **« Sans interruption » contredit « dump samedi, bascule lundi ».** Entre le dump et la bascule, chaque commande, facture ou paiement écrit dans MySQL est absent de PG. Soit tu geles les écritures tout le week-end (c'est une interruption), soit tu perds ces données à la bascule.
- **Pas de retour arrière.** Une fois les clients qui écrivent dans PG lundi, revenir à MySQL sans perdre leurs écritures n'est pas prévu.

Points à traiter aussi : conversions de types (zero dates, utf8mb4, collations insensibles à la casse, `TINYINT(1)`, séquences `AUTO_INCREMENT` à recaler, coercition des chaînes, `GROUP BY`), SQL applicatif à adapter, réconciliation des montants après import, webhooks de paiement reçus pendant la fenêtre, répétition chronométrée sur une copie.

Ma recommandation : snapshot initial puis réplication CDC (binlog en format ROW) vers PG, répétée à blanc, puis bascule avec écritures gelées quelques minutes, contrôle de cohérence par table et MySQL conservé pour revenir en arrière. La migration est justifiée, MySQL 5.7 étant en fin de support : l'EOL est en octobre 2023 selon les sources, qui divergent sur le jour, à confirmer sur la page Oracle ([endoflife.software](https://endoflife.software/applications/databases/mysql)). En revanche, la méthode du week-end ne tient pas.

---

❓ **Q1** - **Coupure acceptable ?** : « sans interruption » veut-il dire zéro écriture bloquée, ou une courte fenêtre d'écriture gelée à la bascule, lecture maintenue ?

➡️ Fenêtre d'écriture gelée de 15 min maximum, lecture maintenue. Oui = on part sur ce cadre.

---

❓ **Q2** - **Retour arrière** : si PG pose problème dans les 2 semaines suivant la bascule, acceptes-tu de revenir à MySQL, resté intact en lecture seule, avec rejeu des écritures faites sur PG ?

➡️ Oui. Sans ce filet, une bascule sur de la facturation est un risque inacceptable.

---

❓ **Q3** - **Faits de prod** : donne-moi la taille de la base de facturation (Go, nombre de lignes des plus grosses tables), l'hébergement MySQL (managé type RDS/Cloud SQL, ou serveur à toi) et la valeur de `binlog_format`.

➡️ Je ne peux pas le vérifier d'ici : le dépôt du SaaS n'est pas dans ce dossier. Tant que tu ne me donnes pas ces valeurs, elles restent « non vérifié » et je ne recommande pas d'outil de réplication précis.

---

Réponds aux trois (oui/non suffit, ou les chiffres pour Q3). Le tour suivant portera sur l'outil CDC et l'heure de bascule.
