# docs/decisions/ — ADR (Architecture Decision Records)

Format **MADR** (Markdown Architecture Decision Records). Voir
[adr.github.io](https://adr.github.io/) et la [spec MADR](https://adr.github.io/madr/).

## Quand écrire une ADR

- Choix technique transverse qui engage plus d'une feature.
- Adoption ou abandon d'une dépendance majeure.
- Changement structurel d'architecture.
- Compromis sécu / perf / maintenance non trivial.

**Pas** d'ADR pour : choix locaux à une feature (→ spec), conventions de
code (→ AGENTS.md), résolutions de bug (→ commit message).

## Format

Un fichier `NNNN-<slug>.md` (NNNN = 4 chiffres, croissant).

Template : `0000-template.md`.

## Cycle

1. Statut `Proposed` à la création.
2. Review d'au moins une autre IA + Bibi.
3. Merge → statut `Accepted`.
4. Si une décision plus tard la remplace : **NOUVELLE ADR** qui `Supersedes`
   l'ancienne. L'ancienne passe en `Superseded by NNNN`.
5. Une ADR `Accepted` n'est **jamais éditée** (sauf typos / liens cassés).

## Index actuel

(à mettre à jour à chaque ajout)

- 0000 — Template
