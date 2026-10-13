---
name: triage
description: "Faire avancer les issues et les PR externes dans une machine à états de rôles de triage : catégoriser, vérifier, interroger si besoin et rédiger des briefs prêts pour un agent. Invocation manuelle : $triage."
license: MIT
metadata:
  pack: ingenieur
  source: https://github.com/mattpocock/skills
  source_path: "skills/engineering/triage/SKILL.md (+ AGENT-BRIEF.md, OUT-OF-SCOPE.md)"
  source_commit: 49dd158d1076134a641b33efb035946536778336
  author: Matt Pocock
  copyright: Copyright (c) 2026 Matt Pocock
  license: MIT (voir THIRD_PARTY_NOTICES.md)
  adaptation: "traduction française ; AGENT-BRIEF.md et OUT-OF-SCOPE.md intégrés en fin de skill, exemples longs omis (boby n'injecte pas les fichiers annexes) ; outil Skill remplacé par la skill boby grilling (domain-modeling et /setup-matt-pocock-skills non importées) ; noms canoniques des rôles conservés en anglais (ce sont des labels) ; sans skills.view, l'utilisateur joint $grilling lui-même (revue Codex)"
---

# Triage

Fais avancer les issues du tracker du projet dans une petite machine à états de rôles de triage.

Si ce dépôt traite les pull requests externes comme une surface de demandes (voir la configuration du tracker), le triage les couvre aussi : **une PR est une issue avec du code joint**, avec les mêmes rôles, les mêmes états et la même machine, et quelques écarts marqués « pour une PR » ci-dessous. Résous un `#42` nu en issue ou en PR selon la configuration du tracker.

Chaque commentaire ou issue publié sur le tracker pendant le triage **doit** commencer par cet avertissement :

```
> *Ceci a été généré par une IA pendant le triage.*
```

## Rôles

Deux rôles de **catégorie** :

- `bug` : quelque chose est cassé
- `enhancement` : nouvelle fonctionnalité ou amélioration

Cinq rôles d'**état** :

- `needs-triage` : le mainteneur doit évaluer
- `needs-info` : en attente d'informations du rapporteur
- `ready-for-agent` : entièrement spécifié, prêt pour un agent autonome
- `ready-for-human` : nécessite une implémentation humaine
- `wontfix` : ne sera pas traité

Pour une PR, les mêmes états se lisent par rapport au code joint : `ready-for-agent` signifie qu'un brief est joint et qu'un agent doit faire l'étape suivante sur le diff ; `ready-for-human` signifie qu'elle est prête à être fusionnée par un humain.

Chaque issue triée porte exactement un rôle de catégorie et un rôle d'état. Si des rôles d'état se contredisent, signale-le et demande au mainteneur avant toute autre chose.

Ce sont des noms de rôles canoniques. Les libellés réels du tracker peuvent différer. La correspondance devrait t'avoir été indiquée (contexte du projet, `AGENTS.md`) ; sinon, demande-la à l'utilisateur.

Transitions d'état : une issue sans label passe normalement d'abord en `needs-triage` ; de là, elle va en `needs-info`, `ready-for-agent`, `ready-for-human` ou `wontfix`. `needs-info` revient en `needs-triage` quand le rapporteur répond. Le mainteneur peut forcer à tout moment ; signale les transitions inhabituelles et demande avant de continuer.

## Invocation

Le mainteneur invoque `$triage` et décrit ce qu'il veut en langage naturel. Interprète la demande et agis. Exemples :

- « Montre-moi ce qui demande mon attention »
- « Regardons #42 » (issue ou PR)
- « Passe #42 en ready-for-agent »
- « Qu'est-ce qui est prêt pour les agents ? »

## Montrer ce qui demande l'attention

Interroge le tracker et présente trois paquets, du plus ancien au plus récent :

1. **Sans label** : jamais triées.
2. **`needs-triage`** : évaluation en cours.
3. **`needs-info` avec une activité du rapporteur depuis les dernières notes de triage** : à réévaluer.

Quand les PR sont dans le périmètre, inclus les PR externes dans ces paquets et marque chaque ligne `[PR]` ou `[issue]`. La découverte ne fait remonter que les PR _externes_ (la configuration du tracker définit qui compte comme externe) : la PR en cours d'un collaborateur n'est pas du travail de triage. Ce filtre ne vaut que pour la découverte ; une PR nommée explicitement est toujours triée, quel que soit son auteur.

