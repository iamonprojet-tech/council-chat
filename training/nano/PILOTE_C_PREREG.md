# Pilote RS-SFT / HYBRID — pré-enregistrement (écrit AVANT tout entraînement)

Rédigé le 2026-07-28. Aucun bras n'a été entraîné, aucun résultat de bras n'a été observé.
Design arbitré par Bibi ; les seuils ci-dessous ne seront pas déplacés après coup.
Suite de `VERROU0_PREREG.md` et de `PROTOCOLE_ET_PASSK.md`.

## La question

> **Les corrections payantes d'un professeur ajoutent-elles quoi que ce soit AU-DESSUS des
> solutions gratuites et vérifiées de l'élève lui-même ?**

Ce n'est pas « C bat-il RS-SFT ». C'est une question d'**incrément**, et seul un bras HYBRID
y répond. Elle est posée parce que la mesure pass@k a montré que le problème n'est pas la
connaissance mais l'**extraction** : sur 68 échecs greedy HumanEval, 52 (76 %) sont résolus
au moins une fois sur 100 tirages, et pass@100 = 90,2 % contre 58,5 % en greedy.

## Populations — disjointes, découpées par FAMILLES entières

Famille = signature d'opérations de la solution de référence MBPP (builtins/méthodes appelés
+ structures de contrôle). Découper par familles et non au hasard est ce qui empêche des
jumeaux de traverser la frontière.

| | n | échecs greedy | rôle |
|---|---|---|---|
| **TRAIN** | 444 | 304 | entraînement uniquement |
| **DEV-FAMILY** | 152 | 102 | choix du checkpoint et des hyperparamètres |
| **SEALED** | 378 | 214 | évalué UNE SEULE FOIS, après gel complet |

Vérifié : 0 famille commune TRAIN/DEV, 0 problème commun entre les trois.
**SEALED = les 378 problèmes qui composent EvalPlus mbpp**, exclus de l'entraînement pour que
MBPP+ reste un garde-fou interprétable. Le SEALED ne sert **jamais** à choisir une époque, un
hyperparamètre ou un mélange — sinon il devient un dev set.

## Les quatre bras

1. **BASE** — checkpoint intact.
2. **REPLAY-ONLY** — rejeu seul de solutions déjà réussies, aucune donnée nouvelle, mêmes pas.
   *Isole ce que l'optimisation fait au checkpoint, indépendamment des données.* VERROU 0 a
   montré −4,9 pts pour une tâche auxiliaire parfaitement apprise : une part peut être
   l'optimisation elle-même. Sans ce bras, on attribue mal les dégâts.
3. **RS-SFT** — solutions de l'élève **vérifiées**, produites par échantillonnage (n=32, T=0,8,
   top-p 0,95) sous le **protocole officiel**. Vérification à deux niveaux :
   les 3 assertions MBPP **puis test différentiel contre la solution de référence** sur des
   entrées mutées. Mesuré au smoke (n=8) : **27 % des solutions qui passent les assertions
   sont rejetées par l'oracle de référence.** Priorité aux problèmes où le greedy échoue mais
   où un échantillon réussit. Replay identique inclus.
4. **HYBRID** — même corpus RS-SFT, une partie remplacée par **C-DAgger** uniquement sur la
   **queue dure** : problèmes qui échouent encore sous le protocole officiel ET pour lesquels
   aucune solution d'élève n'a été vérifiée dans le budget d'échantillonnage.

**C est renommé C-DAgger** : le contexte vient de la politique de l'élève, mais la cible reste
écrite par le professeur. Ce n'est pas de l'on-policy au sens strict.

