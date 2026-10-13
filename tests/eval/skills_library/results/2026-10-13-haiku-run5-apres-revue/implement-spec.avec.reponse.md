**Bloqué avant l'étape 4.** Deux points à régler :

1. **Skills manquantes :** `tdd` et `code-review` ne sont pas dans mes procédures, et je n'ai pas d'outil `skills.view`. Renvoie ta demande avec `$implement-spec $tdd $code-review`.
2. **Contexte manquant :** le répertoire courant n'est pas un dépôt git, donc je ne peux pas créer de branche d'intégration. Je n'ai pas non plus le texte de la spec ni celui des tickets #40–#43, et je ne vois pas d'outil pour les lire sur GitHub. Indique-moi le chemin du dépôt et fournis le contenu de la spec et des tickets (ou donne-moi accès à `gh`).

**Plan une fois débloqué :**

- **Graphe :** #40 → {#41, #42} → #43. La frontière initiale est #40 seul.
- **Branche :** `feat/export-csv-factures` depuis `main`. Une PR brouillon seulement si le tracker l'exige.
- **Vague 1 :** #40 dans un worktree dédié, fusionné dans la branche d'intégration.
- **Vague 2 :** #41 et #42 en parallèle, chacun dans son worktree, fusionnés ensuite.
- **Vague 3 :** #43, puis `code-review` sur la branche d'intégration, avec les corrections regroupées dans un seul sous-agent.
- **Clôture :** tickets fermés selon la convention du tracker, worktrees nettoyés.

**Risques à trancher avant #43 :**

- Quel service d'envoi e-mail utiliser ? La spec ne le précise pas.
- L'envoi réel (production) demande ton autorisation. Je n'enverrai rien hors tests avec un mock.
- Les adresses e-mail ne doivent pas apparaître en logs INFO (AGENTS.md).
- Le CSV doit échapper les cellules commençant par `=`, `+`, `-` ou `@` pour éviter l'injection de formules.