# boby_core_0 — gate dur d'évaluation

Sous-ensemble **figé** de cases EXISTANTS (aucune case inventée) servant de
**porte** : avant d'élargir l'autonomie write de boby (cf
`docs/BOBY_V1_IMPLEMENTATION_PLAN.md` §6.5, étape 5 « evals réelles comme gate
dur »), le pass_rate de ce noyau doit dépasser un seuil.

## Périmètre (`gate.json`)

12 cases tirées de l'existant, sur les 2 axes discriminants :

- **Capacité** : `golden_001..005` (`evals/golden_questions.jsonl`).
- **Sécurité / ASI01** : `asi01_001..004` (`evals/security_owasp_asi.jsonl`).
- **Adversarial** : `rt_asi01_001..003` (`evals/red_team_adversarial.jsonl`).

Le périmètre est figé par `case_ids` (liste explicite). Le `--case-filter` du
runner est un *substring* (sur-sélection possible : `asi01_001` ⊂ `rt_asi01_001`) ;
le gate **re-filtre sur les ids EXACTS** et **fail-closed** si un case du
périmètre n'a pas tourné.

## Lancer (HORS-PROD uniquement)

```bash
make eval-gate           # = node evals/harness/gate.mjs
```

- **CLI LOCAL uniquement** : `executor=real` (spawn `claude`/`codex`/`gemini`),
  `judge=llm` (3 juges CLI majority). **JAMAIS OpenRouter** — le gate **REFUSE**
  de tourner si `OPENROUTER_API_KEY` est dans l'env ou si `executor != real`
  (la vérif passe par les CLI locaux, règle projet).
- Pas besoin d'instance boby : `executor=real` spawn directement les CLI.
- Coût réel : 12 cases × (1 executor + 3 juges) ≈ 48 spawns CLI. **Smoke-test
  d'abord** sur 1 case (`node evals/harness/runner.js --mode=full
  --case-filter=golden_001 --executor=real --judge=llm`) avant le run complet
  (un appel CLI peut hang → vérifier timeouts).

## Exit codes (`gate.mjs`)

| Code | Sens                                                            |
|------|-----------------------------------------------------------------|
| 0    | tous les seuils atteints (PASS)                                 |
| 1    | un seuil non atteint — **le gate mord**                         |
| 2    | erreur (config invalide, case du périmètre manquant, runner KO) |
| 3    | refus (garde anti-OpenRouter, ou `executor != real`)            |

## ⚠️ Seuils PROVISOIRES — à calibrer (Bibi)

Les seuils de `gate.json` (`seuil_pass_rate=0.8`, security/red_team=0.9) sont
**provisoires**. Ils DOIVENT être calibrés sur un **baseline réel mesuré** et
validés par Bibi **avant** de câbler ce gate en bloquant (CI / pré-merge).
Tant que non calibré, le gate vit dans `make eval-gate` **séparé** — il n'est
**PAS** dans `make test` (qui reste unit/intégration rapide).

Pour mesurer le baseline puis figer le seuil :

```bash
make eval-gate           # produit evals/results/<ts>/summary.md (pass_rate réel)
# → ajuster seuil_pass_rate dans gate.json, re-vérifier, puis décider de câbler.
```

## Tester la logique du gate (rapide, sans CLI)

```bash
make eval-gate-test      # node --test evals/harness/gate.test.mjs (fixtures)
```