Montre les comptes et un résumé d'une ligne par élément. Laisse le mainteneur choisir.

## Trier une issue ou une PR précise

1. **Rassembler le contexte.** Lis l'issue ou la PR en entier (corps, commentaires, labels, auteur, dates ; pour une PR, le diff aussi). Analyse les notes de triage antérieures pour ne pas reposer des questions résolues. Explore le code avec le glossaire métier du projet (`GLOSSARY.md` s'il existe), en respectant les ADR de la zone (s'il y en a). Fais deux vérifications dans le code : (a) **redondance** : cherche une implémentation existante du comportement demandé par concept métier (pas seulement par les mots de la demande), et indique où tu as cherché. Si elle existe, c'est un `wontfix` déjà implémenté (étape 5). (b) **refus antérieur** : lis `.out-of-scope/*.md` et fais remonter tout ce qui ressemble à cette demande.

2. **Recommander.** Donne au mainteneur ta recommandation de catégorie et d'état avec ton raisonnement, plus un bref résumé du code pertinent pour la demande (y compris si c'est déjà implémenté). Attends ses instructions.

3. **Vérifier l'affirmation.** Avant tout interrogatoire, vérifie que l'affirmation tient. Pour un bug, reproduis-le à partir des étapes du rapporteur. Pour une PR, confirme que le diff fait ce qu'il prétend : récupère-la, lance les tests ou commandes pertinents. Rapporte ce qui s'est passé : confirmé (avec le chemin de code), échoué, ou détails insuffisants (signal fort de `needs-info`). Une vérification confirmée rend le brief d'agent bien plus solide.

4. **Interroger (si besoin).** Si la demande doit être étoffée, applique la skill boby `grilling` (lue par l'outil `skills.view` avec `{"name": "grilling"}`, ou présente dans tes procédures si l'utilisateur a tapé `$grilling` ; sinon, demande-lui de répondre avec `$grilling` en tête de message, un `$` n'étant lu que dans son message) et mets la demande en forme un tour de questions à la fois, en affinant les termes métier et en mettant à jour `GLOSSARY.md` et les ADR au fil des décisions.

5. **Appliquer l'issue :**
   - `ready-for-agent` : publie un commentaire de brief d'agent (voir « Brief d'agent »).
   - `ready-for-human` : même structure qu'un brief d'agent, en notant pourquoi ce n'est pas délégable (arbitrages, accès externe, décisions de conception, tests manuels).
   - `needs-info` : publie des notes de triage (modèle ci-dessous).
   - Pour `wontfix`, ferme l'issue, avec un commentaire qui dépend de la _raison_ :
     - **Déjà implémenté** : le changement existe déjà dans le code. Indique où il vit ; n'écris **pas** dans `.out-of-scope/` (cette base est pour les demandes _refusées_, pas construites).
     - **Refusé (bug)** : donne une explication polie, puis ferme.
     - **Refusé (enhancement)** : écris dans `.out-of-scope/`, mets-y un lien depuis un commentaire, puis ferme (voir « Base hors périmètre »).
   - `needs-triage` : applique le rôle. Commentaire facultatif s'il y a un progrès partiel.

## Changement d'état rapide

Si le mainteneur dit « passe #42 en ready-for-agent », fais-lui confiance et applique directement le rôle. Confirme ce que tu vas faire (changements de rôle, commentaire, fermeture), puis agis. Saute l'interrogatoire. Si tu passes en `ready-for-agent` sans séance d'interrogatoire, demande s'il veut un brief d'agent.

## Modèle de notes needs-info

```markdown
## Notes de triage

**Ce que nous avons établi jusqu'ici :**

- point 1
- point 2

**Ce dont nous avons encore besoin de votre part (@rapporteur) :**

- question 1
- question 2
```

Consigne tout ce qui a été résolu pendant l'interrogatoire sous « établi jusqu'ici » pour que le travail ne soit pas perdu. Les questions doivent être précises et actionnables, pas « merci de donner plus d'infos ».

## Reprendre une séance précédente

Si des notes de triage antérieures existent sur l'issue ou la PR, lis-les, vérifie si le rapporteur a répondu aux questions en suspens, et présente un état à jour avant de continuer. Ne repose pas les questions résolues.

