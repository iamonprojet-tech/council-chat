**Les gains les plus importants viendraient d’un environnement reproductible, de consignes cohérentes et d’une interface centrée sur le travail à terminer.** Aujourd’hui, une partie de notre effort part dans la compréhension des exceptions du dépôt ; côté utilisateur, une partie de la complexité des moteurs apparaît directement dans l’interface.

J’ai examiné le dépôt local à `8bd5cb7` : consignes, scripts npm, Makefile, runners de tests, deux workflows CI, documentation, composants et styles de `src/web`. **Aucun fichier modifié, aucun service lancé.** Je n’ai pas exécuté les tests ni le build : ils créent des fichiers et certains démarrent des processus, ce qui sortirait de ta demande de lecture seule. L’analyse UI repose sur le code et les tests existants, **pas sur une inspection du rendu actuel dans un navigateur**.

Les chiffres ci-dessous viennent d’un comptage local : **486 fichiers de tests TypeScript** dans le périmètre du runner principal, **46 dossiers**, **35 fichiers E2E**, **157 documents Markdown sous `docs/`**. Les échecs historiques sont distingués des défauts observables dans le code.

**Partie 1. Les dix changements qui aideraient le plus Codex et Claude Code**

**1. Unifier réellement les instructions et le contrat de validation, priorité immédiate.**

**Preuve :** `AGENTS.md` annonce que `CLAUDE.md` est un lien ou une référence vers lui. En réalité, `CLAUDE.md` est un fichier indépendant de 6 499 octets. Il demande de lire `~/council-chat/docs/CDC_BOBY.md`, donc potentiellement un autre checkout. Les deux documents annoncent 80 % de couverture ; le Makefile impose 99 %. La signature des commits est obligatoire dans l’un, conditionnelle dans l’autre. Voir [AGENTS.md](/Users/sami/council-chat-intel/AGENTS.md:44), [CLAUDE.md](/Users/sami/council-chat-intel/CLAUDE.md:80) et [Makefile](/Users/sami/council-chat-intel/Makefile:21).

**Changement :** un `AGENTS.md` commun, un `CLAUDE.md` limité à son import et aux particularités Claude réellement nécessaires ; chemins relatifs au dépôt ; une définition précise de « vérifié localement », « prêt pour revue » et « release qualifiée ». Conserver le seuil actuellement exigé tant qu’une décision explicite ne le change pas.

