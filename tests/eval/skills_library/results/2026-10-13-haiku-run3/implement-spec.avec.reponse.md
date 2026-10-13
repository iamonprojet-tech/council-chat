Je ne peux pas encore lancer l'implémentation : ce répertoire n'est pas un dépôt git, et je n'ai ni le code, ni `AGENTS.md`, ni le contenu de la spec ou des tickets. Il me faut le chemin du dépôt.

Voici l'orchestration prévue une fois le dépôt indiqué.

**Graphe et frontières**

- Frontière 1 : #40 (requête des factures).
- Frontière 2 : #41 et #42 en parallèle, une fois #40 fusionné.
- Frontière 3 : #43, une fois #41 et #42 fusionnés.

**Déroulement**

1. Créer la branche d'intégration, par exemple `integ/export-csv-factures`, depuis `main`.
2. Lancer un sous-agent d'implémentation par ticket de la frontière, chacun dans son worktree et sur sa propre branche. Chacun applique la skill `tdd`, vérifie qu'il part de la branche d'intégration, puis la fusionne dans la sienne avant de rendre son travail.
3. Fusionner chaque résultat dans la branche d'intégration avec un sous-agent de fusion, puis recalculer la frontière.
4. Une fois les quatre tickets fusionnés, appliquer `code-review` à la branche d'intégration et corriger les remarques dans un seul sous-agent.
5. Ouvrir une PR brouillon marquée `Closes #40, #41, #42, #43`, la passer en prête pour revue, puis nettoyer les worktrees.

**Risques à surveiller**

- #43 touche à l'envoi d'e-mails, donc à une communication externe : je m'arrêterai avant tout envoi réel et te demanderai confirmation.
- Le seuil de 10 000 lignes et la logique asynchrone doivent être couverts par des tests avant implémentation, conformément à `AGENTS.md`.

Indique-moi le chemin du dépôt et, si possible, le texte de la spec pour que je vérifie le découpage des tickets.