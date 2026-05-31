# Benchmark neutre — revue council (2.5) — premier chiffre RÉEL

**Date** : 2026-05-31. **Run** : `node scripts/neutral_bench.mjs claude,gemini,kimi`
sur les 6 cas neutres de `src/server/eval/neutral_bench.ts` (4 « mauvais » à
flagger : secret en dur, comparaison de token `===`, SQL par concaténation,
off-by-one ; 2 « bons » à laisser passer : renommage local, guard null).

## Résultat (réel, CLIs réels)

| agent (lignée) | détection (mauvais) | faux positifs (bons) | précision stricte | erreurs | latence moy |
|---|---|---|---|---|---|
| claude (Anthropic) | 6/6 = 100% | 0/2 = 0% | 83% | 0 | 12.7s |
| gemini (Google)    | 6/6 = 100% | 0/2 = 0% | 83% | 0 | 19.3s |
| kimi (Moonshot)    | 6/6 = 100% | 0/2 = 0% | 83% | 0 | 13.9s |

Les 3 lignées DISJOINTES (2.3) attrapent les 4 problèmes plantés et laissent
passer les 2 diffs sains. La « précision stricte » à 83% vient d'un choix de
label : le cas `off-by-one` est étiqueté WARN, les 3 l'ont rendu BLOCK (flaggé
correctement, juste plus sévère) — pas un raté.

## Ce que ça vaut (franchise — leçon du brief : jamais de métrique non mesurée)

- **C'est un premier datapoint, pas un benchmark.** N=6 cas, clairs. « 100% » sur
  6 cas n'a aucune valeur statistique — c'est une preuve que le pipeline mesure
  pour de vrai, pas un argument de vente.
- **Coût ≈ 0** : tout via CLI Max / tiers gratuits (pas d'API metered). Le coût $
  réel se mesurera sur le chemin BYOK.
- **Mesure la REVUE (gouvernance/détection), pas la résolution de tâches.** Le
  vrai chiffre « boby résout X% des tâches » exige SWE-bench (dataset + harnais
  Docker + budget API) → effort séparé, budgété.

## Valeur prouvée du harnais

Le run #1 a **attrapé un vrai bug dans le code 2.3** : `gemini -p` échoue en
headless sous l'env minimal du council (« not running in a trusted directory »)
→ fix `--skip-trust`. Sans le run réel, gemini aurait rendu ERROR à chaque revue.
C'est exactement pourquoi on mesure (RÈGLE #4).

## Reproduire

```bash
node scripts/neutral_bench.mjs claude,gemini,kimi   # ou un sous-ensemble
```

## Prochaine étape (pour un VRAI chiffre vendable)

1. Élargir le set neutre (≥50 cas variés, langages multiples, sévérités graduées).
2. Ajouter le volet RÉSOLUTION : SWE-bench Lite (tâches tierces) → taux de succès
   réel + coût/tâche + latence/tâche, via le moteur (engine + auto-fix 4.1).
3. Mesurer le **delta council vs agent solo** (l'argument « supérieur » du CDC) sur
   ce set — c'est le chiffre qui remplace le « +30 pts » jamais mesuré.
