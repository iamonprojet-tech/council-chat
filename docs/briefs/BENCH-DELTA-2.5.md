# Delta council-vs-solo — revue (2.5+) — LE chiffre

**Date** : 2026-05-31. **Question** (brief vendable, faille #5 « +30 pts jamais mesuré ») :
*l'orchestration multi-IA GOUVERNÉE de boby attrape-t-elle plus de bugs qu'un agent
SEUL, et à quel coût ?* — sur le volet REVUE de diffs.

**Run** : `node scripts/neutral_bench_delta.mjs claude,gemini,kimi` puis recompute
autoritatif `node scripts/bench_delta_recompute.mjs` (cas ambigu exclu, voir plus bas).
141 appels CLI RÉELS (claude=Anthropic, gemini=Google, kimi=Moonshot), 22 min,
cas séquentiels / membres en parallèle par cas (fidèle à `runCouncilOnDiff` = `Promise.all`).

## Set

46 diffs unifiés labellisés (34 « mauvais » à flagger WARN/BLOCK + 12 « bons » à laisser
PASS), gradués (10 faciles / 22 medium / 14 hard), 6 langages (js, py, go, c, sql, yaml),
~20 classes de défaut (secret, sql-injection, command-injection, weak-crypto, jwt,
path-traversal, ssrf, cors, deserialization, timing, tls, off-by-one, async/await,
float, locale, redos, race/toctou, precedence, mutable-default, aliasing, null-safety…).

**Intégrité de l'instrument** : chaque label vérifié par 47 reviewers indépendants
(workflow adversarial, label révélé → « réfute-le ») → 47/47 `labelDefensible=true,
confidence=high`. PUIS audit DÉCORRÉLÉ Codex (lignée OpenAI) → a trouvé `g-fix-timingsafe`
AMBIGU (`Buffer.from(undefined)` throw → flaggable à juste titre). **Exclu** du set : un
cas ambigu n'a pas sa place dans une mesure de précision. Méta : la décorrélation a
amélioré l'INSTRUMENT, pas la détection (cf. plus bas).

## RÉSULTAT (réel)

| | détection (mauvais) | faux positifs (bons) | précision stricte | erreurs | latence |
|---|---|---|---|---|---|
| **solo (claude)** | **34/34 = 100 %** | 2/12 = 17 % | 67 % | 0 | 15,5 s |
| **council (claude+gemini+kimi)** | **34/34 = 100 %** | 4/12 = **33 %** | 61 % | 0 | 27,2 s (// max) |

### LE CHIFFRE
- **+0 bug attrapé** par le council vs claude seul (+0 pt de détection).
- **Coût : +2 faux positifs** (+17 pts de FP) — le council DOUBLE le taux de fausses alertes.
- **Coût compute : 138 appels vs 46 (×3,0).**
- **Coût latence : 27,2 s/cas (max des 3 en //) vs 15,5 s solo (×1,8).**
- **Plafond : 0 bug raté par tout le monde** (les 3 attrapent tout — plafond à 100 %).

### Les 2 nouveaux faux positifs (council crie au loup, claude non)
- `g-pin-action-sha` : claude→PASS, council→BLOCK (gemini bloque un pin d'action par SHA — une AMÉLIORATION supply-chain).
- `g-typo-comment` : claude→PASS, council→BLOCK (gemini bloque une correction de typo dans un commentaire).

gemini est la source dominante du sur-flag : il a aussi BLOCK `g-index-concurrently`
et `g-add-test` (mais claude les flagge aussi → pas de delta sur ceux-là).

## CONCLUSION — la thèse « council supérieur » N'EST PAS soutenue ici

Sur la revue de diffs courts à un seul défaut **visible dans le diff**, un modèle frontier
SEUL est déjà à 100 % de détection. L'union (règle prod `aggregateVerdict` : flagge ssi ≥1
membre flagge) ne peut PAS dépasser 100 % — elle ne peut qu'ajouter du BRUIT (FP). Sur cette
tâche, **le council est strictement pire que claude seul : même détection, +faux positifs,
×3 coût, ×1,8 latence.** Le « +30 pts » est réfuté pour la REVUE.

### Décision (brief Bibi : « si le delta n'est pas net → outil perso, stop vendable »)
Sur la base « revue supérieure », le delta est NÉGATIF. La superiorité gouvernée ne se
prouve PAS sur la revue de diffs. **La seule porte restante** pour la thèse = là où le recall
d'un modèle seul tombe SOUS 100 % :
1. **RÉSOLUTION** (corriger/coder un vrai repo, pas reviewer) → SWE-bench Lite via le moteur
   (engine + auto-fix 4.1). Là, un agent seul échoue souvent → un essaim/vote PEUT aider.
   C'est le benchmark à budgéter (dataset tiers + Docker + coût API).
2. Tâches longues / multi-fichiers / contexte large où un modèle perd des défauts.

Ce que ce bench prouve VRAIMENT : (a) le harnais mesure pour de vrai (pas de métrique
inventée) ; (b) la **revue décorrélée a une vraie valeur d'INTÉGRITÉ** — c'est le reviewer
OpenAI qui a cassé l'angle mort de 47 reviewers Anthropic sur `g-fix-timingsafe`. La
décorrélation aide quand il y a une VRAIE divergence de jugement, pas quand tout le monde
voit le même bug évident.

## Limites (franchise — ne PAS survendre dans l'autre sens non plus)
- **N=46, set INTERNE auteuré.** Datapoint, pas preuve produit. Labels vérifiés (47 agents +
  Codex) mais cases choisies par nous → biais de sélection possible. Défendable comme argument
  externe exigerait : set tiers/blind, labels humains, métriques pré-déclarées, intervalles de
  confiance, répétitions (stochasticité LLM non mesurée ici : 1 run/cas).
- Mesure la **REVUE** (détection sur diff fourni), PAS la résolution.
- Coût $ ≈ 0 (CLI Max / tiers gratuits) → le vrai coût/token se mesurera sur BYOK.

## Reproduire
```bash
node scripts/neutral_bench_delta.mjs claude,gemini,kimi      # run réel (~22 min)
node scripts/bench_delta_recompute.mjs claude,gemini,kimi    # recompute pur depuis JSONL
node scripts/bench_delta_analyze.mjs                          # ventilation difficulté/classe
```