## Brief d'agent

Un brief d'agent est un commentaire structuré publié sur une issue ou une PR quand elle passe en `ready-for-agent`. C'est la spécification qui fait autorité pour l'agent autonome : le corps d'origine et la discussion sont du contexte, le brief est le contrat. Pour une issue, il décrit le changement à construire ; pour une PR, ce qu'il reste à faire _sur le diff existant_.

- **La durabilité avant la précision.** L'issue peut attendre des jours ou des semaines ; le code changera entre-temps. Décris interfaces, types et contrats de comportement ; nomme les types, signatures de fonctions ou formes de configuration à chercher ou modifier. Ne cite ni chemins de fichiers ni numéros de ligne, et ne suppose pas que la structure actuelle restera la même.
- **Comportemental, pas procédural.** Décris **ce que** le système doit faire, pas **comment** l'implémenter (« le type `SkillConfig` doit accepter un champ facultatif `schedule` de type `CronExpression` », pas « ouvre src/types/skill.ts et ajoute un champ ligne 42 »).
- **Critères d'acceptation complets.** Chaque critère est concret, testable et vérifiable indépendamment (pas « le triage doit bien marcher »).
- **Limites de périmètre explicites.** Dis ce qui est hors périmètre, pour éviter les dorures et les suppositions sur les fonctionnalités voisines.

```markdown
## Brief d'agent

**Catégorie :** bug / enhancement
**Résumé :** description en une ligne de ce qui doit se passer

**Comportement actuel :**
Ce qui se passe aujourd'hui (pour un bug, le comportement cassé ; pour une amélioration, l'existant).

**Comportement attendu :**
Ce qui doit se passer une fois le travail terminé, cas limites et erreurs compris.

**Interfaces clés :**
- `NomDeType` : ce qui doit changer et pourquoi
- type de retour de `nomDeFonction()` : actuel contre attendu
- forme de configuration : nouvelles options éventuelles

**Critères d'acceptation :**
- [ ] critère précis et testable 1
- [ ] critère précis et testable 2

**Hors périmètre :**
- ce qui ne doit PAS être changé ici
- fonctionnalité voisine distincte
```

Un mauvais brief n'a pas de catégorie, décrit vaguement (« le truc du triage est cassé »), cite des chemins et des numéros de ligne qui vieilliront, et n'a ni critères d'acceptation, ni limites de périmètre, ni comportement actuel contre attendu.

## Base hors périmètre

Le dossier `.out-of-scope/` du dépôt garde la trace durable des demandes de fonctionnalité refusées : la mémoire de _pourquoi_ c'était refusé, et la déduplication des demandes futures. Un fichier par **concept** (`dark-mode.md`, `plugin-system.md`), pas par issue, écrit comme un court document de conception : un titre `# Nom du concept`, la décision, une section `## Pourquoi c'est hors périmètre` avec une raison substantielle et durable (périmètre ou philosophie du projet, contrainte technique, choix stratégique ; jamais « pas le temps », qui est un report et non un refus), puis `## Demandes antérieures` listant les issues.

Pendant le triage (étape 1), lis tous les fichiers de `.out-of-scope/`. La correspondance se fait par concept, pas par mot-clé (« thème de nuit » correspond à `dark-mode.md`). En cas de correspondance, dis-le au mainteneur : « Cela ressemble à `.out-of-scope/dark-mode.md`. Nous l'avions refusé parce que [raison]. Est-ce toujours le cas ? » Il peut confirmer (l'issue rejoint la liste des demandes antérieures, puis est fermée), reconsidérer (le fichier est mis à jour ou supprimé, l'issue suit le triage normal) ou contester le rapprochement (triage normal).

N'écris dans `.out-of-scope/` que quand une **amélioration** (pas un bug) est _refusée_ en `wontfix`, PR comprises ; jamais pour un « déjà implémenté », qui fausserait la déduplication. Déroulé : vérifier si un fichier correspondant existe ; si oui, ajouter l'issue à ses demandes antérieures ; sinon, créer le fichier ; commenter l'issue en expliquant la décision et en citant le fichier ; fermer avec le label `wontfix`. Si le mainteneur change d'avis plus tard, supprime le fichier ; les anciennes issues ne sont pas rouvertes.
