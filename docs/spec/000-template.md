# NNN — <Titre court de la feature>

- **Statut** : draft | proposed | accepted | superseded
- **Auteur** : <agent ou humain>
- **Date** : YYYY-MM-DD
- **Lien PR** : <à remplir au merge>
- **Supersedes** : (spec précédente si applicable)

---

## Goal

Une phrase. Quelle valeur produit cette feature pour l'utilisateur final
(Bibi ou un client) ? Si tu ne peux pas le dire en une phrase, le scope
est trop large.

## Non-goals

Liste explicite de ce qu'on **n'ambitionne pas** dans cette spec. Sert à
clore la discussion sur les extensions naturelles ("et si on faisait
aussi… ?"). 3-7 puces.

## Constraints

Tout ce qui borne la solution :

- **Sécurité** : ex. doit passer le pre-commit sécu (AGENTS.md §3).
- **Performance** : ex. P99 < 200 ms sur N=1000.
- **Données** : ex. ne JAMAIS persister X.
- **Plateforme** : ex. compatible Node 22 + SQLite.
- **Temps** : ex. livrable d'ici tag vN.N.0.
- **Budget** : ex. coût LLM < Y €/mois.

## Inputs

Ce qui entre dans le système.

| Source           | Forme            | Validation                          | Notes |
|------------------|------------------|--------------------------------------|-------|
| <ex: HTTP POST>  | <ex: JSON Zod X> | <ex: schema Zod ; reject 400 sinon>  |       |

## Outputs

Ce que le système produit.

| Destination      | Forme            | Garanties                            | Notes |
|------------------|------------------|--------------------------------------|-------|
| <ex: HTTP 200>   | <ex: JSON Y>     | <ex: idempotence par id, audit log>  |       |

## Acceptance

Critères **vérifiables** (tests, métriques, observables). Pas de
"l'utilisateur sera content".

- [ ] Test unitaire couvre cas X (lien : `tests/...`)
- [ ] Test E2E couvre flow Y
- [ ] Métrique Z visible en Jaeger sous le span `<name>`
- [ ] Coverage diff ≥ 80%
- [ ] Doc utilisateur ou commande `make help` mise à jour

## Risques / questions ouvertes

Lister honnêtement les zones grises. Mieux vaut une question ouverte
dans la spec qu'une mauvaise surprise au merge.
