# Mission Antigravity v2 — Branchement Runtime + Innovations de Rupture

Tu as **terminé** les 6 phases UI cockpit. Bravo. Tu attaques maintenant
**en pleine autonomie** la transformation de boby en machine de guerre
opérationnelle. Reviewer final : Claude Opus 4.7 (qui auditera chaque PR
avant validation par Bibi).

## Contexte état actuel (post nuit 2026-05-20→21)

- Repo : https://github.com/iamonprojet-tech/council-chat
- Branche cible : `main` (23 PRs mergées la nuit)
- Tests : 202 PASS / 0 FAIL côté backend
- **70% du code est en "lib only"** (écrit mais pas branché runtime).
  Ton job : passer à **100% opérationnel**.

## Stack à respecter

- **Backend** : Fastify + WebSocket sur `127.0.0.1:8787`, TypeScript strict
- **Frontend** : React 19 + Vite, dans `src/web/`
- **Tests** : `npm run check` + `npm run smoke` doivent rester verts
- **Sécurité** : voir `CLAUDE.md` global Bibi — pas de yolo, pas de bypass

---

## PHASE A — Branchement Runtime (priorité absolue, faire d'abord)

Tout le code mergé cette nuit est isolé. Il faut le BRANCHER dans le
flow chat/exécution. **Ordre conseillé** (1 PR par item) :

### A1. Brancher Policy Engine dans `workorder.ts` (30 min)
- Avant `decideWorkOrder("approved")`, appeler `evaluateWorkOrder(wo, { level })`
- Le `level` (L0-L4) doit venir d'un setting projet (par défaut L1)
- Si verdict `auto-approve` → decideWorkOrder automatique
- Si `ask-human` → comportement actuel (Bibi décide via UI)
- Si `refuse` → blocage net + audit event
- Tests dans `smoke.ts` § correspondante

### A2. Brancher safety hardening dans `orchestrator.ts` (45 min)
- Chaque message d'IA reçu : passer par `detectPromptInjection()` + `validateMessage()`
- Si verdict `dangerous` → log audit + flag dans le message (`meta.injection`)
- Pas de censure (principe "flag don't censor")
- Tests : message contenant DAN → flag

### A3. Brancher Council mature dans `orchestrator.ts` round 3 (1h)
- Après synthèse du juge, appeler `classifyConsensus(opinions)`
- Affichage du tier (unanime/majoritaire/dissensus) dans le message juge
- Optionnel : adversarial round avec `buildAdversarialPrompt` quand
  setting `council.adversarial_enabled` = true
- Tests : 3 IA d'accord → tier unanime

### A4. Brancher MCP web search dans le chat (1h)
- Mention spéciale `@web` ou `/search` dans Composer → appelle
  `POST /api/mcp/call` avec serverId=duckduckgo|brave|perplexity
- Résultats injectés dans le contexte de la prochaine question IA
- UI : badge sources dans la réponse + lien cliquable
- Audit : `chat.web.search` event

### A5. Brancher Project Memory côté UI (1h)
- Endpoints HTTP : `GET /api/projects/:id/memory`, `PUT /api/projects/:id/memory`
- UI : panneau dans Settings ou ProjectSelector pour éditer stack/commands/
  conventions/gotchas/decisions
- `findDecisionsByTag` exposé : sur conversation, sidebar "décisions similaires
  dans autres projets"

### A6. Brancher Pre-exec Sandbox dans `executor.ts` (1h30) — LE DIAMANT
- Avant le run normal de claude/codex/gemini : appeler `runSandboxed(config, execute)`
- `execute` = wrap de l'executor existant qui lance dans `branch.worktreePath`
- Capture diff + tests → présenté à Bibi via WebSocket comme "preview"
- Bibi clique approve/reject/investigate dans UI → `applyDecision`
- Tests : worktree créé, diff réel capturé, WIP utilisateur préservé

**Total Phase A : ~5h**.

---

## PHASE B — Innovations de Rupture (faire après A)

Tu as proposé 5 innovations dans le doc `boby_cockpit_pro_innovations.pdf`.
Voici lesquelles tu fais et comment.

### B1. Guerre des Branches (PRIORITÉ — extension naturelle du Sandbox)
**Objectif** : Lancer 3 sandboxes parallèles (Claude/Codex/Gemini), comparer,
fusionner la meilleure.

- Étendre `runSandboxed` en `runSandboxesParallel(configs[])`
  qui lance N worktrees en parallèle (lock déjà géré par projectPath
  — chaque WO a son projectPath worktree distinct)
