Pas de dépôt git ici : le diff est pris tel que collé, et les standards du dépôt ne sont pas vérifiés.

## Spec (issue #31)

- **Version non lue depuis `package.json`** : `const x = "1.0.0"` est codé en dur. C'est le point bloquant de la spec.
- **`/api/debug` hors périmètre** : la spec ne demande pas cette route. Elle expose `NODE_ENV` et l'uptime sans authentification, ce qui est une fuite d'information inutile en production. À retirer ou à sortir de ce changement.
- **Ce qui est conforme** : la route `/api/health` et le champ `status: 'ok'` correspondent à la spec.
- **Doute sur le handler** : le framework n'est pas visible. Si c'est Express, un handler `async () => ({...})` ignore la valeur de retour et la requête ne reçoit jamais de réponse. Si c'est Fastify ou Hono, c'est correct. À vérifier.

## Standards

- **Tests absents** : `/api/health` et `/api/debug` sont des endpoints publics sans test. Les règles AGENTS.md (cf. contexte boby) l'interdisent.
- **Nom `x`** : nom mystérieux. Inutile si la version vient de `package.json`.
- **Parcimonie** : `async` sans `await`, et une variable intermédiaire qui ne sert à rien.
- **Chirurgie** : `/api/debug` ne trace à aucune ligne de la demande.

## Synthèse

- Spec : 2 constats, dont 1 bloquant (version en dur).
- Standards : 3 constats, dont 1 bloquant (endpoints sans test).

Correction minimale : lire `version` dans `package.json`, supprimer `/api/debug`, écrire d'abord un test qui vérifie que `version` égale la valeur de `package.json`, puis le faire passer.