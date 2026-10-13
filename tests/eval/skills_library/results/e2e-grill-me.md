# Preuve de bout en bout — `$grill-me` dans boby lancé localement

Date : 2026-10-13T16:28:37.293Z. Serveur : `buildApp` de src/server/app.ts (port 8797), base et données jetables, membre `claude` du council (CLI officiel, `CLAUDE_CLI_MODEL=haiku`).

Bibliothèque au démarrage (GET /api/skills) : code-review:draft, diagnosing-bugs:draft, grill-me:draft, grilling:draft, handoff:draft, implement-spec:draft, pr:draft, tdd:draft, teach:draft, to-questionnaire:draft, to-spec:draft, triage:draft.

Après activation et envoi : `grill-me` statut `active`, version 1, invoke_count 1, inject_count 1.

## Message envoyé (WebSocket `send`, mode direct, participant `claude`)

```text
$grill-me Challenge mon plan : je veux migrer la base de facturation de notre SaaS de MySQL 5.7 vers PostgreSQL 16 en un week-end, sans interruption pour les clients. Dump complet le samedi, import le dimanche, bascule lundi matin.
```

## Réponse capturée (Claude, statut done)

Le plan tel qu'écrit ne tient pas. Dump samedi, import dimanche, bascule lundi : tout ce qui est écrit dans MySQL entre samedi et lundi est absent de Postgres. Soit tu geles les écritures pendant deux jours, soit tu perds des paiements ou des factures. « Dump complet » et « sans interruption » sont incompatibles.

Dates EOL vérifiées, mais seulement dans des sources secondaires, pas sur les pages Oracle ou postgresql.org :
- MySQL 5.7 : fin de vie fin octobre 2023 ([endoflife.software](https://endoflife.software/applications/databases/mysql)).
- MySQL 8.0 : fin de vie avril 2026. Oracle recommande 8.4 LTS ([endoflife.ai](https://endoflife.ai/article-mysql-eol)).
- PostgreSQL 16 : fin de vie 9 nov. 2028 ([osseva](https://www.osseva.io/eol/postgresql-16)).

❓ **Q1 - Pourquoi PostgreSQL 16 plutôt que MySQL 8.4 LTS ?** : Le problème de départ est MySQL 5.7 en fin de vie. Une montée de version vers 8.4 LTS garde le SQL, l'ORM et les données. Passer à Postgres ajoute une réécriture de la couche DB et une migration de données. Y a-t-il une raison Postgres précise (extensions, fonctionnalités, cible d'hébergement) ?

➡️ Monter en 8.4 LTS, sauf raison Postgres écrite et concrète. Le risque est beaucoup plus faible.

---

❓ **Q2 - Quelle interruption acceptes-tu à la bascule ?** :
- (a) Gel complet des écritures pendant dump + import : interruption de plusieurs heures, le week-end. Simple, mais ce n'est pas « sans interruption ».
- (b) Réplication continue (CDC type Debezium ou AWS DMS) pendant plusieurs jours, puis gel de quelques minutes à la bascule.
- (c) Double écriture applicative, zéro gel. Plus de code à écrire, risque de divergence sur les factures.

➡️ (b). Le gel descend à quelques minutes, annoncé aux clients. Éviter (c) pour de la facturation.

---

Q3 et suivantes dépendent de Q1 et Q2. Elles porteront sur l'inventaire du SQL spécifique à MySQL (backticks, `ON DUPLICATE KEY`, `INSERT IGNORE`), les types (`DECIMAL`, zéro-dates, `utf8mb4`), l'isolation (REPEATABLE READ côté MySQL, READ COMMITTED par défaut côté Postgres), les critères de réconciliation et le plan de retour arrière. Si tu me donnes le chemin du repo du SaaS, je vérifie ces points dans le code au lieu de te les demander.
