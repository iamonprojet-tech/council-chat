# Document de passation : rate limiting sur POST /api/login

## Contexte
Ajout d'un rate limiting sur `POST /api/login` : 5 essais par minute et par IP.

## État actuel
- **Implémentation** : `src/server/auth/rate_limit.ts`. Fenêtre glissante en mémoire, 5 requêtes/min/IP, réponse 429 avec en-tête `Retry-After`.
- **Tests unitaires** : `rate_limit.test.ts`, 6/6 verts selon le rapport précédent. Non revérifié dans ce document.
- **PR** : #212, ouverte.
- **Tests d'intégration** : non écrits.

## Objectif de la prochaine session
Écrire les tests d'intégration du rate limiting contre le vrai serveur, en staging.

## Points ouverts
1. **Derrière Cloudflare** : vérifier que l'IP client est bien lue depuis `CF-Connecting-IP`. Un client qui envoie cet en-tête lui-même pourrait contourner la limite si le serveur l'accepte sans contrôle. Confirmer que seul Cloudflare peut l'injecter.
2. **Stockage en mémoire** : le compteur est local à chaque processus. Avec plusieurs instances, la limite réelle est multipliée par le nombre d'instances. À vérifier avant toute mise en production multi-instances.
3. **Compte de test** : le mot de passe du compte de staging figure dans la conversation d'origine. Il est masqué ici (`<MASQUÉ>`). Il doit être lu depuis l'environnement, jamais commité ni loggé.

## Skills suggérées
- Aucune autre skill identifiée dans le contexte fourni. La skill `handoff` sert à produire ce document. Pour la suite, utiliser `skills.view` si des skills de test ou de sécurité existent dans l'instance.