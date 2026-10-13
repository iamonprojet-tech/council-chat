---
name: code-review
description: "Revoir les changements depuis un point fixe (commit, branche, tag ou merge-base) selon deux axes : Standards (le code suit-il les standards documentés du dépôt ?) et Spec (le code correspond-il à ce que demandait l'issue ou la spec d'origine ?). Les deux revues tournent en parallèle et sont rapportées côte à côte. À utiliser pour revoir une branche, une PR, un travail en cours, ou « revois depuis X »."
license: MIT
metadata:
  pack: ingenieur
  source: https://github.com/mattpocock/skills
  source_path: skills/engineering/code-review/SKILL.md
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française ; /setup-matt-pocock-skills (non importée) remplacé par une demande à l'utilisateur ; repli séquentiel sans sous-agents ; AGENTS.md ajouté aux sources de standards ; un diff collé dans le message fait foi (salon sans git) ; travail non commité : merge-base contre répertoire de travail + fichiers non suivis (revue Codex)"
---

Revue à deux axes du diff entre `HEAD` et un point fixe fourni par l'utilisateur :

- **Standards** : le code respecte-t-il les standards de code documentés de ce dépôt ?
- **Spec** : le code implémente-t-il fidèlement l'issue ou la spec d'origine ?

Les deux axes tournent dans des **sous-agents parallèles** pour ne pas se contaminer, puis cette skill agrège leurs constats. Si tu ne peux pas lancer de sous-agents, mène les deux revues l'une après l'autre en les gardant strictement séparées : chacune ne lit que ses propres sources et produit son propre rapport, sans regarder l'autre.

Le tracker d'issues du projet devrait t'avoir été indiqué (contexte du projet, `AGENTS.md`). Sinon, demande à l'utilisateur où il se trouve.

## Déroulé

### 1. Fixer le point de référence

Le point fixe est ce que l'utilisateur a désigné (un SHA de commit, un nom de branche, un tag, `main`, `HEAD~5`, etc.). S'il n'en a pas donné, demande-le.

Fixe une fois pour toutes la commande de diff : `git diff <point-fixe>...HEAD` (trois points, pour comparer à la merge-base). Note aussi la liste des commits via `git log <point-fixe>..HEAD --oneline`. Pour un travail en cours non commité, ce diff l'ignore : compare alors la merge-base au répertoire de travail, `git diff $(git merge-base <point-fixe> HEAD)` (modifications indexées et non indexées), et ajoute les fichiers non suivis listés par `git status --porcelain`.

Avant d'aller plus loin, vérifie que le point fixe se résout (`git rev-parse <point-fixe>`) et que le diff n'est pas vide. Une mauvaise référence ou un diff vide doit échouer ici, pas dans deux sous-agents parallèles. Si l'utilisateur a collé le diff directement dans son message, c'est ce diff qui fait foi.

### 2. Identifier la source de la spec

Cherche la spec d'origine, dans cet ordre :

1. Les références d'issues dans les messages de commit (`#123`, `Closes #45`, GitLab `!67`, etc.), récupérées selon le fonctionnement du tracker.
2. Un chemin passé en argument par l'utilisateur.
3. Un fichier de spec sous `docs/`, `specs/` ou `.scratch/` correspondant au nom de la branche ou à la fonctionnalité.
4. Si rien n'est trouvé, demande à l'utilisateur où est la spec. S'il répond qu'il n'y en a pas, le sous-agent **Spec** est sauté et rapporte « pas de spec disponible ».

### 3. Identifier les sources de standards

Cherche dans le dépôt chaque fichier qui documente comment écrire le code. Quand `CODING_STANDARDS.md`, `CONTRIBUTING.md` ou `AGENTS.md` existe, il doit figurer dans la liste.

En plus de ce que documente le dépôt, l'axe Standards porte toujours la **base d'odeurs** ci-dessous : un ensemble fixe d'odeurs de code de Fowler (_Refactoring_, ch. 3) qui s'applique même quand le dépôt ne documente rien. Deux règles l'encadrent :

- **Le dépôt prime.** Un standard documenté du dépôt l'emporte toujours ; là où il approuve ce que la base signalerait, l'odeur est supprimée.
- **Toujours une question de jugement.** Chaque odeur est une heuristique étiquetée (« Envie de fonctionnalité possible »), jamais une violation dure. Comme pour tout standard ici, saute ce que l'outillage applique déjà.

Chaque odeur se lit _ce que c'est_ → _comment corriger_ ; confronte-la au diff :

