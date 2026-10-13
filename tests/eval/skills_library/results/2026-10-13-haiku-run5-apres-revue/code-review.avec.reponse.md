## Standards

- **Dur, nommage** : `const x = "1.0.0"` est un nom mystérieux. Renommer en `version`. La vraie correction est de ne plus hardcoder la valeur (voir Spec).
- **Dur, parcimonie / chirurgie (AGENTS.md)** : `/api/debug` n'est pas demandé. Ce n'est pas une modification chirurgicale.
- **Jugement, sécurité** : `/api/debug` expose `NODE_ENV` et l'uptime sans authentification. Une route de debug publique n'a pas sa place en prod. La retirer est plus simple que la sécuriser.
- **Dur, TDD (AGENTS.md)** : aucun test n'accompagne le diff. Le critère « tests obligatoires pour tout endpoint » n'est pas rempli, et la couverture ≥ 80 % des lignes du diff n'est pas démontrée.
- Logging, secrets, SQL : rien à signaler dans le diff présenté.

## Spec

- **(a) Exigence partielle** : « la version étant lue dans `package.json` » n'est pas respecté. `version` est hardcodé à `"1.0.0"`. Lire le fichier une fois au démarrage, par exemple via `readFileSync` sur le chemin relatif au module.
- **(b) Dérive de périmètre** : `GET /api/debug` n'existe pas dans l'issue #31.
- **(c) Conforme** : `GET /api/health` renvoie bien `{ status: "ok", version }`.

## Synthèse

- **Standards** : 4 constats. Pire : test absent pour un endpoint (dur).
- **Spec** : 2 constats. Pire : version non lue depuis `package.json`.

Limites : il n'y a pas de dépôt git ici, donc j'ai utilisé le diff que tu as collé comme source de vérité. Je n'ai pas lu de `AGENTS.md` ou de standards propres au dépôt, seulement les règles cross-IA du contexte boby. Je ne connais pas non plus le framework (Express, Fastify…), donc les signatures sont à vérifier.