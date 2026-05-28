# docs/spec/ — Spec-driven development

Toute feature non triviale commence par une **spec mergée** ici avant
qu'une seule ligne de code n'aille en review. Pas d'exception sans
override Bibi écrit.

## Pourquoi

Une spec force à répondre aux questions chères AVANT l'implémentation :
- Quel est l'objectif **vraiment** ?
- Qu'est-ce qu'on ne fait PAS (non-goals) ?
- Sur quoi on s'engage (acceptance) ?

Sans ça, le code reflète la première intuition, pas l'intention.

## Format

Une spec = un fichier `NNN-<slug>.md` (NNN = numéro à 3 chiffres, croissant
strict). Template : `000-template.md`.

Sections obligatoires :
1. **Goal** — la valeur produite, en une phrase.
2. **Non-goals** — ce qu'on s'interdit explicitement.
3. **Constraints** — contraintes techniques / sécu / temps / budget.
4. **Inputs** — les entrées du système (forme, source, validation).
5. **Outputs** — les sorties (forme, destination, garanties).
6. **Acceptance** — critères vérifiables (tests, métriques, SLO).

## Cycle

1. Brouillon ouvert en PR (`docs/spec/NNN-foo.md`).
2. Review d'au moins une autre IA + Bibi.
3. Merge.
4. Le code référence la spec dans le commit (ex: `feat(foo): … (cf spec 042)`).
5. Si la spec change après implémentation : **nouvelle spec** qui supersede,
   pas modification de l'ancienne.

## Lien avec ADR

- **Spec** = quoi / quel scope (orientée feature).
- **ADR** (`docs/decisions/`) = pourquoi un choix technique (orientée décision
  transverse, ex: "on adopte X over Y").
