# VERROU 0 — pré-enregistrement (écrit AVANT toute mesure)

Rédigé le 2026-07-27. Aucun résultat de cette expérience n'a été observé au moment
de l'écriture. Les seuils ci-dessous ne seront pas déplacés après coup.

## Question causale

> Entraîner un 0,5B sur des **traces d'exécution correctes** améliore-t-il ensuite sa
> capacité à raisonner sur l'exécution (CRUXEval-O), **et cet effet est-il attribuable
> à la sémantique d'exécution** plutôt qu'à la simple exposition au format / au domaine ?

C'est le seul verrou de décision pour l'option (e). Les 3 checkpoints présents sur disque
(0.5B base, 0.5B-Instruct, 1.5B-Instruct) ne servent PAS à répondre : 3 points avec taille
et instruction-tuning confondus sont corrélationnels. Ils ne sont pas utilisés ici.

## Intervention (budget de tokens ÉGAL, MÊME checkpoint)

- **Checkpoint de départ** : `Qwen/Qwen2.5-Coder-0.5B-Instruct` (c'est la cible à battre).
- **Bras EXEC** : SFT sur `(programme + appel)` → `trace d'exécution correcte + valeur de retour`.
- **Bras CONTROL** : **exactement les mêmes prompts**, cibles **permutées** entre exemples
  (permutation stratifiée par tranche de longueur de trace). Une permutation conserve le
  **multiset exact** de tokens cibles → l'égalité de budget est exacte par construction,
  pas approchée.
- Tout le reste identique entre bras : hyperparamètres, graine, ordre des données,
  longueur max, masquage de la perte.

**Pourquoi ce contrôle** : une récompense/étiquette aléatoire a déjà produit +21,4 pts sur un
élève Qwen dans la littérature interne du projet. Sans bras à étiquettes mélangées, aucun gain
n'est attribuable à la sémantique.

## Hyperparamètres (figés)

| | |
|---|---|
| exemples | 24 000 (identiques entre bras) |
| epochs | 2 |
| lr | 1e-5, AdamW, cosine, warmup 3 % |
| batch effectif | 32 |
| max_len | 768 tokens |
| précision | bf16 |
| graine | 0 |
| perte | masquée : **uniquement les tokens cibles** |
| fine-tune | complet (pas LoRA) — donne au mécanisme sa meilleure chance, et au bras contrôle la même |

## Mesures (les mêmes 3 checkpoints : BASE, EXEC, CONTROL)

1. **CRUXEval-O**, 800 problèmes, **protocole officiel direct 2-shot**, greedy, vérité par
   exécution de l'assertion. → mécanisme.
2. **HumanEval+** (EvalPlus), 164 problèmes, harnais `eval_he.py` **validé à 99,4 %** sur les
   solutions canoniques. → non-nuisance.

Sorties per-problème en JSONL (id, correct 0/1) pour permettre l'**appariement**.

## Règle de décision (figée)

**Primaire — mécanisme** (CRUXEval-O, apparié EXEC vs CONTROL) :
- GO exige `acc(EXEC) − acc(CONTROL) ≥ +3,0 pts` **ET** McNemar exact bilatéral `p < 0,05`.

**Secondaire — non-nuisance** (HumanEval+, apparié EXEC vs BASE) :
- GO exige `acc(EXEC) − acc(BASE) ≥ −1,5 pts` (soit au plus **2 problèmes nets perdus** sur 164).

**Tertiaire — souhaitable, non requis** :
- EXEC convertit ≥ 1 problème HumanEval+ que CONTROL ne convertit pas.

**KILL** si l'une des deux conditions ci-dessous :
- Δ CRUXEval-O (EXEC − CONTROL) `< +3,0 pts` **ou** `p ≥ 0,05` → l'effet n'est pas attribuable
  à la sémantique d'exécution ;
- HumanEval+ (EXEC − BASE) `< −1,5 pts` → le mécanisme coûte plus qu'il ne rapporte à cette échelle.

**Reporté systématiquement, quelle que soit l'issue** : CONTROL vs BASE sur les deux
benchmarks — c'est la mesure de ce que vaut la pure exposition au format.

## Amendement (écrit après la mesure de débit GPU, AVANT tout résultat de l'expérience)

Débit réel mesuré sur le pod (RTX PRO 6000 Blackwell, sortie shell) : **42 756 tok/s** en
entraînement (bs 8 × 768, FT complet bf16) et **15 574 tok/s** en génération par lots. Un bras
complet coûte ~15 min, une évaluation ~1 min. Le budget permet donc deux ajouts, décidés ici
avant d'avoir vu la moindre accuracy :

1. **Réplication par graine.** Les deux bras sont entraînés avec les graines **0 et 1**
   (données identiques, seules l'init du shuffle et le dropout changent). La décision **primaire
   reste la graine 0**, pré-enregistrée. La graine 1 est un test de réplication :
   **si les deux graines ne s'accordent pas sur le SIGNE de Δ CRUXEval-O (EXEC − CONTROL),
   le résultat est du bruit d'entraînement → KILL.**
2. **Checkpoint intermédiaire** sauvegardé à la fin de l'epoch 1, évalué. **Descriptif uniquement**
   (courbe de sanité) — il n'entre dans aucune règle de décision. Sert à voir si un effet apparaît
   puis s'effondre.

Aucun autre bras, aucune autre métrique ne sera ajouté après coup.

## Amendement 2 — resserrage de la règle (écrit pendant l'entraînement du 1er bras,
## AUCUN résultat de checkpoint entraîné n'existe encore)

Source : relecture adversariale par `codex exec` du protocole ci-dessus. Trois défauts visaient
la RÈGLE DE DÉCISION elle-même et devaient donc être corrigés avant les résultats. Les trois
corrections **durcissent** le GO ; aucune ne l'assouplit.

1. **La règle primaire pouvait déclarer GO alors qu'EXEC régresse.** Contre-exemple :
   BASE 28,2 / EXEC 27,0 / CONTROL 23,0 → l'écart EXEC−CONTROL passe le seuil alors qu'aucun
   raisonnement n'a été amélioré. → **Condition nécessaire ajoutée : `acc(EXEC) − acc(BASE) > 0`
   sur CRUXEval-O.**
2. **La combinaison des deux graines n'était pas spécifiée** (chaque graine ? moyenne ? poolé ?),
   ce qui autorisait plusieurs décisions incompatibles après observation. → **Règle unique :
   les critères primaire ET secondaire doivent être satisfaits sur la graine 0 (la graine
   pré-enregistrée), et le SIGNE de Δ CRUXEval-O (EXEC − CONTROL) doit être le même sur la
   graine 1.** Les deux séries de 800 ne sont **jamais** concaténées en 1 600 observations
   indépendantes : ce sont deux tirages de la même procédure, pas 1 600 items.
3. **Sélection de checkpoint.** Évaluer plusieurs checkpoints puis retenir le meilleur ferait de
   CRUXEval-O un jeu de validation et invaliderait le p. → **Le checkpoint de décision est le
   checkpoint FINAL, fixé d'avance. Les checkpoints d'epoch 1 sont descriptifs et ne peuvent
   en aucun cas être sélectionnés.** BASE, EXEC et CONTROL sont évalués par le même harnais,
   dans la même exécution.
4. **Non-infériorité.** Le seuil de −1,5 pt reste celui pré-enregistré (le déplacer maintenant
   serait exactement la faute que ce document existe pour empêcher), mais l'**intervalle de
   confiance exact apparié sur b−c sera rapporté à côté**, pour que la fragilité du point
   estimé soit visible.

### Vérifications ajoutées, à produire quel que soit le résultat
- **Dérive paramétrique** ‖W_bras − W_base‖ couche par couche, pour EXEC et pour CONTROL.
  Motif : CONTROL n'est pas une simple exposition au format, c'est un entraînement sur étiquettes
  contradictoires ; s'il dérive nettement plus qu'EXEC, l'écart peut être de l'oubli catastrophique
  et non de la sémantique.
- **Égalité de budget APRÈS troncature** : `tokens_supervises` et `n_tokens_tronques` des deux
  `train_stats.json` doivent être identiques. Le multiset des cibles est égal, mais la troncature
  à 768 s'applique après ré-appariement.

### Confirmations conditionnelles — exécutées SEULEMENT si le verrou rend GO
Elles ne peuvent que retirer un GO, jamais en créer un ; les lancer d'abord coûterait 40 min pour
rien si le verrou tue déjà (e).
- **CONTROL-VAL** : contrôle plus serré, qui conserve pour chaque prompt ses lignes, ses noms de
  variables, ses types et ses longueurs, et ne remplace QUE les valeurs dynamiques par des valeurs
  fausses appariées par type. Vise l'explication alternative « EXEC a appris à COPIER le prompt,
  pas à exécuter ».
- **Ablation TRACE-ONLY / RETURN-ONLY** : la cible actuelle contient la trace ET la valeur de
  retour, or la valeur de retour EST la tâche CRUXEval-O. Il faut donc un gain propre au composant
  trace, mesuré cible sans `=> retour` contre cible réduite au seul `=> retour`.

## Conséquence

- GO → construire le générateur complet de (e).
- KILL → **ne pas** construire l'usine (e). Re-tarifer ou changer de design.

## Réserves connues, écrites d'avance

- CRUXEval-O est une **métrique auxiliaire**, pas la cible. Une démolition antérieure a déjà tué
  une variante de cette idée sur ce motif précis. Le verrou secondaire (HumanEval+) est là pour ça,
  et le tertiaire est la seule preuve directe de transfert.
- ExecVerify (arXiv 2603.11226) est du **RL à 7B** ; son +5,9 ne se transporte pas à un SFT à 0,5B.
  Aucune évidence publiée ≤ 1B.
- Les programmes du générateur et ceux de CRUXEval sont tous deux des programmes courts
  synthétiques. La **proximité de distribution** est un biais favorable à EXEC : elle sera
  quantifiée (chevauchement lexical/structurel) et rapportée, pas passée sous silence.
- Un SFT sur distribution synthétique étroite peut dégrader le « vernis de format » qui vaut
  +33,6 pts à lui seul. C'est précisément ce que le verrou secondaire mesure.
