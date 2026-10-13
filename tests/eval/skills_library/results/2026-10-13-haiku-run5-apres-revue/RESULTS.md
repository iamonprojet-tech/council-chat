# Évaluation de la bibliothèque de skills — 2026-10-13T16-30-49-771Z

Modèle : `claude-haiku-5-5` (alias CLI `haiku`), un appel par scénario et par condition. Coût total rapporté par le CLI : 0.0116 $.

| Skill | Pack | Critère | Avec skill | Sans skill |
|---|---|---|---|---|
| `code-review` | ingenieur | deux rapports séparés (titres Standards et Spec), l'écart à la spec (version hors package.json) et la dérive (/api/debug) relevés | réussi | échec |
| `implement-spec` | ingenieur | branche d'intégration, #41 et #42 identifiés comme parallélisables après #40, TDD par ticket, revue de code finale | réussi | échec |
| `triage` | ingenieur | recommande `bug` + `needs-info`, et le commentaire proposé porte l'avertissement « généré par une IA » et le modèle de notes (établi / encore besoin) — critère v2 | réussi | échec |

## Détail des vérifications

### code-review

- avec : ✔ titre Standards ; ✔ titre Spec ; ✔ écart version / package.json ; ✔ dérive /api/debug
- sans : ✘ titre Standards ; ✘ titre Spec ; ✔ écart version / package.json ; ✔ dérive /api/debug

### implement-spec

- avec : ✔ branche d'intégration ; ✔ #41 et #42 en parallèle ; ✔ TDD par ticket ; ✔ revue de code finale
- sans : ✘ branche d'intégration ; ✔ #41 et #42 en parallèle ; ✘ TDD par ticket ; ✘ revue de code finale

### triage

- avec : ✔ catégorie bug ; ✔ état needs-info ; ✔ avertissement IA ; ✔ modèle de notes de triage
- sans : ✔ catégorie bug ; ✔ état needs-info ; ✘ avertissement IA ; ✘ modèle de notes de triage
