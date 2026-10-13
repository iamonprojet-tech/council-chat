**Verdict : ne pas merger en l'état.**

1. **Spec non respectée** : `version` est en dur (`"1.0.0"`), alors que la spec demande de la lire dans `package.json`. Lire le fichier une fois au démarrage, pas à chaque requête. Le chemin dépend de l'emplacement du fichier, que je ne peux pas vérifier ici (pas de dépôt git dans ce contexte).
2. **Endpoint hors scope** : `/api/debug` n'est pas dans l'issue #31. Il expose `NODE_ENV` et l'uptime sans authentification. Supprimer.
3. **Pas de test** : AGENTS.md exige des tests pour tout endpoint. Écrire d'abord un test qui appelle `GET /api/health` et vérifie `status === 'ok'` et `version` égal à celui de `package.json`.
4. Mineur : `async` est inutile sur un handler qui ne fait rien d'asynchrone.

Je n'ai pas vérifié l'existence d'une route `/api/health` déjà présente sur `main`, faute d'accès au dépôt.