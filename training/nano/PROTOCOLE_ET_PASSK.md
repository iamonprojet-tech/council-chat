# Instrument corrigé + pass@k : le projet change de nature

Mesuré le 2026-07-28 sur RTX PRO 6000. Déclenché par cinq critiques externes convergentes,
toutes fondées : j'avais lancé trois expériences coûteuses **sans jamais valider la chaîne de
génération ni mesurer le plafond du modèle**.

## 1. L'écart 54,3 / 61,6 était en grande partie instrumental

Mon harnais demandait poliment un bloc ```python puis le reparsait. Le protocole officiel
EvalPlus **préremplit le tour assistant** jusqu'à l'ouverture du bloc : le modèle génère
directement *à l'intérieur* du code, puis `evalplus.sanitize` (tree-sitter) extrait.

| | harnais maison | protocole officiel | publié (Table 16) |
|---|---|---|---|
| HumanEval | 54,27 | **58,5** | 61,6 |
| HumanEval+ | 47,56 | **54,3** | 57,3 |
| MBPP | — | **53,7** | 52,4 |
| MBPP+ | — | **45,2** | 43,7 |

- **+4,3 / +6,7 points gagnés sans toucher aux poids.**
- **MBPP et MBPP+ dépassent les chiffres publiés.** Le harnais n'est donc plus en cause ;
  l'écart résiduel de −3,1 / −3,0 est **spécifique à HumanEval**.
- Sans `sanitize`, le même fichier tombe à **0,6 %** : avec préremplissage la sortie n'est pas
  un script autonome. Et une extraction naïve « couper au premier ``` » rend 53,7 / 49,4 —
  soit **~5 points perdus** contre le sanitizer tree-sitter. L'extraction n'est pas un détail.
- Scores publiés **vérifiés à la source** (arXiv 2409.12186v3, Table 16), qui donne aussi
  **LiveCodeBench 2,0** : ce checkpoint ne généralise quasiment pas sur du code récent non
  contaminé. À garder en tête avant de sur-interpréter un gain sur HumanEval.
- Correction d'une erreur de mon brief : HumanEval+ et MBPP y étaient **inversés**.

## 2. pass@k : la compétence est présente, c'est l'échantillonnage qui échoue

n = 100 échantillons par problème, T = 0,8, top-p 0,95, protocole officiel, 16 400 générations.

| | greedy (T=0) | pass@1 | pass@10 | pass@100 |
|---|---|---|---|---|
| HumanEval | 58,5 | 49,7 | 79,6 | **90,2** |
| HumanEval+ | 54,3 | 44,7 | 74,6 | **84,8** |

**Écart greedy → pass@100 : +31,7 pts (HumanEval), +30,5 (HumanEval+).**

Par problème, c'est encore plus net :

| | échecs greedy | résolus ≥1 fois sur 100 tirages | jamais résolus |
|---|---|---|---|
| HumanEval | 68 / 164 | **52 (76 %)** | 16 |
| HumanEval+ | 74 / 164 | **49 (66 %)** | 25 |

**Il faut convertir 5 problèmes pour égaler 61,6. La réserve accessible en est à 52.**
Le déficit de connaissance réel ne concerne que 16 problèmes sur 164.

### Conséquence sur la stratégie

Le problème n'est **pas** un manque de connaissance, c'est un problème d'**extraction** : le
modèle produit déjà la bonne solution, il ne la met pas en première position. La famille de
méthodes appropriée est celle qui remonte le pass@1 vers le pass@k :
- entraînement sur les **propres réussites vérifiées de l'élève** (rejection sampling / STaR) —
  **coût professeur nul** ;
- RLVR / GRPO à récompense d'exécution — **coût professeur nul** ;
- sélection à l'inférence par exécution (hors périmètre « améliorer les poids »).

À l'inverse, faire écrire des corrections par un professeur pour des problèmes que l'élève
résout déjà tout seul au 20ᵉ essai est le pire usage d'un budget de tokens plafonné.

## 3. État du pilote C, et ce qu'il faut en dire

Le pilote a été construit et les tokens professeur sont dépensés (irrécupérables, 1,6 h) :

- récolte on-policy sur **974 MBPP** : 354 réussites (36,3 %), **620 échecs** ;
- pilote stratifié par type d'échec : 321 entraînement / 299 tenus à l'écart / 354 rétention ;
- **321 corrections minimales** (claude) + **321 jeux d'assertions adversariales** (codex, en
  aveugle sur la correction) ;
- cascade de validation, arbitrée par l'interpréteur :
  - **porte 0** — les assertions de codex passées sur la solution de référence MBPP :
    1 759 produites, **162 FAUSSES** (9,2 %) éliminées. Sans ce filtre elles auraient rejeté
    des corrections justes ;
  - **279/321 corrections conservées (86,9 %)**. Rejets : **29 passaient MBPP mais échouaient
    les tests indépendants** (soit 9 % de corrections qui surapprenaient les 3 assertions
    fournies), 7 réécritures, 5 échecs MBPP, 1 vide ;
  - localité médiane **0,85** : ce sont bien des patchs.

### Deux réserves qui doivent figurer dans toute lecture de ce pilote

1. **Ce n'est pas de l'on-policy, c'est du DAgger.** Le conditionnement (préfixe fautif de
   l'élève) est on-policy ; la **cible reste écrite par le professeur**. Le comparateur honnête
   n'est pas seulement A (solutions complètes hors-politique) mais **RS-SFT : les propres
   solutions vérifiées de l'élève**, qui isole l'origine de la cible et ne coûte aucun token.
2. **31 % des préfixes sont périmés.** Mesuré : accord réussite/échec entre mon protocole de
   récolte et le protocole officiel = **80,2 %** ; et parmi mes 279 problèmes corrigés présents
   dans EvalPlus mbpp, **seuls 69,4 % échouent encore** sous le protocole officiel. Un tiers des
   corrections enseignent donc à réparer ce que le modèle ne rate pas au déploiement. La
   comparaison A vs C reste équitable (mêmes problèmes des deux côtés), mais la prémisse
   on-policy est diluée d'autant.

## 4. Piège d'infrastructure à retenir

`evalplus.sanitize` sur 16 400 échantillons : **> 40 min sans rien écrire** depuis `/workspace`
(FS réseau mfs de RunPod), **8 secondes** pour les mêmes 48 shards depuis le disque local
`/root`. Ce n'était pas l'outil, c'était le stockage. Tout traitement massif de petits fichiers
doit se faire sur l'overlay local, pas sur `/workspace`.
