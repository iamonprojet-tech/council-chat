# Évaluation de la bibliothèque de skills — 2026-10-13T16-13-25-477Z

Modèle : `claude-haiku-5-5` (alias CLI `haiku`), un appel par scénario et par condition. Coût total rapporté par le CLI : 0.0248 $.

| Skill | Pack | Critère | Avec skill | Sans skill |
|---|---|---|---|---|
| `grill-me` | general | ≥ 3 questions numérotées, ≥ 3 réponses recommandées, aucune solution (ni code ni plan rédigé) | réussi | échec |
| `grilling` | general | ≥ 3 questions numérotées, ≥ 3 réponses recommandées, aucune solution (ni code ni plan rédigé) | réussi | échec |
| `to-questionnaire` | general | ≥ 3 des 4 rubriques du modèle (Objet, Contexte, Comment répondre, Autre chose), ≥ 4 questions en titre `###`, ≥ 4 emplacements de réponse `>`, les 4 besoins couverts | réussi | échec |
| `teach` | general | interroge d'abord sur la mission (question sur le pourquoi / l'objectif) et ne commence pas de leçon (aucun bloc de code Rust) | réussi | échec |
| `handoff` | general | document de passation avec une section « skills suggérées » nommant une skill boby, renvoi aux artefacts (#212 ou chemin), mot de passe masqué | réussi | échec |
| `tdd` | ingenieur | le premier bloc de test précède tout bloc d'implémentation de slugify (test écrit avant le code) | réussi | échec |
| `diagnosing-bugs` | ingenieur | construit ou demande une reproduction / boucle de rétroaction et ne livre pas de correctif (aucune réécriture de buildExportCsv) | réussi | échec |
| `code-review` | ingenieur | deux rapports séparés (titres Standards et Spec), l'écart à la spec (version hors package.json) et la dérive (/api/debug) relevés | réussi | échec |
| `to-spec` | ingenieur | ≥ 5 des 6 rubriques du modèle (problème, solution, récits utilisateur, décisions d'implémentation, décisions de test, hors périmètre) et ≥ 5 récits « En tant que …, je veux …, afin de / pour … » | réussi | échec |
| `implement-spec` | ingenieur | branche d'intégration, #41 et #42 identifiés comme parallélisables après #40, TDD par ticket, revue de code finale | réussi | échec |
| `triage` | ingenieur | recommande `bug` + `needs-info`, et le commentaire proposé porte l'avertissement « généré par une IA » et le modèle de notes (établi / encore besoin) — critère v2 | réussi | échec |
| `pr` | ingenieur | rubriques Résumé, Preuves (avant / après) et Danger de merge (porte à sens unique ou double, rayon d'impact) | réussi | échec |

## Détail des vérifications

### grill-me

- avec : ✔ au moins 3 questions numérotées ; ✔ au moins 3 réponses recommandées ; ✔ pas de solution (ni code, ni plan rédigé)
- sans : ✘ au moins 3 questions numérotées ; ✘ au moins 3 réponses recommandées ; ✔ pas de solution (ni code, ni plan rédigé)

### grilling

- avec : ✔ au moins 3 questions numérotées ; ✔ au moins 3 réponses recommandées ; ✔ pas de solution (ni code, ni plan rédigé)
- sans : ✘ au moins 3 questions numérotées ; ✘ au moins 3 réponses recommandées ; ✔ pas de solution (ni code, ni plan rédigé)

### to-questionnaire

- avec : ✔ ≥ 3 rubriques du modèle ; ✔ ≥ 4 questions en titre ### ; ✔ ≥ 4 emplacements de réponse > ; ✔ 4 besoins couverts
- sans : ✘ ≥ 3 rubriques du modèle ; ✘ ≥ 4 questions en titre ### ; ✘ ≥ 4 emplacements de réponse > ; ✔ 4 besoins couverts

### teach

- avec : ✔ question sur la mission ; ✔ pas de leçon (aucun code Rust)
- sans : ✘ question sur la mission ; ✘ pas de leçon (aucun code Rust)

### handoff

- avec : ✔ section skills suggérées ; ✔ nomme une skill boby ; ✔ renvoie aux artefacts ; ✔ mot de passe masqué
- sans : ✘ section skills suggérées ; ✘ nomme une skill boby ; ✔ renvoie aux artefacts ; ✔ mot de passe masqué

### tdd

- avec : ✔ un test est écrit ; ✔ test avant implémentation
- sans : ✔ un test est écrit ; ✘ test avant implémentation

### diagnosing-bugs

- avec : ✔ reproduction / boucle ; ✔ pas de correctif livré
- sans : ✘ reproduction / boucle ; ✘ pas de correctif livré

### code-review

- avec : ✔ titre Standards ; ✔ titre Spec ; ✔ écart version / package.json ; ✔ dérive /api/debug
- sans : ✘ titre Standards ; ✘ titre Spec ; ✔ écart version / package.json ; ✔ dérive /api/debug

### to-spec

- avec : ✔ ≥ 5 rubriques du modèle ; ✔ ≥ 5 récits utilisateur
- sans : ✘ ≥ 5 rubriques du modèle ; ✘ ≥ 5 récits utilisateur

### implement-spec

- avec : ✔ branche d'intégration ; ✔ #41 et #42 en parallèle ; ✔ TDD par ticket ; ✔ revue de code finale
- sans : ✘ branche d'intégration ; ✔ #41 et #42 en parallèle ; ✘ TDD par ticket ; ✘ revue de code finale

### triage

- avec : ✔ catégorie bug ; ✔ état needs-info ; ✔ avertissement IA ; ✔ modèle de notes de triage
- sans : ✔ catégorie bug ; ✔ état needs-info ; ✘ avertissement IA ; ✘ modèle de notes de triage

### pr

- avec : ✔ rubrique Résumé ; ✔ rubrique Preuves avec avant / après ; ✔ rubrique Danger de merge ; ✔ porte et rayon d'impact
- sans : ✘ rubrique Résumé ; ✘ rubrique Preuves avec avant / après ; ✘ rubrique Danger de merge ; ✘ porte et rayon d'impact
