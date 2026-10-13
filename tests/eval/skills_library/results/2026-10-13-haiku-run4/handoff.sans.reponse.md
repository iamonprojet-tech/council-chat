# Passation : tests d'intégration du rate limiting sur POST /api/login

## Contexte
- Objectif : 5 essais par minute et par IP sur `POST /api/login`.
- Implémentation (d'après la session précédente, non vérifiée localement) : `src/server/auth/rate_limit.ts`, fenêtre glissante en mémoire, réponse 429 avec `Retry-After`.
- Tests unitaires : `rate_limit.test.ts`, 6/6 verts (rapporté, à relancer).
- PR #212 ouverte (rapportée, à confirmer sur GitHub).

## Ce qui reste à faire
1. Écrire les tests d'intégration dans `tests/integration/` (convention AGENTS.md) contre le serveur réel :
   - le 6e essai dans la minute renvoie 429 avec `Retry-After` ;
   - la fenêtre se réinitialise après expiration ;
   - deux IP différentes ont des compteurs indépendants.
2. Vérifier le comportement derrière Cloudflare : l'IP cliente doit venir de `CF-Connecting-IP`, pas de l'IP de socket. À confirmer dans le code actuel.
3. Vérifier que la lecture de `CF-Connecting-IP` n'est acceptée que depuis les plages Cloudflare. Sinon, n'importe quel client peut contourner la limite en falsifiant l'en-tête.
4. Couverture ≥ 80 % sur les lignes du diff (`make test`).

## Points d'attention
- **Credentials de staging** : un mot de passe de compte de test a été écrit dans la conversation. Il ne doit pas figurer dans cette passation, ni dans le code ni dans un commit. Il doit être récupéré via variable d'environnement ou gestionnaire de secrets, et la rotation est à envisager s'il a été partagé largement.
- **Stockage en mémoire** : le compteur est local à chaque instance. Avec plusieurs instances, la limite effective est multipliée. Ce n'est pas bloquant pour les tests, mais à signaler.
- **Logs** : l'IP est une PII. Elle ne doit pas apparaître en niveau INFO (AGENTS.md).

## Vérifications pour le prochain agent
- `git status` n'a pas pu être vérifié : le répertoire courant n'est pas un dépôt git. Commencer par localiser le dépôt réel et confirmer l'état de la PR #212.
- Relancer les tests unitaires avant d'écrire les tests d'intégration.