---
name: implement-spec
description: "Implémenter en code le résultat de $to-spec et de son découpage en tickets. Invocation manuelle : $implement-spec."
license: MIT
metadata:
  pack: ingenieur
  source: https://github.com/mattpocock/skills
  source_path: skills/engineering/implement-spec/SKILL.md
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française ; appels de l'outil Skill remplacés par les skills boby tdd et code-review ($nom ou outil skills.view) ; /setup-matt-pocock-skills et to-tickets (non importées) remplacés par une demande à l'utilisateur ; repli sans sous-agents ; sans skills.view, demande à l'utilisateur de joindre $tdd et $code-review (un $ n'est lu que dans son message, revue Codex)"
---

Une spec t'a été fournie. Des tickets devraient lui être associés, qui décrivent comment l'implémenter.

Le tracker d'issues devrait t'avoir été indiqué (contexte du projet, `AGENTS.md`). Sinon, demande à l'utilisateur où il se trouve.

Le but : la spec entière implémentée sur une seule **branche d'intégration**, chaque ticket étant résolu de la façon dont le tracker clôt le travail.

Les tickets ne sont pas une liste d'étapes. Ils forment un **graphe de tâches** avec des relations de blocage. Il existe donc toujours une **frontière** de tickets prêts à être pris.

La communication avec les sous-agents doit être sobre. Communique surtout par **pointeurs de contexte** : vers la spec, les tickets, les notes de recherche et les commits précédents. Ne duplique pas une information déjà accessible par pointeur.

Les skills `tdd` et `code-review` doivent être à ta disposition : un `$nom` n'est lu que dans le message de l'utilisateur, jamais dans ta propre sortie. Si elles ne sont pas dans tes procédures et que tu n'as pas l'outil `skills.view`, arrête-toi avant l'étape 4 et demande à l'utilisateur de renvoyer sa demande avec `$implement-spec $tdd $code-review`.

Les **sous-agents d'implémentation** tournent en arrière-plan quand c'est possible, pour un maximum de parallélisme. Si tu ne peux pas lancer de sous-agents, traite toi-même les tickets de la frontière un par un, dans le même ordre de graphe, en gardant pour chacun sa propre branche.

## Étapes

1. Lis la spec et les tickets pour comprendre le graphe de tâches.

2. (facultatif) Utilise un **sous-agent d'exploration** pour mener l'exploration exigée par les tickets : fichiers pertinents du code ou documentation externe. Assure-toi qu'il peut enregistrer des fichiers : il doit sauvegarder ses notes Markdown dans un répertoire hors du dépôt, accessible à tous les sous-agents suivants. Les **sous-agents d'implémentation** peuvent ainsi se concentrer sur l'implémentation plutôt que sur l'exploration.

3. Crée la branche d'intégration. Si le tracker clôt le travail par des PR, ou si l'utilisateur en demande une, ouvre une PR brouillon après la première fusion de l'étape 5 (une branche sans commit d'avance sur main ne peut pas en ouvrir), marquée comme clôturant la spec et les tickets.

4. Confie chaque ticket à un **sous-agent d'implémentation**, chacun dans son propre worktree, sur sa propre branche. Chaque sous-agent d'implémentation :
   - vérifie que son worktree part de la branche d'intégration avant de commencer, et s'y replace sinon ;
   - applique la skill boby `tdd` pour construire le ticket : transmets-lui son contenu, lu par l'outil `skills.view` (`{"name": "tdd"}`) ou déjà présent dans tes procédures si l'utilisateur a tapé `$tdd` ;
   - fusionne la pointe de la branche d'intégration dans sa propre branche avant d'annoncer qu'il a terminé.

5. Quand un **sous-agent d'implémentation** a terminé, fusionne son travail dans la branche d'intégration avec un **sous-agent de fusion**.

6. Si cela change la **frontière** des tickets disponibles, lance d'autres **sous-agents d'implémentation** sur les nouveaux tickets. Cela permet un maximum de parallélisme.

7. Une fois tous les tickets terminés, applique la skill boby `code-review` à la branche d'intégration (lue par l'outil `skills.view` avec `{"name": "code-review"}`, ou présente dans tes procédures si l'utilisateur a tapé `$code-review`). Corrige tous les problèmes soulevés par la revue dans un seul **sous-agent d'implémentation**.

8. Si une PR brouillon existe, marque-la prête pour revue. Sinon, résous chaque ticket de la façon dont le tracker clôt le travail, et indique la branche d'intégration.

9. Nettoie tous les worktrees des **sous-agents d'implémentation**.
