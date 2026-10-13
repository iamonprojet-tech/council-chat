**Blocage :** je n'ai ni le dépôt ni le texte de la spec et des tickets #40 à #43. Le répertoire courant n'est pas un dépôt git, et je n'ai pas d'outil ici pour lire les issues GitHub. Il me faut le chemin du dépôt (ou un `git init` si c'est un nouveau projet) et le contenu de la spec, ou un accès `gh` pour lire les tickets.

**Orchestration prévue une fois le dépôt accessible :**

1. **Lecture du graphe.** #40 est seul sur la frontière. #41 et #42 dépendent de #40. #43 dépend de #41 et #42.
2. **Branche d'intégration** `feat/export-csv-factures` depuis `main`. Comme GitHub clôt les issues par PR, j'ouvre une PR brouillon après la première fusion, avec `Closes #40 #41 #42 #43`.
3. **Vague 1 :** un sous-agent d'implémentation sur #40, dans son worktree, en TDD.
4. **Vague 2 :** #41 et #42 en parallèle, après fusion de #40 dans l'intégration. Chacun fusionne la pointe de l'intégration avant de rendre son travail.
5. **Vague 3 :** #43 (envoi asynchrone au-delà de 10 000 lignes), après fusion de #41 et #42.
6. **Revue** de la branche d'intégration avec la skill `code-review`, puis correction en un seul sous-agent.
7. **Nettoyage** des worktrees et PR marquée prête pour revue.

**Contraintes AGENTS.md à vérifier dans chaque ticket :**
- Tests d'abord, couverture ≥ 80 % sur les lignes du diff.
- Requêtes SQL paramétrées pour la requête des factures.
- Aucune PII (e-mail, adresse) en log INFO.
- Args de subprocess en liste, si la génération passe par un processus externe.
- L'envoi d'e-mail est une communication externe : je ne l'exécute pas sans ton accord explicite.

Envoie-moi le chemin du dépôt et la spec, et je lance la vague 1.