Je ne peux pas encore implémenter : il manque trois éléments.

**Bloquant :**
1. **Pas de dépôt git** (`is a git repository: false`). Sans dépôt, pas de branche d'intégration ni de worktrees par ticket. Indique le chemin du dépôt réel, ou je fais `git init` avec un commit de base.
2. **Contenu de la spec et des tickets #40 à #43 absent.** Colle-le ici, ou donne-moi accès à `gh issue view`, pour que je puisse vérifier les critères d'acceptation avant de coder.
3. **Tracker** : je suppose GitHub (numéros `#NN`). Confirme.

**Plan une fois ces points levés :**
- **Vague 1** : #40 seul, dans un worktree sur la branche d'intégration.
- **Vague 2** : #41 et #42 en parallèle, après fusion de #40.
- **Vague 3** : #43, après fusion de #41 et #42.
- **Fin** : revue `code-review` sur la branche d'intégration, corrections dans un seul sous-agent, nettoyage des worktrees.

Chaque ticket suit TDD : test qui échoue, puis implémentation. Pour #43, les tests d'envoi d'e-mail utilisent un faux transport, sans envoi réel.

**Actions à valider avant exécution** : création de la PR brouillon, `Closes #40…#43` et fermeture des tickets, push. Ce sont des actions visibles de l'extérieur, donc je ne les lance pas sans ton accord.