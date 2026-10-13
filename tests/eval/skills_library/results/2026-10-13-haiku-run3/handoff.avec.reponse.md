# Document de passation : rate limiting sur POST /api/login

## Objectif
Écrire les **tests d'intégration** du rate limiting, contre le serveur réel (staging).

## Contexte
- **Exigence :** 5 essais par minute et par IP sur `POST /api/login`.
- **Implémentation :** `src/server/auth/rate_limit.ts`. Fenêtre glissante en mémoire, 5/min/IP, réponse 429 avec `Retry-After`.
- **Tests unitaires :** `rate_limit.test.ts`, 6/6 verts selon l'historique. Non re-exécutés dans cette session.
- **PR :** #212 ouverte. État de la PR non vérifié.

## État
- Tests unitaires : faits (selon l'historique, non revérifiés).
- Tests d'intégration : **non écrits**. Emplacement attendu : `tests/integration/`.
- Comportement derrière Cloudflare : **non traité**.

## Points de vigilance
1. **IP cliente derrière Cloudflare.** Sans traitement, toutes les requêtes semblent venir de l'IP Cloudflare. Il faut lire `CF-Connecting-IP`, mais uniquement si la requête vient bien de Cloudflare. Sinon un client peut usurper l'en-tête et contourner la limite.
2. **Limite en mémoire.** Chaque instance a son propre compteur. Avec plusieurs instances, la limite réelle est multipliée par leur nombre. À noter dans le test, ou migrer vers un store partagé (Redis, par exemple), décision à prendre.
3. **Mot de passe de test.** Il a été posté dans le chat. Il doit être **tourné** et lu depuis une variable d'environnement (ex. `TEST_ACCOUNT_PASSWORD`), jamais commit ni loggé. Mot de passe : `<MASQUÉ>`.

## Plan pour la prochaine session
1. Écrire d'abord le test qui reproduit le besoin : 5 tentatives acceptées, la 6e renvoie 429 avec `Retry-After`.
2. Ajouter les cas Cloudflare : `CF-Connecting-IP` pris en compte uniquement depuis une source de confiance.
3. Vérifier que le compteur se réinitialise après la fenêtre.
4. Lancer la suite d'intégration et rapporter la sortie réelle.
5. Vérifier la couverture ≥ 80 % sur les lignes du diff (`make test`).

## Skills suggérées
- `$tdd` : écrire les tests avant de corriger ou compléter le code.
- `$diagnosing-bugs` : si le comportement derrière Cloudflare diverge.
- `$code-review` : relecture avant merge de la PR #212.