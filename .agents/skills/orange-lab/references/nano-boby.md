# Configuration spéciale NANO-BOBY

Applique toutes les règles suivantes en plus du protocole ORANGE LAB :

- backbone inférieur à 1B ;
- benchmarks publics exclus de l'entraînement ;
- poids maîtres FP32 et autocast ;
- pondération uniforme par problème ;
- solutions vérifiées par oracle différentiel lorsque possible ;
- mesure de greedy, pass@1, pass@10, pass@100 et masse fonctionnelle par
  problème ;
- protection obligatoire de la réserve pass@k ;
- comparaison hiérarchique contre REPLAY-ONLY et RS-SFT ;
- C-DAgger seulement sur ZERO-HIT-100 ;
- C-DAgger remplace du replay, jamais du RS-SFT ;
- aucune duplication artificielle de données professeur ;
- chaque candidate explique pourquoi elle peut convertir au moins cinq
  problèmes HumanEval supplémentaires sans effondrer la diversité.

## Candidate initiale recommandée : Lock–Fork Distillation

- Détecte les décisions où les solutions correctes convergent : **LOCK**.
- Renforce ces décisions.
- Détecte les régions où plusieurs solutions correctes divergent : **FORK**.
- Préserve dans ces régions la distribution ou l'entropie de BASE.
- Compare à RS-SFT avec corpus, budget et graines identiques.

## Ablations minimales

1. RS-SFT ;
2. LOCK seul ;
3. préférence correct contre greedy faux ;
4. LOCK + protection FORK.