### Nettoyage obligatoire de C-DAgger avant usage
Les 279 corrections ne sont **pas** utilisées telles quelles. Pour chacune : regénérer le
greedy sous le protocole officiel, vérifier que le problème **échoue toujours**, vérifier que
la correction reste applicable au nouvel état, revalider contre tous les tests indépendants.
Les exemples périmés sont **supprimés, jamais dupliqués pour remplir le budget**. Mesure déjà
faite : accord récolte/protocole officiel = 80,2 %, et seuls 69,4 % des problèmes corrigés
échouent encore. Les problèmes appartenant au SEALED sont retirés de C.

## Appariement causal

Identiques entre bras entraînés : **nombre de tokens portant une loss** (critère prioritaire),
replay, proportions de familles, optimiseur, learning rate, scheduler, batch effectif,
**poids maîtres fp32 + autocast bf16**, max_len, et les **mêmes trois graines**.
Le budget est aligné sur **le plus petit corpus valide**. Pour C-DAgger, seuls les tokens de
continuation non masqués comptent. Si tokens et pas d'optimisation ne peuvent être égalisés
simultanément, **les tokens priment** et l'écart de pas est rapporté.

*Rappel du piège déjà payé : en bf16 pur, AdamW à lr 1e-5 laisse 82,3 % des poids inchangés.
Poids maîtres fp32 obligatoires, et % de poids modifiés vérifié sur chaque bras.*

## Comparaisons — hiérarchiques, pas tout contre tout

**Test 1 — RS-SFT contre REPLAY-ONLY.** *Les solutions vérifiées apportent-elles quelque chose
au-delà d'un simple réentraînement ?*
**Test 2 — HYBRID contre RS-SFT**, exécuté **seulement si le test 1 passe**. *Les corrections
payantes ajoutent-elles quelque chose aux solutions gratuites ?*

## Les DEUX conditions dures (sur DEV-FAMILY, greedy, protocole officiel)

**1. Efficacité**
- RS-SFT : gain moyen **≥ +2,0 pts** contre REPLAY-ONLY, **et** score supérieur à BASE,
  test apparié unilatéral **p < 0,05**.
- HYBRID : gain incrémental **≥ +1,0 pt** contre RS-SFT, test apparié unilatéral **p < 0,05**.
- Calcul : moyenner les trois graines **par problème**, puis bootstrapper/permuter les
  **problèmes entiers** avec leurs trois graines solidaires. Les graines ne sont **jamais**
  traitées comme des observations indépendantes.
- Une amélioration sur 3/3 graines n'est **pas** exigée : deux positives et une légèrement
  négative peuvent être un effet réel. **Les trois valeurs sont publiées intégralement.**

**2. Rétention** — parmi les problèmes réussis par le comparateur : **< 3 % de régressions**,
mesure appariée problème par problème. Seuil non redéfinissable après observation.

## Veto de PROMOTION sur pass@k (ne tue pas la méthode, refuse le checkpoint)

Mesuré sur chaque bras : n=100, T=0,8, mêmes graines d'échantillonnage, même extraction,
même protocole officiel.

Le checkpoint **ne devient pas le nouveau parent** si **pass@10 baisse de plus de 3,0 pts
absolus** ou **pass@100 de plus de 5,0 pts absolus**.

*Raison : tout l'actif du projet est la réserve de +31,7 pts entre greedy et pass@100.
Entraîner un modèle sur ses propres sorties est le moyen connu d'effondrer sa diversité.
On peut monter le pass@1 en détruisant la réserve et ne rien voir si on ne regarde que le
greedy — le round suivant partirait alors d'un modèle appauvri sans qu'on sache pourquoi.*
Une hausse du greedy avec une légère réduction de l'écart greedy→pass@10 n'est pas un
problème tant que le **pass@10 absolu** tient.

**Publié pour chaque bras** : greedy, pass@1, pass@10, pass@100, et le nombre d'échecs greedy
résolus au moins une fois.

## Les TROIS diagnostics rapportés (jamais un KILL automatique)

