---
name: to-spec
description: "Transformer la conversation en cours en spec et la publier dans le tracker d'issues du projet : pas d'interrogatoire, seulement la synthèse de ce qui a déjà été discuté. Invocation manuelle : $to-spec."
license: MIT
metadata:
  pack: ingenieur
  source: https://github.com/mattpocock/skills
  source_path: skills/engineering/to-spec/SKILL.md
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française (titres du modèle compris) ; /setup-matt-pocock-skills (non importée) remplacé par une demande à l'utilisateur ; repli sans tracker : la spec est rendue dans la réponse ; GLOSSARY.md et ADR restent des conventions facultatives"
---

Cette skill prend le contexte de la conversation en cours et ta compréhension du code, et produit une spec. N'interroge PAS l'utilisateur : synthétise seulement ce que tu sais déjà.

Le tracker d'issues et le vocabulaire des labels de triage devraient t'avoir été indiqués (contexte du projet, `AGENTS.md`). Sinon, demande-les à l'utilisateur ; en attendant, rends la spec dans ta réponse.

## Déroulé

1. Explore le dépôt pour comprendre l'état actuel du code, si ce n'est pas déjà fait. Utilise tout au long de la spec le vocabulaire du glossaire métier du projet (`GLOSSARY.md` s'il existe), et respecte les ADR (s'il y en a) de la zone que tu touches.

2. Esquisse les seams auxquels tu vas tester la fonctionnalité. Préfère les seams existants aux nouveaux. Prends le seam le plus haut possible. S'il faut de nouveaux seams, propose-les au point le plus haut possible. Moins il y a de seams dans le code, mieux c'est : l'idéal est un seul.

Vérifie avec l'utilisateur que ces seams correspondent à ses attentes.

3. Rédige la spec avec le modèle ci-dessous, puis publie-la dans le tracker d'issues du projet (ou, sans accès au tracker, rends-la dans ta réponse). Applique le label de triage `ready-for-agent` : pas besoin d'autre triage.

<modele-spec>

## Énoncé du problème

Le problème que rencontre l'utilisateur, de son point de vue.

## Solution

La solution au problème, du point de vue de l'utilisateur.

## Récits utilisateur

Une LONGUE liste numérotée de récits utilisateur. Chaque récit suit le format :

1. En tant que <acteur>, je veux <fonctionnalité>, afin de <bénéfice>

<exemple-recit>
1. En tant que client d'une banque mobile, je veux voir le solde de mes comptes, afin de prendre des décisions de dépense mieux informées
</exemple-recit>

Cette liste doit être extrêmement complète et couvrir tous les aspects de la fonctionnalité.

## Décisions d'implémentation

La liste des décisions d'implémentation prises. Elle peut inclure :

- les modules qui seront construits ou modifiés ;
- les interfaces de ces modules qui seront modifiées ;
- les précisions techniques du développeur ;
- les décisions d'architecture ;
- les changements de schéma ;
- les contrats d'API ;
- les interactions particulières.

N'inclus PAS de chemins de fichiers ni d'extraits de code précis : ils risquent d'être vite périmés.

Exception : si un prototype a produit un extrait qui encode une décision plus précisément que la prose (machine à états, reducer, schéma, forme de type), intègre-le dans la décision concernée et note brièvement qu'il vient d'un prototype. Réduis-le aux parties riches en décisions, pas une démo fonctionnelle : juste l'essentiel.

## Décisions de test

La liste des décisions de test prises. Inclure :

- une description de ce qui fait un bon test (ne tester que le comportement externe, pas les détails d'implémentation) ;
- les modules qui seront testés ;
- l'existant (tests similaires déjà présents dans le code).

## Hors périmètre

Une description de ce qui est hors du périmètre de cette spec.

## Notes complémentaires

Toute note complémentaire sur la fonctionnalité.

</modele-spec>
