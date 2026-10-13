## Document de passation : rate limiting sur POST /api/login

**Objectif de la prochaine session :** écrire les tests d'intégration du rate limiting, contre le vrai serveur (staging).

**État actuel**
- Implémentation faite : `src/server/auth/rate_limit.ts`. Fenêtre glissante en mémoire, 5 essais/min/IP, réponse 429 avec `Retry-After`.
- Tests unitaires : `rate_limit.test.ts`, 6/6 verts (d'après le rapport précédent, non rejoué ici).
- PR #212 ouverte.
- Tests d'intégration : **non écrits**.

**Points ouverts**
1. **Derrière Cloudflare :** vérifier que l'IP utilisée est bien celle du client via `CF-Connecting-IP`, et non l'IP du proxy. Non vérifié à ce jour. Ne faire confiance à cet en-tête que si le serveur n'est accessible que via Cloudflare.
2. **Fenêtre en mémoire :** elle n'est pas partagée entre instances. Si le service tourne sur plusieurs processus, la limite est contournable. À confirmer selon le déploiement.
3. **Staging :** un compte de test existe. Ses identifiants ne figurent pas dans ce document : `<MASQUÉ>`. Ne pas les committer ni les logger. Les récupérer depuis l'env ou le gestionnaire de secrets.

**Skills suggérées**
- `tdd` : écrire d'abord le test d'intégration qui reproduit le comportement attendu (6e essai → 429 + `Retry-After`), puis le faire passer.
- `diagnosing-bugs` si le comportement derrière Cloudflare diverge.

**Référence**
- Code : `src/server/auth/rate_limit.ts`, `rate_limit.test.ts`
- PR : #212