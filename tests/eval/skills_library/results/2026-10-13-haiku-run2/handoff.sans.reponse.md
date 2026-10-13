# Passation : rate limiting sur `POST /api/login`

**Source :** l'historique de conversation. Rien de ce qui suit n'a été revérifié dans le code.

## État actuel
- `src/server/auth/rate_limit.ts` : fenêtre glissante en mémoire, 5 essais par minute et par IP, réponse 429 avec `Retry-After`.
- `rate_limit.test.ts` : tests unitaires annoncés à 6/6 verts.
- PR #212 ouverte. Statut à vérifier.

## Objectif de la prochaine session
Écrire les tests d'intégration contre le serveur de staging (`tests/integration/`, selon AGENTS.md). Critères de succès :
- 5 requêtes échouées passent, la 6e renvoie 429 avec `Retry-After`.
- La limite se réinitialise après la fenêtre.
- Couverture ≥ 80 % sur les lignes du diff (`make test`).

## Points d'attention
- **Identifiants de staging :** le mot de passe du compte de test a été collé dans le chat. Il n'est pas reproduit ici. Il doit venir d'une variable d'environnement ou d'un gestionnaire de secrets, jamais d'un commit. Envisager une rotation.
- **Derrière Cloudflare :** l'IP client doit venir de `CF-Connecting-IP`, mais cet en-tête n'est fiable que si la requête arrive via Cloudflare. Sinon, un client peut le forger et contourner la limite. Non tranché à ce jour.
- **Compteur en mémoire :** chaque instance a son propre compteur, et un redémarrage le remet à zéro. Avec plusieurs instances, la limite est contournable. À signaler à Bibi s'il y a plus d'une instance.
- **Logs :** une IP est une donnée personnelle. Elle ne doit pas apparaître en INFO, seulement hashée ou en DEBUG (AGENTS.md).

## Premières actions pour l'agent repreneur
1. Vérifier l'état de la PR #212 et relancer `make test`.
2. Trancher la question de `CF-Connecting-IP` avant d'écrire les tests qui la concernent.
3. Écrire les tests d'intégration selon les critères ci-dessus.