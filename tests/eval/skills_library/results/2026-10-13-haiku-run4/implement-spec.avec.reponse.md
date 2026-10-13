**Bloquant :** le répertoire courant n'est pas un dépôt git, et je n'ai pas le contenu de la spec ni des tickets #40 à #43. Je ne peux donc rien implémenter tant que je n'ai pas accès au dépôt (chemin ou `git init`) et au tracker (`gh` configuré, ou le texte des tickets).

**Graphe des tâches**

```
#40 (requête)
 ├── #41 (génération CSV) ──┐
 └── #42 (endpoint HTTP) ───┴── #43 (envoi asynchrone e-mail > 10 000 lignes)
```

**Orchestration prévue**

1. Lire la spec et les tickets (`gh issue view 40..43`), puis explorer le code existant de facturation.
2. Créer la branche d'intégration `feat/export-csv-factures` depuis `main`.
3. Vague 1 : #40 seul, dans un worktree, en TDD. Fusion dans la branche d'intégration.
4. Vague 2 : #41 et #42 en parallèle, chacun dans son worktree. Chacun fusionne la pointe de l'intégration avant de finir. Fusion par un sous-agent dédié, avec attention aux conflits probables sur le module de requête.
5. Vague 3 : #43 (file d'attente ou worker pour l'envoi asynchrone).
6. Revue avec la skill `code-review` sur la branche d'intégration. Les corrections sont regroupées dans un seul sous-agent.
7. Ouvrir une PR (brouillon puis prête) avec `Closes #40, #41, #42, #43`, puis nettoyer les worktrees.

**Points de vigilance**

- Données personnelles : pas de PII (e-mail, nom, adresse) en log INFO.
- Injection CSV : échapper les cellules commençant par `= + - @`.
- SQL : requêtes paramétrées uniquement.
- Tests : l'envoi d'e-mail doit être simulé, rien ne part en réel pendant les tests.
- Choix à valider : quelle file d'attente utiliser pour #43 (le stack existant, ou à défaut une table + worker) ? Je prendrai la solution déjà présente dans le dépôt si elle existe.

Dis-moi le chemin du dépôt et si `gh` est accessible, et je lance la vague 1.