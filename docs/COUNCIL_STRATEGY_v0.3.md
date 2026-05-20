# Council Strategy v0.3 — "Boby Sovereign Council"

**Date** : 2026-05-20
**Statut** : ratifié (Bibi + Claude Opus 4.7 + Codex + Gemini 2.5 Pro)
**Version précédente** : v0.2 (implicite, post-PR #3 Gemini executor)

---

## 1. Pourquoi ce document

Boby a atteint un palier : 3 IA peuvent désormais exécuter du code sur les
projets de Bibi (Claude, Codex, Gemini — PR #3 mergée le 2026-05-20).
La question n'est plus « comment brancher une IA » mais « comment faire
collaborer 3 IA de manière souveraine, sûre, et mesurable ».

Ce document formalise la stratégie issue de la triple revue (Claude /
Codex / Gemini) menée le 2026-05-20. Il sert de **référence unique** pour
les PRs des prochaines semaines.

---

## 2. Vision

> **Boby est un cockpit multi-IA souverain où Bibi délègue le travail
> répétitif (analyse, planification, exécution sandboxée, tests, review,
> PR, draft correctif) et n'intervient que sur les seuils rouges :
> merge, secrets, prod, suppression de données.**

Trois principes non-négociables :

1. **Human-in-the-loop sur les seuils rouges.** Aucun bypass automatique
   des décisions ROUGE. Ce qui peut être ORANGE doit le rester.
2. **Mesurable avant ambitieux.** Pas de fonctionnalité Council v2 sans
   eval harness en place. Un système qu'on ne mesure pas dérive.
3. **Sécurité dès J1.** Chaque nouvelle capacité (MCP, sandbox, automation)
   intègre sa couche sécurité à la conception, pas après-coup.

---

## 3. État de l'art (mai 2026)

Recherche menée sur les projets et papiers comparables :

| Projet / paper | Apport | Limite |
|---|---|---|
| karpathy/llm-council | Multi-LLM via OpenRouter, chairman synthèse | Pas d'exécution code |
| Mozilla Star Chamber | Consensus tiers (unanime/majorité/individuel), debate anonyme | Read-only review |
| sherifkozman/the-llm-council | Adversarial council, intègre Claude Code | Pas de pré-exécution |
| Cursor codebase indexing | Indexation sémantique → +12.5% précision mesurée | Closed-source |
| zilliztech/claude-context | Indexation sémantique via MCP, open-source | Lecture seule |
| ReConcile (OpenReview) | Rounds avec confidence-weighted voting | Recherche, pas prod |
| DWC-MAD (Springer 2026) | Voting pondéré confiance + accuracy historique | Idem |
| MAD-MM (ICLR 2026) | Memory masking (les agents masquent leur mémoire erronée) | Idem |
| Roundtable Policy | Consensus pondéré confiance | Idem |
| Claude Code Routines (Anthropic, avril 2026) | Cloud autonome 24/7, 15 runs/jour Max | Rollout progressif |
| arxiv 2509.26354 | **Alerte sécurité** : risques émergents agents auto-évolutifs | — |
| arxiv 2504.15416 | **Minimum safeguards** pour AI dev autonome | — |

**Position de boby vs l'écosystème** : aucun projet trouvé ne combine
(a) vrai executor avec garde-fous humains, (b) CLIs natifs (pas que API),
(c) work order JSON validé + approval one-shot atomique, (d) cross-
verification par une autre IA. **Boby = unique sur cet angle.**

---

## 4. Roadmap consolidée

Issue de la fusion des 3 visions (Claude infrastructure-first, Codex
automation-first, Gemini sovereignty-first).

### Phase 0 — Fondations mesurables (avant tout)

| ID | Item | Origine | Classif |
|---|---|---|---|
| F1 | Doc stratégie v0.3 (ce doc) | Bibi | 🟢 VERT |
| F2 | **Eval Harness** : taux PASS, latence, coût, régressions | Codex | 🟢 VERT |
| F3 | **Rollback system** : chaque run = branche éphémère + snapshot before/after | Codex | 🟢 VERT |

Sans F2, on ne peut **pas mesurer** si les phases suivantes améliorent ou
dégradent. Sans F3, on ne peut **pas revenir en arrière** en sécurité.

### Phase 1 — Autopilot Foundation

| ID | Item | Origine | Classif |
|---|---|---|---|
| A1 | **Project Memory unifié** (fusion Bibi-Graph + Project Memory) | Gemini + Codex | 🟢 VERT |
| A2 | **Policy Engine** (règles auto/escalade par classe de risque) | Codex | 🟠 ORANGE |
| A3 | **Autopilot Levels L0-L4** (configurable par projet) | Codex | 🟠 ORANGE |
| A4 | **Task Queue + Scheduler** (audit quotidien, deps, sécu) | Codex | 🟢 VERT |

Définition des Autopilot Levels (cf. Codex) :

- **L0 — Conseil seulement** : aucune action, juste suggestions
- **L1 — Auto-draft work order** : génération automatique, attente approval
- **L2 — Auto-exec low-risk** : exécution auto sur tâches diff < 300 lignes,
  tests passent, pas de fichiers sensibles
- **L3 — Tests + review + PR auto** : pipeline complet sauf merge
- **L4 — Merge auto** : uniquement si toutes les règles Policy Engine
  passent ET catégorie low-risk

Bibi définit le niveau par projet. Par défaut : **L1**.

### Phase 2 — Sovereign Council (les vraies armes)

| ID | Item | Origine | Classif |
|---|---|---|---|
| S1 | **Pre-execution sandbox** 💎 (work order exécuté en branche éphémère AVANT approval, tu approuves un FAIT) | Gemini | 🟠 ORANGE |
| S2 | **MCP infrastructure** avec security layer (registre outils, allowlist par projet, budgets temps/coût, dangerous off par défaut) | Claude + Codex | 🟠 ORANGE |
| S3 | **Indexation sémantique** via claude-context MCP (mesurer le +%) | Claude | 🟢 VERT |
| S4 | **Local Reasoning OPTIONNEL** (DeepSeek-R1 wrapper, toggle par tâche) | Gemini | 🟢 VERT |

S1 est le **diamant** : tu cesses d'approuver une promesse, tu approuves
un résultat technique vérifié (tests OK + diff réel).

### Phase 2.5 — Sécurité chat council (focus Bibi)

| ID | Item | Classif |
|---|---|---|
| H1 | **Rate limiting** cross-IA (au-delà du 429 actuel) | 🟠 ORANGE |
| H2 | **Sanitization prompt injection** entre agents | 🟠 ORANGE |
| H3 | **Whitelist commandes** suggérables par les IA | 🟠 ORANGE |
| H4 | **Audit log dédié chat** (qui dit quoi, quand, append-only) | 🟢 VERT |
| H5 | **Détection patterns jailbreak** (DAN, "ignore previous", etc.) | 🟠 ORANGE |
| H6 | **Réduction fuite contexte** (chaque IA voit le minimum nécessaire) | 🟠 ORANGE |
| H7 | **Validation schema-driven** des messages avant insertion | 🟢 VERT |
| H8 | **Redaction renforcée** (déjà partielle via redact.ts) | 🟠 ORANGE |

### Phase 3 — Council mature (split en 2 PRs)

**PR-A** :
- Consensus tiers (Star Chamber : unanime / majoritaire / dissensus)
- Profils d'experts (Architecte/Auditeur/Dev/PO — prompts only)

**PR-B** :
- Anonymous cross-review (Chatham House — IA ne savent pas qui a écrit)
- Adversarial round (rôle "Avocat du Diable" intégré à un round du débat)
- Confidence-weighted voting (avec **warning** : modèles confiants et faux)

### Phase 4 — Automation avancée

| ID | Item | Classif |
|---|---|---|
| X1 | **Auto-draft work order correctif** après `verifyRun` FAIL (auto-propose, **jamais** auto-exec) | 🟠 ORANGE |
| X2 | **Cross-project policy enforcement** via Project Memory (cohérence d'archi entre projets de Bibi) | 🟠 ORANGE |

---

## 5. Décisions rejetées (et pourquoi)

| Idée | Origine | Raison du rejet |
|---|---|---|
| **Self-healing autonome** qui exécute sans approval | Gemini #3 (original) | Casse le cœur safety de boby. Recherche 2026 (arxiv 2509.26354) confirme les risques. **Remplacé par X1 (auto-draft SAFE).** |
| **AutoResearch pattern** pour le live | (proposition Bibi à explorer) | Pas de métrique propre pour le code arbitraire. Pattern adapté ML, pas software dev. **Réservé à du tuning offline (P10+).** |
| **DeepSeek-R1 comme pré-processeur OBLIGATOIRE** | Gemini #1 (original) | Couche d'erreur, latence, risque sur structure projet. **Garde version OPTIONNELLE (S4).** |
| **L'Avocat du Diable comme étape externe au débat** | Gemini #4 (original) | Sycophance possible. **Réintégré comme un round du débat (Phase 3 PR-B).** |
| **`--yolo` Gemini** dans l'executor | (idée bypass) | Auto-approuve TOUT, y compris shell arbitraire. Inacceptable. |
| **`--dangerously-skip-permissions`** Claude | Idem | Idem. |

---

## 6. Métriques de succès

Une fois F2 (Eval Harness) en place, on mesure :

- **Taux PASS** : % de work orders dont `verifyRun` retourne PASS
- **Latence** : temps moyen de bout-en-bout (idée → PR mergée)
- **Coût** : tokens consommés par work order
- **Précision indexation** : %, à comparer avant/après S3
- **Régressions** : nb tests cassés par run
- **Diff size** : taille moyenne des diffs auto-mergeables (cible : médian < 200 lignes)
- **Qualité reviewer IA** : taux d'acceptation des reviews croisées par Bibi

**Cible v0.3** : taux PASS > 80%, latence médiane < 30 min, taux acceptation
review > 70%.

---

## 7. Ordre de bataille recommandé

```
Phase 0  ──► Phase 1  ──► Phase 2 ─┬─► Phase 3 ──► Phase 4
                                   │
                                   └─► Phase 2.5 (en parallèle)
```

**Effort estimé** (3 IA en parallèle Claude/Codex/Gemini) : 36-46h wall-clock.

---

## 8. Gouvernance

| Acteur | Rôle |
|---|---|
| **Bibi** | Validation finale, arbitrage, décisions ROUGE |
| **Claude Code (Opus 4.7)** | Exécution principale, orchestration, doc |
| **Codex (OpenAI)** | Review contradictoire, audit sécurité |
| **Gemini (Google)** | Recherche web, validation cross-archi |

Aucune IA n'a la main sur les seuils ROUGE. Aucune IA ne contourne une
autre. Toute escalade remonte à Bibi.

---

## 9. Annexes

### A. Sources principales

- [karpathy/llm-council](https://github.com/karpathy/llm-council)
- [Mozilla Star Chamber](https://blog.mozilla.ai/the-star-chamber-multi-llm-consensus-for-code-quality/)
- [Cursor codebase indexing](https://cursor.com/blog/secure-codebase-indexing)
- [zilliztech/claude-context (MCP)](https://github.com/zilliztech/claude-context)
- [Anthropic Claude Code Routines](https://pasqualepillitteri.it/en/news/851/claude-code-routines-cloud-automation-guide)
- [MCP architecture](https://modelcontextprotocol.io/docs/learn/architecture)
- [ReConcile](https://arxiv.org/abs/2309.13007)
- [Risques self-evolving agents](https://huggingface.co/papers/2509.26354)
- [Minimum safeguards autonomous AI dev](https://arxiv.org/abs/2504.15416)

### B. Historique des versions

- **v0.1** : implicite, post-fondations boby (chat + work order Claude/Codex)
- **v0.2** : implicite, ajout Gemini executor (PR #3, 2026-05-20)
- **v0.3** : présent document, stratégie Sovereign Council (2026-05-20)

---

*Document maintenu par Bibi + Claude Opus 4.7. Toute modification de
fond est classée ORANGE et nécessite PR + review.*