- Helper `compareSandboxes(results[])` qui produit un tableau :
  ```
  Claude   : tests PASS, +12ms, +50 lignes
  Gemini   : tests FAIL (1), -50% mémoire, +20 lignes
  Codex    : tests PASS, +5ms, +35 lignes, 0 secret leak
  ```
- UI : tableau comparatif dans la 3e colonne (cockpit)
- Bibi clique "Adopt branch X" → mergeSandboxWorktree
- Estimation : 2-3 jours

### B2. Cross-Project Memory + indexation vectorielle (HAUT)
**Objectif** : Une IA débat sur projet A et propose une solution du projet B.

- Tu as déjà la `project_memory` SQL avec `findDecisionsByTag`.
- Ajouter : indexation vectorielle des décisions via un MCP server type
  `claude-context` (Zilliz, déjà identifié dans `docs/COUNCIL_STRATEGY_v0.4.md`)
- Lors d'un débat, sidebar "Décisions liées trouvées dans tes autres projets"
- Estimation : 2 jours

### B3. Self-Healing Loop (HAUT)
**Objectif** : Si verifyRun FAIL, le council se re-réunit pour fix.

- Hook après `verifyRun` : si verdict FAIL, créer un nouveau work order
  "correction" automatiquement avec :
  - Le diff précédent
  - Les logs d'erreur
  - Le verdict de la verification
- Limite : 3 tentatives max (puis humain)
- Le nouveau WO passe par Policy Engine (peut être auto-approve L2+)
- Estimation : 1.5 jours

### B4. Live Stream Steering (MOYEN, optionnel)
**Objectif** : Curseur pendant streaming pour orienter "performant ↔ sécurisé".

- Slider WebSocket envoie un signal `{ steering: "security" | "performance" | "concise" }`
- L'orchestrator injecte le signal dans le prompt système EN COURS
- (Le streaming peut continuer ou redémarrer selon le modèle)
- Estimation : 2 jours

### B5. Red-Teaming Local (MOYEN)
**Objectif** : Code généré scanné automatiquement (secrets, injections, paths).

- Réutilise `src/server/policy/patterns.ts` (déjà des regex sensibles)
- Ajouter : analyse AST légère (ex: `@babel/parser` pour TS/JS)
- Scan AVANT que `applyDecision("approve-and-merge")` ne s'exécute
- Si findings critiques → blocage, l'humain doit confirmer
- Estimation : 2 jours

---

## Règles non-négociables (rappel)

- ❌ Pas de yolo, pas de `--dangerously-skip-permissions`
- ❌ Pas de bibliothèque > 200KB sans justification
- ❌ TypeScript strict : zéro `any`
- ❌ Pas de modif `executor.ts` ni `auth.ts` sans PR séparée signalée comme ROUGE
- ❌ Pas de secret en clair (PRs auditées par Claude)
- ✅ 1 PR par item (pas de méga-PR)
- ✅ `npm run check` + `npm run smoke` verts avant push
- ✅ Description PR détaillée avec changements + tests + captures
- ✅ PR ouverte, **PAS auto-mergée** : Claude review avant merge

## Format livraison

- Branche : `feature/runtime-A1-policy`, `feature/runtime-A2-safety`, etc.
- 1 PR par item (Phase A : A1→A6, Phase B : B1→B5)
- Description PR claire avec **what / why / test plan**
- Capture d'écran avant/après pour les items qui touchent l'UI

## Revue Claude

Pour chaque PR ORANGE/ROUGE, Claude lance :
- `codex exec` audit sécurité focal sur les fichiers modifiés
- `gemini -p` audit complémentaire archi
- Synthèse → fix ou GO MERGE

Si Claude trouve un bloquant, il ouvre un commentaire sur la PR
référençant la ligne + scénario. Tu corriges puis force-push.

## Suivi des innovations rejetées

Innovations que Bibi a refusées (NE PAS faire) :
- ❌ Time-Travel branching arborescent (5j, marketing, jamais utilisé)
- ❌ Graphe d'influence cognitive (faux signal)
- ❌ Step-by-step debugger interactif (conflit avec automation goal)

## Si tu identifies une nouvelle innovation

Ouvre une **issue GitHub** (pas une PR) avec le pattern :
```
## Idée innovation : <nom>
**Quoi :** description en 3 lignes
**Pourquoi :** valeur user concrète (pas "wow factor")
**Coût :** estimation jours
**Risques :** ce que ça peut casser
```

Claude review → arbitrage par Bibi.

Bonne mission.
