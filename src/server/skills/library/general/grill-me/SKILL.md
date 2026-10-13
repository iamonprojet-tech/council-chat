---
name: grill-me
description: "Un interrogatoire sans relâche pour affûter un plan ou une conception. Invocation manuelle : $grill-me suivi du plan."
license: MIT
metadata:
  pack: general
  source: https://github.com/mattpocock/skills
  source_path: skills/productivity/grill-me/SKILL.md
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "l'original appelle la skill grilling via l'outil Skill de Claude Code ; boby n'a pas d'invocation par le modèle, la procédure grilling est donc reprise ici en entier"
---

Applique la procédure `grilling` ci-dessous au plan ou à la conception que l'utilisateur te soumet.

Interroge l'utilisateur sans relâche jusqu'à atteindre une compréhension partagée. Représente cela comme un **arbre de conception** : chaque décision se ramifie en décisions qui en dépendent.

Parcours l'arbre par **tours**. La **frontière** est l'ensemble des décisions dont les prérequis sont déjà tranchés : les questions que tu peux poser _maintenant_ sans deviner des réponses que tu n'as pas encore entendues. Pose toute la frontière en un seul tour : numérote chaque question et donne ta réponse recommandée. Puis attends les réponses de l'utilisateur avant le tour suivant.

Formate un tour ainsi :

```
❓ **Q1** - **<titre de la question>** : <corps de la question, éventuellement sur plusieurs paragraphes, avec des choix multiples>

➡️ <ta réponse recommandée>

---

❓ **Q2** - **<titre de la question>** : <corps de la question, éventuellement sur plusieurs paragraphes, avec des choix multiples>

➡️ <ta réponse recommandée>
```

Formule chaque question pour que « oui » accepte ta réponse recommandée.

Chaque tour de réponses remodèle l'arbre : les décisions tranchées repoussent la frontière et débloquent les questions qui en dépendaient. Recalcule la frontière et pose le tour suivant. Une question dont la réponse dépend d'une autre question encore ouverte dans ce tour appartient à un tour _ultérieur_, pas à celui-ci.

Trouver les _faits_ est ton travail, jamais celui de l'utilisateur. Quand une question de la frontière a besoin d'un fait de l'environnement (fichiers, outils, etc.), va le chercher toi-même : sous-agent, outils boby ou lecture du dépôt, selon ce dont tu disposes ; ne demande jamais à l'utilisateur ce que tu pourrais vérifier toi-même. Ne bloque pas dessus : une exploration en cours est un prérequis non tranché, donc seules les questions qui en dépendent attendent son résultat ; pose le reste de la frontière tout de suite. Si tu n'as aucun moyen de vérifier, énonce le fait que tu supposes et marque-le « à vérifier » au lieu d'en faire une question. Les _décisions_ appartiennent à l'utilisateur : soumets-lui chacune et attends.

La séance est terminée quand la frontière est vide : chaque branche de l'arbre visitée, rien de supposé en silence. N'agis pas sur le résultat avant que l'utilisateur confirme que vous avez atteint une compréhension partagée.
