# Spécification Technique ML : Architecture D (v3 Finale)
## Projet "School" — Spécialisation Qwen 3 27B pour boby

Cette spécification définit la stratégie d'entraînement, d'alignement et d'inférence pour transformer le modèle local **Qwen 3 27B** en un développeur senior spécialisé dans le code de **boby** sans dilution de l'attention et sans hallucinations.

---

## 1. Modèle de Mémoire Orthogonale (Zéro Bruit)

La mémoire de Qwen 3 27B est isolée physiquement pour éliminer les interférences et le bruit des cours théoriques :
1.  **Working Memory (KV-cache strict < 16k tokens)** : Limite stricte en ligne pour éviter la dilution d'attention.
2.  **Episodic Memory (SQLite + Git)** : Commits, gotchas et décisions d'architecture passées récupérés par recherche sémantique avec décroissance temporelle de l'utilité des faits.
3.  **Semantic Memory (AST Tree-sitter)** : Graphe de dépendances de boby (uniquement signatures et typages, aucun code source brut injecté en amont).
4.  **Procedural Memory (LoRA local)** : Adaptateurs de style, de conventions de code et d'invariants de programmation.

---

## 2. Inférence Online & System 2 Search

### 2.1 Mode En Ligne (Online) : Best-of-N (N=3)
*   Pour conserver une latence utilisateur acceptable ($< 2\text{s}$), le modèle fonctionne en mode **Best-of-N (N=3)** en ligne.
*   Trois variantes de code sont générées en parallèle par vLLM.
*   Ces variantes sont testées et évaluées par l'exécution dans la Sandbox. La première variante valide (syntaxe + linter + tests) est retournée au cockpit.
*   Le MCTS (Recherche en Arbre) complet est désactivé en production en ligne pour éviter d'augmenter la latence par un facteur 10 à 50.

### 2.2 Mode Hors-Ligne (Offline / Nightly) : MCTS & Auto-Research
*   Le MCTS (Recherche en Arbre guidé par l'exécution de l'Oracle) est réservé aux phases de recherche autonome nocturnes (Auto-Research).
*   Il s'exécute lorsque boby traite des refactorings massifs complexes ou tente de résoudre des bugs restés en échec durant la journée.

---

## 3. Stratégie d'Entraînement & Alignement (Blackwell 96 Go)

### 3.1 Allocation VRAM & Précision native BF16
*   L'infrastructure GPU cible étant une **RTX PRO 6000 Workstation Blackwell (96 Go GDDR7)**, nous abandonnons toute quantification dégradante (ni AWQ, ni NF4 4-bit).
*   **Format de base** : Le modèle de base Qwen 3 27B est chargé en **BF16 natif** (~54 Go statique).
*   **Entraînement** : Utilisation de **LoRA en BF16 natif** (pas de QLoRA). Les adaptateurs ciblent tous les modules linéaires d'attention (`q_proj`, `k_proj`, `v_proj`, `o_proj`, `gate_proj`, `up_proj`, `down_proj`) avec un rang $r=32$ et un $alpha=64$.
*   La VRAM disponible (~42 Go libres) est largement suffisante pour héberger les gradients d'entraînement BF16 et le KV-cache contextuel sans aucune dégradation.

### 3.2 Séquence d'Alignement
1.  **SFT (Supervised Fine-Tuning) initial** :
    *   Entraînement sur les paires de traces correctes et explications causales distillées des Profs Cloud (formatées en payloads XML).
    *   Fixe la syntaxe, la grammaire TypeScript de boby et le formatage de sortie.
2.  **SimPO (Simple Preference Optimization) avec marge** :
    *   Alignement de préférence *reference-free* (n'exige pas de modèle de référence en VRAM).
    *   Utilise des paires (code corrigé réussi $y_w$ / premier jet erroné $y_l$) issues des phases d'auto-correction de la sandbox.
    *   Hyperparamètres : $\beta = 2.0$, $\gamma = 0.5$, $\text{lr} = 5e-7$ à $1e-6$.
3.  **GRPO (Group Relative Policy Optimization) offline** :
    *   Introduit uniquement en phase finale nocturne (S7+), une fois que les scripts de tests unitaires et de compilation (les rewards) sont stabilisés à 100% afin d'éviter tout effondrement logique (reward hacking).

---

## 4. Distillation Standardisée & Asymétrie de Routage

### 4.1 Payload de Distillation XML (Profs Cloud ➔ Qwen)
Pour forcer Qwen à intégrer le raisonnement correct de Claude 4.7 Opus ou Codex 5.5, les données d'entraînement issues des profs cloud sont structurées sous forme de balises XML :
```xml
<distillation_payload>
  <rational_analysis>Analyse des failles du code initial</rational_analysis>
  <causal_link>Pourquoi la correction résout le problème fondamental</causal_link>
  <code_solution>Code final corrigé et typé</code_solution>
</distillation_payload>
```

### 4.2 Routage Heuristique & Calibration
*   **Seuil de confiance catégoriel** : Calculé par l'analyse des logprobs de vLLM sur les nœuds AST Tree-sitter critiques (déclarations de fonctions, structures conditionnelles, appels d'API internes de boby).
*   La sortie conformal est catégorisée :
    *   `[safe]` : Exécution locale Qwen.
    *   `[sandbox-required]` : Exécution locale Qwen + validation sandbox obligatoire.
    *   `[teacher-required]` : Routage immédiat vers un prof cloud.
    *   `[ask-user]` : Demande de confirmation manuelle à Bibi.

---

## 5. Garde-fous Anti-Collapse

1.  **Replay Buffer d'Ancrage (30%)** : Chaque batch d'entraînement LoRA contient au moins 30% de code humain ou de code de haute qualité écrit par Claude/Codex pour éviter l'oubli catastrophique et le collapse du modèle.
2.  **KL-Divergence Penalty** : Appliquée par rapport aux poids initiaux de Qwen pour maintenir la cohérence sémantique globale hors du code de boby.
3.  **Eval Gate Automatique** : Après chaque fine-tuning hebdomadaire, le nouvel adaptateur est testé sur la `School Eval Suite`. Si le score d'évaluation générale régresse de plus de 1% (ex: sur le benchmark HumanEval+ local), l'adaptateur LoRA est rejeté et le système applique un rollback vers la version stable précédente.
