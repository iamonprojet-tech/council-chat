# Pilote RS-SFT / HYBRID — résultats (28-juil-2026)

Contre `PILOTE_C_PREREG.md` (seuils figés avant tout entraînement, amendement 1 compris).
Rien ici n'a été décidé après observation : les seuils sont ceux du pré-enregistrement.

## 1. Notation n=100 — la prédiction pré-enregistrée est CONFIRMÉE

| grandeur | mesuré | prédit | verdict |
|---|---|---|---|
| Nouveaux récupérés tirages 33-100 | **22** | 21-28 | ✓ bord bas |
| Récupérés à n=100 (sur 304 échecs) | **108** | 107-114 | ✓ bord bas |
| Couverture finale | **35,5 %** | 35-37 % | ✓ bord bas |
| ZERO-HIT-100 (queue finale) | **196** | 190-197 | ✓ bord haut |

Réconciliation exacte 108 + 196 + 0 flips = 304 ; zéro flip de re-scoring (différentiel
déterministe en pratique). Laplace (78 % de réveil) aurait été réfuté de très loin.

Diagnostics : les 22 nouveaux sont tous à ≤ 5/100 (10 à 1/100, p̂ médian 0,020) ; les 86
des tirages 1-32 : 25×1/32, 30×2-5, 27×6-20, 4×>20 (p̂ médian 0,094) — dénominateurs
jamais mélangés. **Rejet différentiel des seuls tirages 33-100 : 601/648 = 92,7 %**
(population générale : 28,4 %). **63/196** de la queue ont ≥1 candidat qui passe les
assertions mais aucun qui survive à l'oracle — « résolus en apparence seulement ».
188 familles ont ≥1 échec, 106 entièrement ZERO-HIT.

Conclusion — économique, pas théorique : après 100 tirages gratuits sans succès vérifié
sous cette politique, C-DAgger est justifié sur les 196 ; la cause reste indéterminée.

## 2. Nettoyage C-DAgger — découverte : le différentiel tue la moitié des corrections

Sur les 279 corrections : 131 dans TRAIN, 94 dans la queue des 218, **85 dans la queue
finale** (9 archivées : récupérées par RS à n=100, amendement e). Portes : 81/85 échouent
encore en greedy officiel ; revalidation : **40/81 corrections REJETÉES par le seul
différentiel** (0 rejet MBPP, 0 rejet adversarial). La moitié des corrections du
professeur qui « passent tous les tests » divergent de la référence au voisinage.

La porte « préfixe compatible » n'était pas opérationnalisée dans le prereg. Mesures :
stricte (code AST identique) = **6** ; même signature d'échec + correction revalidée =
**32** ; laxiste (échoue encore, point) = **41**. L'arbitrage est devenu **sans objet
pour ce pilote** (test 2 non exécuté, cf. §3) ; les chiffres restent pour la suite.

## 3. TEST 1 (greedy DEV-FAMILY, protocole officiel, 3 graines) — **KILL**

| bras | greedy DEV | par graine |
|---|---|---|
| BASE | **32,89 %** | — |
| REPLAY-ONLY | 29,17 % | 30,26 / 29,61 / 27,63 |
| RS-SFT | 30,92 % | 29,61 / 31,58 / 31,58 |

Appariement réalisé : 39 629 tokens supervisés (replay ×3) vs 39 638-39 755 (RS, +0,3 %),
**9 pas d'optimisation partout** (aucun écart de pas). Masque et format prouvés au run
(préfixe d'entraînement == prompt d'inférence, byte à byte).

**Conditions dures (pré-enregistrées) :**
1. Efficacité — RS-SFT vs REPLAY-ONLY : **+1,75 pts** (seuil ≥ +2,0), IC95 [−0,22, +4,17],
   p = 0,089 (seuil < 0,05) → **échec**. « Et score supérieur à BASE » : 30,92 < 32,89
   (−1,97) → **échec**.
2. Rétention — **5,14 %** en moyenne par graine appariée (6,5 / 8,9 / 0,0), seuil < 3 %
   → **échec**.

**Verdict : KILL** (la rétention ≥ 3 % suffit à elle seule ; AMBER exige « sans problème
de rétention »). **Test 2 (HYBRID) non exécuté** — conditionné au passage du test 1.

Diagnostics rapportés :
1. conversions/régressions RS vs REPLAY : 10/5 ; vs BASE : 11/12.
2. familles absentes de TRAIN : structurellement toutes (découpage par familles) — le
   test 1 EST la mesure de généralisation.
3. concentration : les 10 conversions couvrent 9 familles distinctes (max 2) — effet
   diffus, pas un truc de famille.

**Le fait central n'est pas « RS-SFT n'apporte rien » — c'est que l'optimisation détruit
plus que les données n'apportent** : REPLAY-ONLY vs BASE = **−3,73 pts** (écho du −4,9
du VERROU 0). RS-SFT récupère +1,75 au-dessus du rejeu mais reste sous BASE. À ce budget
(9 pas, lr 1e-5, loss 0,78→0,15 ≈ mémorisation), le SFT est net-négatif.

Portée honnête : verdict rendu au point d'hyperparamètres des défauts v0_sft (seul point
essayé). Le prereg ferme lui-même la boucle de tuning : « si aucun bras ne bat BASE, ne
pas relancer une variante de SFT ».

## 4. Prescription pré-enregistrée applicable

> **Si aucun bras ne bat BASE : ne pas relancer une variante de SFT. La réserve pass@k
> reste intacte : basculer vers l'exploitation à l'inférence** (Best-of-n, tests générés,
> exécution différentielle, regroupement comportemental).

L'actif mesuré du projet reste : protocole officiel (+4,3/+6,7 gratuits), réserve
greedy→pass@100 (+31,7 pts), et un vérificateur différentiel qui s'avère l'outil central
(92,7 % de faux positifs éliminés sur la queue ; 50 % des corrections du prof rejetées).

## 5. En attente (diagnostic, ne change pas le verdict)

pass@1/10/100 DEV-FAMILY par bras (n=100, T=0,8) + mesures de l'amendement f) (masse de
probabilité fonctionnelle, 0/100→≥1/100 et inverse) : en cours sur le pod. Dira si le SFT
a en plus effondré la diversité (le mécanisme que le veto de promotion devait attraper).
SEALED : **jamais évalué** — reste scellé (aucune promotion).
