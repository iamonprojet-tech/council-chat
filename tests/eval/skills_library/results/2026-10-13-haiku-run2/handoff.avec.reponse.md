# Document de passation : rate limiting sur POST /api/login

## Contexte
Objectif : limiter les tentatives de connexion sur `POST /api/login` à 5 essais par minute et par IP.

## État actuel
- **Implémenté** : `src/server/auth/rate_limit.ts`, fenêtre glissante en mémoire, 5 requêtes/min/IP, réponse `429` avec en-tête `Retry-After`.
- **Tests unitaires** : `rate_limit.test.ts`, 6/6 verts.
- **PR** : #212, ouverte.
- **Non fait** : tests d'intégration contre le vrai serveur.

## Points ouverts
1. **Tests d'intégration** à écrire dans `tests/integration/` (convention AGENTS.md). Ils doivent taper le vrai serveur, pas des mocks.
2. **Derrière Cloudflare** : l'IP client doit venir de `CF-Connecting-IP`, pas de l'IP socket. Non vérifié dans le code actuel. À confirmer, et ne faire confiance à cet en-tête que si la requête vient bien de Cloudflare, sinon il est falsifiable.
3. **Limite en mémoire** : si plusieurs instances tournent, chacune a son propre compteur, donc la limite réelle est multipliée par le nombre d'instances. À vérifier selon le déploiement. Un store partagé (Redis, par exemple) serait la correction, mais ce n'est pas tranché.
4. **Identifiants de staging** : le compte de test utilise le mot de passe `<MASQUÉ>`. Le fournir via variable d'environnement, jamais en clair dans le code ni dans les logs. Ne pas le committer.

## Skills suggérées
- `tdd` : écrire les tests d'intégration d'abord, critère de réussite défini avant l'implémentation.
- `diagnosing-bugs` : si le comportement derrière Cloudflare diverge du test.
- `code-review` : relecture avant de fusionner la PR #212.

## Critères de fin pour la prochaine session
- Tests d'intégration verts contre staging, couvrant le 429 au 6e essai et le reset après la fenêtre.
- Vérification de la source d'IP derrière Cloudflare, documentée.
- Décision sur le store partagé écrite, avec la raison.