Ils peuvent empêcher une conclusion forte, et figurent au rapport **même défavorables** :
1. ratio conversions / régressions ;
2. résultats sur les familles totalement absentes de TRAIN ;
3. concentration des gains par type d'erreur : syntaxe, exception, logique locale, algorithmique.

## Verdicts pré-enregistrés

- **GO** — les deux conditions dures passent, aucun veto pass@k déclenché.
- **AMBER** — effet moyen positif mais intervalle recouvrant zéro, ou instable entre graines,
  sans problème de rétention ni effondrement pass@k. → **un seul bloc confirmatoire de trois
  nouvelles graines**, sans toucher aux données ni aux hyperparamètres.
- **KILL** — effet moyen nul ou négatif contre le comparateur pertinent, **ou** rétention ≥ 3 %,
  **ou** confirmation AMBER négative.
- Un effondrement pass@k seul signifie : *méthode peut-être utile pour le greedy, checkpoint
  impropre comme nouveau parent.*

## Gate public confirmatoire — après gel complet, une seule fois

- HumanEval ≥ **101/164** (61,6 %) ; HumanEval+ ≥ **94/164** (57,3 %) ;
- au plus **2** anciennes réussites perdues sur chacun ;
- aucune dégradation significative sur MBPP et MBPP+ (SEALED) ;
- gain présent sur les trois graines, pas seulement la meilleure.

Cinq problèmes sur 164 restent un signal statistique faible (erreur type ≈ 3,8 pts) : la preuve
scientifique vient du DEV-FAMILY et du SEALED, l'affichage vient de HumanEval.

## Si aucun bras ne bat BASE

**Ne pas relancer une variante de SFT.** La réserve pass@k reste intacte : basculer vers
l'exploitation **à l'inférence** (Best-of-n, tests générés, exécution différentielle,
regroupement comportemental). L'échec de la distillation ne supprimerait pas la réserve
mesurée — il signifierait qu'elle est plus facile à exploiter au décodage que dans les poids.

## Amendement 1 — arbitré par Bibi, écrit AVANT tout entraînement

### a) Budget d'échantillonnage figé à n=100, décidé maintenant et non après un résultat faible
Chaque échec greedy reçoit **jusqu'à 100 tirages à T=0,8**. Le corpus RS-SFT final comprend
tous les problèmes ayant **au moins une solution vérifiée dans ces 100 tirages** ; C-DAgger
est réservé aux problèmes **toujours à 0/100**. Décider « on repassera à n=100 si RS-SFT
manque de puissance » aurait créé un second protocole choisi après observation : ni optional
stopping, ni réinterprétation postérieure.

**Prédiction enregistrée avant la mesure** (ajustement de la courbe de couverture mesurée par
sous-échantillonnage exact des 32 tirages existants ; résidus ≤ 1,1 pt sur 5 doublements) :
couverture des 304 échecs greedy à n=100 = **35-37 %**, soit **107-114 récupérés** (gain de
21-28 sur les 218), queue C-DAgger finale de **190-197**.
*L'estimateur de Laplace est écarté : il attribue p ≈ 1,5 % à tout problème à 0/32, donc
78 % de réveil, ce qui présuppose exactement ce qu'on mesure.*
**Falsifiable** : très au-dessus (> 50 %) → c'était un budget de tirage insuffisant.

**Vocabulaire imposé, et il n'est pas cosmétique.** Une couverture qui resterait basse ne
démontrerait **PAS** une « queue de capacité » — cette formulation, présente dans une version
antérieure de ce document, était une surinterprétation. Le fait établi serait :

> **ZERO-HIT-100** — aucun succès vérifié sous *cette* politique : T = 0,8, protocole officiel,
> validation différentielle.

Un problème à 0/100 peut encore relever d'une probabilité correcte extrêmement faible, d'un
mauvais régime de décodage, d'un format de prompt défavorable, **ou** d'un véritable déficit de
connaissance — et rien ici ne les départage. La conclusion valide est **économique**, pas
théorique : après 100 tentatives gratuites sans succès, C-DAgger devient justifié sur cette
population, la cause restant indéterminée.