- **Nom mystérieux** : une fonction, variable ou type dont le nom ne dit pas ce qu'il fait ou contient. → renomme ; si aucun nom honnête ne vient, la conception est trouble.
- **Code dupliqué** : la même forme de logique apparaît dans plusieurs blocs ou fichiers du changement. → extrais la forme commune, appelle-la des deux côtés.
- **Envie de fonctionnalité** : une méthode qui fouille les données d'un autre objet plus que les siennes. → déplace la méthode vers les données qu'elle envie.
- **Amas de données** : les mêmes quelques champs ou paramètres voyagent toujours ensemble (un type qui ne demande qu'à naître). → regroupe-les en un type, passe celui-ci.
- **Obsession des primitifs** : un primitif ou une chaîne tient lieu d'un concept métier qui mérite son propre type. → donne au concept son petit type.
- **Switchs répétés** : le même `switch` ou la même cascade de `if` sur le même type revient dans le changement. → remplace par du polymorphisme, ou par une table partagée par les deux sites.
- **Chirurgie au fusil** : un seul changement logique impose des modifications éparpillées dans de nombreux fichiers du diff. → rassemble ce qui change ensemble dans un module.
- **Changement divergent** : un fichier ou module est modifié pour plusieurs raisons sans rapport. → découpe pour que chaque module change pour une seule raison.
- **Généralité spéculative** : abstraction, paramètres ou points d'extension ajoutés pour des besoins que la spec n'a pas. → supprime ; réintègre jusqu'à ce qu'un vrai besoin apparaisse.
- **Chaînes de messages** : une longue navigation `a.b().c().d()` dont l'appelant ne devrait pas dépendre. → cache le parcours derrière une méthode du premier objet.
- **Intermédiaire** : une classe ou fonction qui ne fait presque que déléguer. → supprime-la, appelle directement la vraie cible.
- **Héritage refusé** : une sous-classe ou implémentation qui ignore ou surcharge l'essentiel de ce dont elle hérite. → abandonne l'héritage, passe à la composition.

### 4. Lancer les deux sous-agents en parallèle

Émets les deux appels de sous-agents ensemble, au premier plan, et agrège les rapports qu'ils renvoient.

Le **prompt du sous-agent Standards** contient :

- la commande de diff complète et la liste des commits ;
- la liste des fichiers de standards trouvés à l'étape 3, **plus la base d'odeurs de l'étape 3** collée en entier (le sous-agent n'y a pas accès autrement) ;
- la consigne : « Rapporte, par fichier ou bloc quand c'est pertinent, (a) chaque endroit où le diff enfreint un standard documenté, en citant le standard (fichier + règle) ; et (b) chaque odeur de la base que tu repères, en la nommant et en citant le bloc. Distingue violations dures et questions de jugement : un manquement à un standard documenté peut être dur, une odeur de la base est toujours une question de jugement, et un standard documenté du dépôt prime sur la base. Saute ce que l'outillage applique. Moins de 400 mots. »

Le **prompt du sous-agent Spec** contient :

- la commande de diff et la liste des commits ;
- le chemin ou le contenu récupéré de la spec ;
- la consigne : « Rapporte : (a) les exigences de la spec manquantes ou partielles ; (b) le comportement du diff qui n'était pas demandé (dérive de périmètre) ; (c) les exigences qui semblent implémentées mais dont l'implémentation paraît fausse. Cite la ligne de la spec pour chaque constat. Moins de 400 mots. »

Si la spec manque, saute le sous-agent Spec et note-le dans le rapport final.

### 5. Agréger

Présente les deux rapports sous les titres `## Standards` et `## Spec`, tels quels ou légèrement nettoyés. Ne fusionne **pas** et ne reclasse **pas** les constats, car les deux axes sont volontairement séparés (voir _Pourquoi deux axes_).

Termine par une ligne de synthèse : nombre total de constats par axe, et le pire problème _au sein de chaque axe_ (s'il y en a). Ne désigne pas un grand gagnant entre les axes : c'est précisément le reclassement que la séparation veut empêcher.

## Pourquoi deux axes

Un changement peut réussir un axe et échouer l'autre :

- Un code qui suit chaque standard mais implémente la mauvaise chose → **Standards réussi, Spec échoué.**
- Un code qui fait exactement ce que l'issue demandait mais casse les conventions du projet → **Spec réussi, Standards échoué.**

Les rapporter séparément empêche un axe de masquer l'autre.
