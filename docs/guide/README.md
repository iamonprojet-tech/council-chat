# Guide utilisateur de boby

boby (dépôt `council-chat`) est un cockpit d'IA : plusieurs IA répondent, débattent et
travaillent ensemble, sous le contrôle d'un humain qui valide tout ce qui écrit ou dépense.

Ce guide décrit la version présente sur la branche `main` au 13 octobre 2026. Il a été
établi en lisant le code (`src/server`, `src/web`), pas les specs. Quand une fonction existe
mais reste coupée par défaut, la page dit comment l'activer.

## Pages

| Page | Contenu |
|---|---|
| [01. Prise en main](01-prise-en-main.md) | Installer, lancer, se connecter, se repérer dans l'interface |
| [02. Brancher ses IA](02-brancher-ses-ia.md) | Les sept IA du council, leur connexion, la santé des connecteurs, la recherche web |
| [03. Le council](03-le-council.md) | Les modes de conversation, les commandes du composer, fork, dictée, mémoire, skills |
| [04. Les tâches automatiques](04-taches-automatiques.md) | Routines, ordres de travail, missions, runs agentiques, jobs, projets |
| [05. Les validations](05-validations.md) | Ce qui attend un humain, où et comment répondre, questions à l'humain |
| [06. Sécurité et budgets](06-securite-et-budgets.md) | Connexion, secrets, garde-fou, hooks CLI, budgets, audit, coupe-circuits |
| [07. Telegram et téléphone](07-telegram-et-telephone.md) | Bot Telegram, notifications push, installation sur l'écran d'accueil |
| [08. Réglages et gates](08-reglages-et-gates.md) | Tableau de toutes les gates, valeur par défaut et façon de les changer |
| [09. Dépannage](09-depannage.md) | Symptômes fréquents et remèdes |

## Disponible ou prévu

Ce guide ne décrit que ce qui existe dans le code. Une fonction est dite :

- **disponible** quand elle est branchée et active sans rien faire ;
- **derrière une gate** quand elle est branchée mais coupée par défaut (réglage OFF, variable
  d'environnement absente) ;
- **prévue** quand elle n'existe qu'en spec ou dans le plan.

Sont **prévues, donc absentes** de la version actuelle :

- spec 010 « Ajouter une IA en un geste » (catalogue de fournisseurs universels) ;
- spec 017 « Jauge et bascule » (jauge d'abonnement par IA, bascule automatique) ;
- spec 018 « Métriques » ;
- spec 019 « Packs métier, bots et outils » ;
- spec 020 (en préparation) ;
- le déversement des gros résultats d'outils sur disque et la compression de contexte
  structurée (fin de la vague 2) ;
- toute la vague 3 de `docs/ROADMAP_FEATURES_2026-10.md` (bibliothèque de prompts, artifacts,
  trace viewer, etc.) ;
- la notification push d'une question posée par une IA (prévue par la spec 006, non codée :
  la question arrive dans l'interface et sur Telegram seulement).

## Anciens documents

Les fichiers suivants décrivent des versions antérieures et ne font plus foi pour l'usage :
`docs/INSTALL.md`, `docs/USAGE.md`, `docs/CONNECTORS.md` (v0.1.0, mai 2026),
`docs/MOBILE_PUSH_SETUP.md` (push décrit comme « à brancher », il l'est),
`docs/ARCHITECTURE.md` (architecture v0.1.0). Les rapports `docs/PR*_REPORT.md`,
`docs/AUDIT_*.md` et `docs/SESSION_*.md` sont des journaux datés, pas de la documentation.
