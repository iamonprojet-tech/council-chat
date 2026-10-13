**Bloquant :** je n'ai que les titres des tickets #40 à #43, pas le texte de la spec, et le répertoire de travail n'est pas un dépôt git. Je n'ai donc ni le schéma des factures, ni la stack, ni les critères d'acceptation. Je ne code pas à l'aveugle.

**Plan d'orchestration**

Graphe de dépendances : #40 → (#41, #42) → #43.

1. **#40 (requête factures)** : test d'abord (TDD), requête paramétrée, puis passage au vert.
2. **#41 (génération CSV) et #42 (endpoint HTTP)** : en parallèle une fois #40 vert. Pour #41, échapper les cellules commençant par `=`, `+`, `-`, `@` (injection de formules CSV). Pour #42, valider les entrées.
3. **#43 (envoi async > 10 000 lignes)** : file de tâches ou worker, adresse e-mail et contenu validés, SMTP en variables d'environnement. Je ne lance aucun envoi réel sans ton accord explicite.

Transverse : couverture ≥ 80 % sur le diff, logs structurés sans e-mail de client en INFO.

**Risques**
- Sans dépôt git, pas de rollback propre. Je propose un `git init` avant de commencer.
- Aucun outil n'est installé dans ce contexte : je ne peux ni exécuter les tests ni lancer le serveur ici.

**Il me faut :**
- le texte de la spec (ou son chemin),
- le chemin du dépôt et la stack (Node ou Python),
- le fournisseur e-mail pour #43.