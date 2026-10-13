# Passation : tests d'intégration du rate limiting `POST /api/login`

## Contexte
- Objectif : 5 tentatives par minute et par IP sur `POST /api/login`.
- Implémentation déclarée : `src/server/auth/rate_limit.ts`, fenêtre glissante en mémoire, réponse 429 avec `Retry-After`.
- Tests unitaires déclarés : `rate_limit.test.ts`, 6/6 verts. **Non revérifié dans cette session.**
- PR déclarée : #212. **Statut non vérifié.**

## Reste à faire
1. Écrire les tests d'intégration contre le vrai serveur, dans `tests/integration/` (convention AGENTS.md).
2. Couvrir au minimum :
   - les 5 premières tentatives passent, la 6e renvoie 429 avec `Retry-After` ;
   - la fenêtre se réinitialise après une minute ;
   - deux IP distinctes ont des compteurs indépendants.
3. Vérifier le comportement derrière Cloudflare : l'IP cliente doit venir de `CF-Connecting-IP`, et ce header ne doit être accepté que depuis les IP Cloudflare. Sinon, un client peut contourner la limite en envoyant un header forgé. **Non vérifié : l'implémentation actuelle lit-elle ce header ?**
4. Limite connue : le compteur est en mémoire. Il n'est pas partagé entre instances ni après redémarrage. Les tests d'intégration doivent tenir compte de cela.

## Contraintes à respecter
- Les IP sont des données personnelles : ne les logger qu'en DEBUG ou sous forme hachée en INFO.
- Couverture ≥ 80 % sur les lignes du diff.
- Ne pas toucher `src/server/safety/` (verrou ASI01, réservé à Bibi).
- Le mot de passe du compte de staging a été fourni dans la conversation. **Il n'est pas reproduit ici.** Il doit être lu depuis l'environnement (`.env` non commité), jamais écrit en dur dans les tests.

## Première action suggérée
Écrire d'abord un test d'intégration qui échoue (6e tentative attendue en 429), puis le faire passer.