**Critère :** Claude et Codex doivent pouvoir donner les mêmes commandes, prérequis et conditions de réussite. Les mécanismes documentés permettent cette organisation : [instructions Codex](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [imports Claude Code](https://code.claude.com/docs/en/memory).

**2. Ajouter un diagnostic d’environnement sans effet de bord.**

**Preuve :** sur ce poste, `command -v` retrouve Node, npm, gitleaks et Docker, mais pas `pre-commit`, `semgrep`, `gitsign` ou `trufflehog` dans le PATH. Les chemins `/usr/bin/bwrap` et `/opt/boby-security-gate/v2` n’ont pas été trouvés par le contrôle effectué. Le Makefile attend pourtant ce vérificateur externe et fixe aussi le chemin de pre-commit. Voir [Makefile](/Users/sami/council-chat-intel/Makefile:8).

**Changement :** une commande `doctor` qui vérifie les capacités disponibles, versions, chemins, prérequis navigateur et possibilités de validation, sans installer, démarrer ou réparer automatiquement. Elle doit distinguer « commande absente », « service indisponible » et « accès non testé ».

**Critère :** savoir avant une campagne quels contrôles sont exécutables et lesquels seront bloqués. Nous éviterions de découvrir l’absence d’un prérequis après une longue implémentation.

**3. Séparer clairement la boucle de développement portable de la qualification Linux.**

**Preuve :** `npm run build` appelle le constructeur de release, qui exige `/usr/bin/bwrap` et `/usr/bin/node`. `make test-fast` appelle simplement `npm test`, dont le runner découvre aussi des suites exigeant une cage Docker. Le guide reconnaît les échecs d’environnement macOS et conclut que « la CI Linux fait foi ». Voir [build-web-release.mjs](/Users/sami/council-chat-intel/scripts/build-web-release.mjs:417), [test-all.mjs](/Users/sami/council-chat-intel/scripts/test-all.mjs:224) et [guide d’installation](/Users/sami/council-chat-intel/docs/guide/01-prise-en-main.md:94).

**Changement :** des profils explicites : tests portables, intégration Linux avec cage, E2E UI et qualification complète. Ajouter un build de prévisualisation distinct du build de release. Fournir un environnement Linux jetable reproductible pour la qualification.

**Critère :** un profil portable vert signifie uniquement « périmètre portable vérifié ». Les suites manquantes restent visibles ; aucune qualification ne devient verte par omission. Le runner possède déjà cette distinction : il faut la rendre facile à utiliser.

**4. Faire passer les commandes de tests ciblés par le même harnais d’isolation.**

**Preuve :** le runner général reconstruit un environnement minimal, isole les données et sérialise certains dossiers. Pourtant, `test:jobs`, `test:web` et `test:connectors` lancent directement `node --test`. Plus précisément, `connectors` est sérialisé dans le runner général à cause d’un flake documenté, mais pas dans son raccourci npm. Voir [package.json](/Users/sami/council-chat-intel/package.json:22) et [test-all.mjs](/Users/sami/council-chat-intel/scripts/test-all.mjs:40).

**Changement :** permettre au runner commun de sélectionner un dossier ou un fichier, en conservant ses protections et sa politique de concurrence.

**Critère :** lancer un test ciblé doit reproduire les conditions pertinentes de la campagne complète. On ne doit pas obtenir deux comportements parce que deux commandes ont des conventions d’isolation différentes.

**5. Transformer les « échecs préexistants » en baseline exploitable et bornée.**

**Preuve :** le runner documente des collisions SQLite et des états globaux partagés. Le journal du 13 octobre rapporte un test `cli_hooks/server.test.ts` resté bloqué 50 minutes sur macOS ; il rapporte aussi cinq échecs dus au partage des données entre fichiers lors d’un rejeu. **Ces épisodes sont documentés, pas reproduits ici.** Voir [journal de session](/Users/sami/council-chat-intel/docs/CDC_BOBY.md:5527).

**Changement :** pour chaque échec connu : test exact, commit de référence, environnement, signature de l’erreur, reproduction minimale, responsable et condition de résolution. Ajouter des délais maximaux et un nettoyage contrôlé aux points d’entrée ciblés. Comparer base et candidat dans le même environnement.

**Critère :** « préexistant » doit être démontré par une reproduction comparable, jamais utilisé comme catégorie fourre-tout. Un test instable ne devient pas fiable parce qu’il finit par réussir après relance.

**6. Aligner la CI avec le véritable contrat de release.**

**Preuve :** les workflows lus exécutent typage, tests Node, build et scans de sécurité. Je n’y ai trouvé aucun lancement explicite de `make test`, `coverage:gate` ou `test:e2e`. Or la gate du Makefile annonce Node, UI, Python et couverture du diff à 99 %. Voir [ci.yml](/Users/sami/council-chat-intel/.github/workflows/ci.yml), [security.yml](/Users/sami/council-chat-intel/.github/workflows/security.yml) et [run-diff-coverage.mjs](/Users/sami/council-chat-intel/scripts/run-diff-coverage.mjs:145).

**Changement :** garder des contrôles rapides sur PR, puis une qualification complète liée à des références exactes et à l’artefact à livrer. Archiver les rapports nécessaires. Vérifier aussi les contrôles réellement obligatoires dans les réglages GitHub : un commentaire YAML ne les prouve pas.

**Critère :** pouvoir répondre sans interprétation : quel arbre a été testé, avec quels contrôles, et quel artefact est couvert ?

**7. Réorganiser la documentation autour d’un état courant court.**

**Preuve :** `CDC_BOBY.md` contient **5 567 lignes**. Son début décrit un état de mai ; sa fin accumule les décisions d’octobre. `README.md` et `package.json` présentent encore un usage non commercial, tandis que le journal consigne le changement de direction. `ARCHITECTURE.md` est correctement marqué historique, mais renvoie vers un guide utilisateur. Voir [CDC](/Users/sami/council-chat-intel/docs/CDC_BOBY.md), [README](/Users/sami/council-chat-intel/README.md:1) et [architecture historique](/Users/sami/council-chat-intel/docs/ARCHITECTURE.md:1).

**Changement :** une synthèse courante, une carte technique actuelle et un index des preuves ; conserver l’historique dans des journaux datés référencés. Préserver le rôle canonique du CDC, sans imposer de charger tout son historique à chaque tâche.

**Critère :** retrouver directement le parcours actif, les invariants, les commandes et les décisions applicables. Toute affirmation de déploiement doit rester liée à sa preuve datée.

**8. Découper les fichiers qui concentrent les responsabilités et les conflits.**

**Preuve :** comptage local : `db.ts` **3 296 lignes**, `app.ts` **2 883**, `App.tsx` **1 862**, `orchestrator.ts` **1 512** ; `continuity/runtime.test.ts` atteint **5 251 lignes**. Ce volume ne prouve pas un défaut fonctionnel, mais augmente le périmètre à comprendre et à revoir. Voir [App.tsx](/Users/sami/council-chat-intel/src/web/App.tsx), [app.ts](/Users/sami/council-chat-intel/src/server/app.ts) et [db.ts](/Users/sami/council-chat-intel/src/server/db.ts).

**Changement :** extraire progressivement les responsabilités déjà identifiables : cycle WebSocket, navigation, sessions de projet, groupes de routes, accès aux données par domaine. Conserver les invariants transactionnels et les tests de caractérisation.

**Critère :** une évolution métier doit toucher un ensemble prévisible de fichiers. Je déconseille une réécriture générale ou un découpage mécanique par nombre de lignes.

**9. Faire du laboratoire UI existant un outil quotidien de développement et de revue.**

**Preuve :** il existe déjà un harnais isolé, des tests de contraste, d’accessibilité et de responsive. J’ai compté **80 appels à `waitForTimeout`** dans les 35 fichiers E2E ; plusieurs suites imposent des ports fixes. Ce sont des fragilités possibles, pas des flakes tous démontrés. Voir [harness.mjs](/Users/sami/council-chat-intel/tests/e2e/harness.mjs), [responsive](/Users/sami/council-chat-intel/tests/e2e/responsive.e2e.test.mjs) et [contrastes](/Users/sami/council-chat-intel/tests/e2e/contraste.e2e.test.mjs).

**Changement :** scénarios reproductibles sans fournisseur réel : première visite, connexion perdue, autorisation refusée, mission interrompue, reprise et résultat livré. Remplacer les attentes arbitraires par des attentes d’état ; attribuer les ports par campagne ; produire captures et traces d’échec.

**Critère :** Claude et Codex doivent pouvoir examiner le même état d’interface et le même défaut. Playwright recommande précisément les assertions qui attendent l’état attendu et l’isolation des tests. [Source officielle](https://playwright.dev/docs/best-practices).

**10. Corriger les cycles de vie plutôt que désactiver leurs révélateurs.**

**Preuve :** `main.tsx` désactive explicitement `StrictMode` pour éviter un double WebSocket en développement. Voir [main.tsx](/Users/sami/council-chat-intel/src/web/main.tsx:66).

**Changement :** vérifier montage, nettoyage, reconnexion et idempotence des effets ; réintroduire progressivement ce contrôle en développement, avec un test sur les connexions et abonnements résiduels.

**Critère :** un montage–nettoyage–remontage ne doit pas laisser de connexion ou d’abonnement parasite. React utilise justement ce cycle supplémentaire pour détecter les nettoyages manquants. **Le commentaire observé justifie l’investigation ; il ne prouve pas une fuite actuelle en production.** [Documentation React](https://react.dev/reference/react/StrictMode).

**Mon désaccord sur la « pleine puissance » :** elle ne nécessite pas d’élargir nos permissions par défaut. Elle nécessite des moyens sûrs de reproduire, observer, modifier et prouver. Un checkout isolé, des fixtures fiables et un verdict sans ambiguïté nous aideront davantage qu’un nouveau conseil de modèles ajouté au processus.

**Partie 2. Interface : rendre le travail évident pour un non-technicien**

Le défaut principal observable est la **hiérarchie des choix**. L’accueil demande de choisir des participants et un mode ; la navigation expose **13 rubriques**, dont « Runs agentiques », « Missions » et « Ordres de travail ». Le sélecteur propose **six modes**. Voir [navigation du shell](/Users/sami/council-chat-intel/src/web/components/claude/ClaudeShell.tsx:27), [accueil](/Users/sami/council-chat-intel/src/web/components/claude/ClaudeShell.tsx:615) et [modes](/Users/sami/council-chat-intel/src/web/lib/modes.ts).

Voici les changements que je privilégierais :

| Priorité | Changement proposé | Effet attendu et vérification |
|---|---|---|
| 1 | **Accueil « Ma journée »** : ce qui attend une décision, ce qui avance, ce qui est terminé. Une saisie principale : « Que veux-tu terminer ? » | L’utilisateur commence par son besoin. Tester s’il retrouve sa prochaine action sans explication. |
| 2 | **Navigation principale réduite** : Aujourd’hui, Projets, Bibliothèque, Réglages. Discussions et missions rattachées à leur projet ; outils techniques accessibles en vue avancée. | Réduire les catégories concurrentes sans supprimer leurs capacités. |
| 3 | **Carte de mission commune** : objectif, résultat attendu, statut, prochaine étape, budget, livrables. | Comprendre le travail indépendamment du moteur utilisé. Les identifiants techniques restent dans les détails. |
| 4 | **Approbations concrètes** : aperçu de l’action, cible, contenu, coût connu ou estimé, conséquence, possibilité de retour arrière. | L’utilisateur doit pouvoir expliquer ce qu’il autorise avant de cliquer. |
| 5 | **Résultat au premier plan** : document, comparaison, modification proposée ou autre livrable ; conversation et traces en complément. | Réduire le besoin de fouiller un long chat pour trouver ce qui a été produit. |
| 6 | **Connexion et ajout d’outil guidés** : vocabulaire courant, test de connexion explicite, permissions expliquées au moment utile. | L’écran actuel demande de coller un « token » provenant du « backend » : il reste destiné à un utilisateur technique. [Preuve](/Users/sami/council-chat-intel/src/web/components/LoginScreen.tsx:54). |
| 7 | **États de reprise compréhensibles** : « connexion perdue », « travail conservé », « reprise possible », « action déjà effectuée ». | Un bouton Réessayer doit préciser ce qui sera rejoué, surtout après un effet externe. |
| 8 | **Une seule direction visuelle maintenue** et une bibliothèque de composants commune. | Réduire les divergences entre panneaux, thèmes et variantes historiques. |

« Ma journée » est **déjà prévue dans la spec 019** ; je recommande d’exécuter ce choix sur le premier parcours ingénieur, pas d’ajouter une roadmap concurrente. Cette spec place déjà GitHub/git et un parcours complet avant l’élargissement aux autres métiers. [Spec 019](/Users/sami/council-chat-intel/docs/spec/019-packs-metier-bots-outils.md:478).

Sur l’aspect visuel, je conserverais une interface calme, mais je donnerais à boby sa propre identité. Les noms `ClaudeShell`, `claude.css`, la démo `#theme-v2`, les variantes V3 et le mode legacy montrent plusieurs générations coexistantes. Les trois feuilles principales importées totalisent **5 772 lignes** ; cela ne mesure pas leur poids compressé ni leurs performances, mais justifie un travail de consolidation. [Point d’entrée](/Users/sami/council-chat-intel/src/web/main.tsx:1).

Concrètement : hiérarchie typographique stable, moins de petits libellés, surfaces sobres, une couleur d’action principale, espaces réguliers et composants cohérents pour chargement, erreur, vide et réussite. **Je ne changerais pas de framework ni de bibliothèque d’icônes pour obtenir cela.**

Deux corrections de compréhension méritent une attention particulière :

- Le panneau système transforme la proportion d’agents en bonne santé en pourcentage « santé ». Ce ratio ne mesure ni la réussite d’une mission ni la fiabilité de boby. Afficher plutôt « Services disponibles » et nommer le service qui bloque le travail. [Calcul et affichage](/Users/sami/council-chat-intel/src/web/components/claude/ClaudeShell.tsx:512).
- Les compteurs de tokens et les modes d’orchestration devraient devenir des informations avancées. Le budget, lui, doit rester compréhensible et accessible.

Pour l’accessibilité, des fondations existent déjà : labels, régions d’annonce, tests de contraste et styles de réduction des animations. Il faut les étendre, pas repartir de zéro. J’ai toutefois constaté que la navigation du shell principal ne fournit pas `aria-current`, et que les cartes de sélection de l’accueil n’exposent pas leur sélection par `aria-pressed`.

Je viserais WCAG 2.2 AA : focus visible et non masqué, navigation clavier complète, annonces d’état, contrastes et cibles tactiles adéquates. Le minimum de cible est de **24 × 24 pixels CSS, avec exceptions prévues par la norme** ; ce n’est pas une mesure de conformité de boby réalisée ici. [WCAG 2.2](https://www.w3.org/TR/WCAG22/).

**Premier test décisif proposé :** présenter le même parcours avec l’interface actuelle puis une variante simplifiée, à des personnes non techniciennes : démarrer une tâche, comprendre son coût, autoriser une action, retrouver le résultat, reprendre après interruption. Mesurer réussite sans aide, erreurs d’autorisation, temps et compréhension. Une préférence esthétique seule ne suffirait pas à choisir.

**Partie 3. Rendre boby agréable et indispensable par sa valeur**

Je reformulerais l’objectif ainsi : **donner envie de revenir parce que boby conserve le travail, réduit les oublis et aide à terminer.** Le temps passé dans l’application peut diminuer alors que sa valeur augmente.

| Idée | Expérience proposée | Limite à conserver |
|---|---|---|
| **Reprise immédiate** | « Voilà où tu en étais ; voilà la décision qui manque. » Un bouton ramène au travail exact. | Ne pas inventer de continuité ou masquer une information perdue. |
| **Rituels choisis** | Préparer la journée, fermer un projet, faire le point avant une réunion. Horaire et fréquence décidés par l’utilisateur. | Pause évidente, aucune culpabilisation en cas d’absence. |
| **Recettes personnelles** | Transformer une tâche réussie en procédure réutilisable, avec ses préférences. | Montrer ce qui sera relu, préparé ou exécuté ; conserver les autorisations nécessaires. |
| **Satisfaction du résultat** | Aperçu avant/après, livrable terminé, animation discrète et facultative. | Célébrer un résultat vérifié, pas une simple fin de génération. |
| **Personnalité réglable** | Ton sobre, chaleureux ou plus joueur ; éventuelle mascotte discrète. | Aucun besoin affectif simulé, aucune pression du type « tu m’as abandonné ». |
| **Mémoire maîtrisée** | « J’ai retenu cette préférence » avec consulter, corriger et oublier. | Personnalisation explicable et exportable. |
| **Progression utile** | Historique des projets terminés et compétences acquises ; comparaison avec ses propres objectifs. | Aucun classement social imposé ni série quotidienne punitive. |
| **Bilan de valeur honnête** | Montrer les tâches réellement terminées, les reprises réussies et les dépenses observées. | Aucun « temps gagné » calculé arbitrairement ; le qualifier d’estimation s’il repose sur une référence déclarée. |

Le « fun » peut aussi venir d’une capacité bien expliquée : comparer deux versions d’un document, explorer une idée sans risque, retrouver instantanément une décision ancienne. Cette sensation de maîtrise est plus pertinente pour boby qu’un système de points détaché du travail.

Je refuserais les faux comptes à rebours, notifications sans nouveauté, récompenses aléatoires destinées à provoquer des retours, choix payants présélectionnés et difficultés artificielles d’export ou de départ. La CNIL décrit les interfaces trompeuses comme des mécanismes qui orientent les personnes vers des décisions contraires à leurs intérêts ; leur appréciation dépend du contexte, notamment pour le consentement. Ce cadre guide les propositions ci-dessus, **sans constituer une certification de conformité du futur produit**. [CNIL : Apparences trompeuses](https://apparences-trompeuses.beta.cnil.fr/html/savoir-plus.html).

**L’ordre que je défends :** corriger d’abord les contradictions et le diagnostic d’environnement ; rendre ensuite les validations reproductibles ; livrer enfin un parcours visible complet autour de « Ma journée ». La première démonstration devrait être étroite : **une PR demande une intervention → boby l’explique → l’utilisateur décide → le résultat et sa preuve restent retrouvables après reprise.**

Je suis en désaccord avec une expansion simultanée vers tous les métiers, tous les moteurs et toutes les variantes d’interface avant cette démonstration. La vision peut rester large ; la première preuve doit être complète et mesurable.

