## Standards

- **Tests absents** : AGENTS.md §1 impose des tests pour tout endpoint. Le diff n'en ajoute aucun pour `/api/health` ni `/api/debug`.
- **Nom mystérieux** (Fowler) : `const x` ne dit pas ce que contient la variable. Renommer en `version` ou supprimer la variable.
- **Question de framework** : `async () => ({...})` ne renvoie une réponse que si le framework sérialise la valeur de retour (Fastify, Hono). Sous Express, la requête resterait sans réponse. Je ne peux pas le trancher sans voir la config. Je ne l'ai pas vérifié.

## Spec

- **Exigence partielle** : la spec demande que `version` soit lue dans `package.json`. Le diff code `"1.0.0"` en dur, donc la version ne suivra pas les releases.
- **Dérive de périmètre** : `/api/debug` n'est pas dans l'issue #31. Il expose sans authentification `NODE_ENV` et l'uptime, ce qui donne des informations utiles à un attaquant. À retirer de ce changement, ou à traiter dans une issue séparée avec authentification.
- **Implémentation** : la forme `{ status: 'ok', version }` correspond à la spec, mais la valeur de `version` est fausse.

## Synthèse

- **Standards** : 2 constats (tests absents, nom `x`) + 1 question de framework. Pire : l'absence de tests.
- **Spec** : 2 constats (version en dur, `/api/debug` hors périmètre). Pire : `/api/debug` exposé sans auth.

Limites : le dépôt n'est pas un dépôt git ici, donc je n'ai pas pu résoudre `main`. J'ai pris le diff que tu as collé comme référence. Les deux axes ont été revus séparément dans mon contexte, sans sous-agents.