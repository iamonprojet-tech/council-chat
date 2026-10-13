# Passation : rate limiting POST /api/login

**Statut** : implémentation faite, tests d'intégration **non écrits**.

## Fait
- Rate limit de `POST /api/login` : 5 essais par minute et par IP, fenêtre glissante en mémoire (`src/server/auth/rate_limit.ts`). Réponse 429 avec `Retry-After`.
- Tests unitaires dans `rate_limit.test.ts` : 6/6 verts (d'après l'historique ; je n'ai pas relancé les tests).
- PR #212 ouverte.

## À faire (prochaine session)
1. **Tests d'intégration** dans `tests/integration/`, contre le vrai serveur (staging). Cas à couvrir : 5 échecs puis 429, `Retry-After` présent, reset après la fenêtre, isolation entre deux IP.
2. **Vérifier l'IP derrière Cloudflare** : le code doit lire `CF-Connecting-IP`. Ce header n'est fiable que si seul Cloudflare peut atteindre l'origine. Sinon, un client peut le forger et contourner le rate limit. À tester explicitement.
3. **Limite connue** : le compteur est en mémoire, donc non partagé entre instances. Si staging ou prod tourne sur plusieurs instances, le rate limit est divisé par le nombre d'instances. À signaler à Bibi avant de valider.

## Contraintes à respecter (AGENTS.md)
- Coverage ≥ 80 % sur les lignes du diff (`make test`).
- Pas d'IP en niveau INFO dans les logs : DEBUG ou hash uniquement.
- Pas de `console.log` ; logger structuré seulement.

## Secret
Le mot de passe du compte de test a été collé dans la conversation. Il ne doit pas figurer dans ce document ni dans le code ou les commits. Il doit venir d'une variable d'environnement ou d'un gestionnaire de secrets. Recommandation : **le faire tourner**, puisqu'il a transité par le chat.

## Point de vérification
Ce document reprend l'historique de la conversation. Je n'ai pas lu le code ni la PR. Avant de commencer, l'agent repreneur doit ouvrir `rate_limit.ts` et vérifier la fenêtre, la clé de comptage et la source de l'IP.