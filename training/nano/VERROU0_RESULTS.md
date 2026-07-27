# VERROU 0 — résultats. Verdict : **KILL**. L'option (e) n'est pas construite.

Protocole figé dans `VERROU0_PREREG.md` (+ 2 amendements écrits avant tout résultat).
Exécuté le 2026-07-27 sur RTX PRO 6000 Blackwell 96 Go. Journal brut : `/workspace/nano/logs/verrou0.log`.

## Chiffres

Checkpoint de départ `Qwen/Qwen2.5-Coder-0.5B-Instruct`. Budget supervisé **1 979 001 tokens par
bras**, égal par construction (permutation) et vérifié après troncature (0 exemple tronqué).

| CRUXEval-O (n=800, apparié) | graine 0 | graine 1 |
|---|---|---|
| BASE | 28,25 % (226) | 28,25 % (226) |
| EXEC (traces correctes) | 26,50 % (212) | 26,62 % (213) |
| CONTROL (traces permutées) | 17,62 % (141) | 17,75 % (142) |
| **PRIMAIRE** EXEC − CONTROL | **+8,88** b=111 c=40 p=6,5e-09 | **+8,88** b=113 c=42 p=1,0e-08 |
| **NÉCESSAIRE** EXEC − BASE | **−1,75** b=52 c=66 p=0,231 | **−1,62** b=51 c=64 p=0,263 |
| CONTROL − BASE | −10,62 b=45 c=130 p=9,2e-11 | −10,50 b=42 c=126 p=6,0e-11 |

| HumanEval+ (n=164, apparié) | graine 0 | graine 1 |
|---|---|---|
| BASE | 47,56 % (78) | 47,56 % (78) |
| **SECONDAIRE** EXEC − BASE | **−4,88** b=21 c=29 p=0,322 | **−4,27** b=17 c=24 p=0,349 |
| CONTROL − BASE | −36,59 b=1 c=61 p=2,7e-17 | −35,37 b=3 c=61 p=4,7e-15 |
| HumanEval (tests de base) EXEC − BASE | −7,32 b=21 c=33 p=0,134 | −6,10 b=16 c=26 p=0,164 |

## Application de la règle pré-enregistrée

**KILL sur DEUX motifs indépendants, répliqués sur les deux graines :**

1. **`acc(EXEC) − acc(BASE) > 0` sur CRUXEval-O : ÉCHOUE** (−1,75 et −1,62). Entraîner sur des
   traces d'exécution correctes n'améliore pas le raisonnement sur l'exécution — il le dégrade
   légèrement (dégradation non significative, mais la condition exigeait un gain).
2. **`acc(EXEC) − acc(BASE) ≥ −1,5` sur HumanEval+ : ÉCHOUE** (−4,88 et −4,27), soit trois fois
   la tolérance.

Le seul critère franchi est le primaire (+8,88, p ≈ 1e-8). **Il ne signifie pas ce qu'il semble
signifier** : voir ci-dessous.

## Pourquoi le +8,88 n'est PAS un gain sémantique

Le bras CONTROL n'est pas « la même chose sans la sémantique » : c'est un entraînement sur
étiquettes **contradictoires**, et il détruit le modèle. HumanEval+ passe de 47,56 % à **10,98 %**
(b=1, c=61). Δ(EXEC − CONTROL) mesure donc un **différentiel de destruction**, pas un apprentissage.

Trois mesures le confirment, toutes prévues d'avance :

- **Dérive paramétrique** ‖ΔW‖/‖W‖ contre le checkpoint initial : EXEC **0,0058**, CONTROL
  **0,0093** — CONTROL s'éloigne **1,6×** plus à budget de tokens strictement égal. Le confondant
  soulevé en relecture était réel. (0,00 % de poids inchangés : le défaut bf16 est bien corrigé.)
- **Courbe d'epoch 1** (descriptive) : l'écart vaut déjà **+9,50** à la fin de l'epoch 1, puis
  **+8,88** à la fin. Il n'augmente pas avec l'entraînement — il est présent tôt et plat. Un
  apprentissage progressif de la sémantique ne ressemble pas à ça.
- **La tâche est apprise, elle ne transfère pas** : loss EXEC 0,870 → **0,0050**. Le modèle
  restitue quasi parfaitement les traces de SA distribution et gagne 0 point sur CRUXEval-O.

## Ce qui n'a pas été exécuté, et pourquoi

Les deux confirmations conditionnelles (`CONTROL-VAL` à valeurs fausses appariées par type, et
l'ablation `TRACE-ONLY` / `RETURN-ONLY`) étaient pré-enregistrées comme **conditionnelles au GO**.
Elles ne peuvent que retirer un GO, jamais en créer un. Le verrou tuant déjà (e), les lancer aurait
coûté 40 min de GPU pour ne rien changer.

## Limites à ne pas taire

- **La grammaire du générateur a été élargie APRÈS la pré-enregistration** (3 familles ajoutées,
  vocabulaire d'opérations 14 → 32) explicitement pour couvrir les opérations fréquentes de
  CRUXEval-O. Cela n'introduit **aucune** asymétrie EXEC/CONTROL (mêmes données des deux côtés),
  mais cela a rapproché la distribution d'entraînement de la métrique de décision. Le rapprochement
  ne rend le KILL que **plus** solide : même avec un corpus tiré vers le benchmark, aucun gain.
- **La couverture reste étroite** : 32 opérations nommées contre 83 dans CRUXEval, et
  15 565 squelettes tous issus de 14 gabarits. Un KILL ne prouve pas que « la supervision
  d'exécution est sans valeur en général » — il prouve qu'à **ce** budget (2 M tokens supervisés),
  à **cette** échelle (0,5B) et depuis **ce** type de corpus, elle ne transfère pas et coûte cher.
- `--verify` du générateur est **aveugle à l'ordre des pas** (démontré : intervertir deux pas
  adjacents laisse ses 5 compteurs à 100 %). La véracité du corpus a donc été établie par deux
  chemins orthogonaux ajoutés en relecture : traceur PEP 669 `sys.monitoring` **24000/24000**, et
  mini-interpréteur piloté par la trace **24000/24000** — le même vérificateur rendant **0/24000**
  sur le bras CONTROL, donc le test n'est pas vacuole.
- Deux graines ne suffisent pas à estimer la variance de la procédure d'entraînement. Elles
  concordent ici très étroitement (écarts de 0,12 pt sur CRUXEval-O), ce qui rend un artefact de
  graine peu plausible, mais ce n'est pas une estimation de variance.
- HumanEval de départ mesuré **54,3 %**, contre **61,6 %** annoncé pour ce modèle. Le chiffre publié
  n'est pas reproduit par ce harnais (validé, lui, à 99,4 % sur les solutions canoniques et à
  100,0 % sur l'oracle CRUXEval-O). Sans effet sur ce verrou, qui est entièrement apparié.

## Empreintes (corpus et code figés)

```
v0_gen.py       061d074b9ace769d…      exec_s0.jsonl  8ad8598234d80115…
v0_sft.py       73eaad138e54d882…      ctrl_s0.jsonl  b280ac814c1e6d90…
v0_eval_crux.py 1bc746660707c559…      Python 3.12.3 des deux côtés (hôte et pod)
```

## Conséquence

**L'usine (e) n'est pas construite.** Le préentraînement sémantique par exécution contrôlée est
tué par son propre gate, comme (d) avant lui — et pour la même raison de fond : la supervision
fabriquée est apprise parfaitement sur sa propre distribution et ne se transporte pas.