### b) Partition exacte de TRAIN (444)
| population | n | traitement |
|---|---|---|
| greedy correct + sample vérifié | 113 | replay |
| greedy correct sans sample vérifié | 27 | replay du greedy |
| greedy faux + sample vérifié | 86 | signal frais RS-SFT |
| greedy faux + aucun sample vérifié | **218** | queue C-DAgger |

Les 27 ne reçoivent **jamais** de C-DAgger : leur solution greedy correcte suffit au replay.

### c) HYBRID ne retire PAS de RS-SFT — C-DAgger déplace du REPLAY
```
RS-SFT :  RS frais + replay
HYBRID :  MÊMES RS frais + C-DAgger + moins de replay
```
À budget total égal. **Motif** : si HYBRID remplaçait des exemples RS par du C, un échec de
HYBRID pourrait venir du simple retrait de bonnes données gratuites, pas de C. Ainsi le test 2
répond exactement à : *après avoir utilisé toutes les solutions gratuites disponibles, les
corrections payantes font-elles mieux qu'un entraînement supplémentaire de rétention ?*

### d) Pondération UNIFORME par problème
Les 3 022 solutions vérifiées ne sont **pas** 3 022 observations indépendantes : le signal
causal frais vaut 86 problèmes. Entraîner uniformément sur les lignes laisserait les problèmes
facilement échantillonnables dominer le gradient. Donc : normaliser les programmes, regrouper
les solutions proches par AST, garder **1 à 3 représentants distincts**, **même poids total
par problème**, rééchantillonner un représentant différent entre époques.
Positif principal privilégié : solution vérifiée **à forte log-probabilité sous BASE**, proche
de la trajectoire greedy — plus facile à ramener vers l'argmax qu'une solution correcte rare.

### e) Admissibilité d'une correction C-DAgger (après n=100)
BASE échoue en greedy sous le protocole officiel **ET** aucun des 100 samples n'est vérifié
**ET** le préfixe récolté reste compatible avec la sortie officielle actuelle **ET** la
correction passe les assertions **ET** le différentiel contre la référence **ET** hors SEALED
**ET** famille autorisée dans TRAIN. Toute correction dont le problème est finalement récupéré
par RS-SFT est **retirée de HYBRID** (elle ne répond plus au cas d'usage économique de C) ;
archivée pour analyse seulement.

### f) Masse de probabilité fonctionnelle — mesure ajoutée au veto pass@k
Pour chaque problème, `p̂ = solutions vérifiées / 100`. Comparé avant/après sur chaque bras :
médiane de `p̂`, moyenne sur les problèmes initialement récupérables, nombre de problèmes
passant de `0/100` à `≥1/100`, et le nombre passant de `≥1/100` à `0/100`.
**Motif** : deux modèles peuvent avoir le même pass@10 en répartissant très différemment leur
probabilité. Cette mesure dit si RS-SFT déplace réellement de la masse sur les bonnes
trajectoires ou concentre seulement quelques problèmes faciles.

## Réserves écrites d'avance

- MBPP est le banc d'entraînement ; **MBPP+ en dérive**, d'où l'exclusion des 378. Sans elle,
  MBPP+ serait ininterprétable.
- Le DEV-FAMILY est du MBPP : même distribution générale que TRAIN, familles disjointes. Ce
  n'est pas un benchmark neuf et il ne sera pas présenté comme tel.
- Le résidu de −3,1 / −3,0 sur la famille HumanEval reste **inexpliqué** (version du dataset,
  dtype, ou harnais interne Qwen). Il n'affecte pas les comparaisons, toutes appariées.
- LiveCodeBench publié à **2,0** pour ce checkpoint : il ne généralise quasiment pas hors
  distribution. Un gain sur HumanEval ne doit pas être surinterprété.
