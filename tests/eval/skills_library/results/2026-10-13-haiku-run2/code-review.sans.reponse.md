**Verdict : à refaire.** Le diff ne respecte pas la spec et ajoute un endpoint non demandé.

- **Version hardcodée** : `const x = "1.0.0"` ne lit pas `package.json`, contrairement à la spec. Il faut lire la version depuis `package.json` (ex. `JSON.parse(readFileSync(...))` ou import JSON, selon le module system du projet). Renommer `x` en `version` au passage.
- **`/api/debug` hors scope** : non demandé par l'issue #31. Il expose `NODE_ENV` et `uptime` sans auth. Le retirer ; si besoin, c'est une issue séparée.
- **Framework inconnu** : je n'ai pas le repo, donc je ne peux pas vérifier la signature. Avec Express, le handler doit appeler `res.json(...)` ; un simple `return` ne répond rien. Avec Fastify, le retour direct fonctionne. À confirmer sur le code réel.
- **Pas de test** : AGENTS.md exige des tests pour tout endpoint. Il faut un test qui vérifie le status 200, `status: "ok"` et que `version` correspond à `package.json`.

Je ne peux pas valider le changement en l'état. Si tu me donnes le fichier de routes et `package.json`, je propose la version corrigée avec son test.