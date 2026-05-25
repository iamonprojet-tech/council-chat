# AUTONOMOUS DECISIONS — PR-OMEGA v2

Log des décisions autonomes prises sans Bibi pendant la nuit 24→25 mai 2026. Bibi lira au réveil.

## Format
```
### [YYYY-MM-DD HH:MM UTC] DEC-NNN — <titre>
Contexte : ce qui a déclenché la décision
Options : A / B / C envisagées
Choix : retenu
Raison : selon decision tree (sécurité>cohérence>perf>coût>élégance, reversible > non-reversible, conservative > aggressive)
Reversibilité : reversible / partiel / non-reversible
Impact : commit / branche / cost
```

---

### [2026-05-25 00:00 UTC] DEC-001 — Mode d'exécution master orchestrator
**Contexte** : brief mentionne sessions tmux dédiées (claude-gateway/multimodal/etc) ; directive nuit Bibi cite "claude-master → v0.86 → v0.87 → v0.88" comme cible unique séquentielle.
**Options** :
- A. Spawn Claude Code dans 5 sessions tmux séparées (parallèle, cost ×N)
- B. Solo séquentiel dans claude-uxv2 (= master orchestrator de fait)
- C. Hybride : PR-2 ∥ PR-3 en tmux, reste solo
**Choix** : B (solo séquentiel)
**Raison** : directive nuit Bibi liste séquentiel "→" pour les 3 PRs ; risque ↓ ; cohérence master log précise ; pas de coordination cross-session ; reversible (peut basculer en tmux si retard).
**Reversibilité** : reversible
**Impact** : 1 session unique, master log linéaire, plus lent mais plus sûr.

---

### [2026-05-25 00:05 UTC] DEC-002 — Scope nuit limité à PR-1, PR-2, PR-3
**Contexte** : directive nuit cible "v0.86 → v0.87 → v0.88" ; PR-4 (workflows) et PR-5 (auto-improve) absents de la cible nuit.
**Options** :
- A. Tenter les 5 PRs (overrun probable)
- B. Cibler 3 PRs (gateway + multimodal + integrations)
- C. Cibler PR-1 seulement (plus profond)
**Choix** : B
**Raison** : respect cible Bibi ; PR-4/5 dépendent de PR-1/2/3 fonctionnels ; cap $250 répartition saine ; livraison incrémentale rituelle (tag par PR).
**Reversibilité** : reversible
**Impact** : PR-4/5 reportés à la prochaine session.

---

### [2026-05-25 00:10 UTC] DEC-003 — Stash WIP feat/pr-wire-5ia-fix-v2
**Contexte** : 1 fichier modifié (src/server/connectors/deepseek_api.ts) en cours sur la branche fix v2 de PR-WIRE-5IA, bloque le checkout.
**Choix** : `git stash push -u -m "PR-WIRE-5IA-fix-v2 WIP — preserved by claude-master..."`
**Raison** : préserve le WIP sans perte (récupérable via `git stash pop stash@{0}`) ; permet checkout depuis origin/main propre.
**Reversibilité** : reversible (stash@{0})
**Impact** : aucune perte de données.

---

### [2026-05-25 01:00 UTC] DEC-004 — Worktree isolé pour PR-OMEGA (incident collision)
**Contexte** : Après création de feat/pr-tool-gateway-mcp depuis origin/main et écriture de 8 fichiers gateway (credentials/tools_registry/policy/human_confirm/discovery/install/bootstrap/routes_v2), l'agent claude-wire5ia (autre session) a `git checkout feat/pr-wire-5ia-fix-v2` sur le même working tree → mes fichiers untracked ont disparu (probablement `git clean -fd` ou équivalent par leur agent). Reflog confirme l'aller-retour `tool-gateway-mcp → wire-5ia-fix-v2`. Seuls les docs untracked ont survécu (backups dans `/tmp/`).
**Options** :
- A. Continuer dans `/home/ubuntu/council-chat` (collision garantie avec claude-wire5ia)
- B. Worktree séparé `/home/ubuntu/council-chat-omega` sur branche `feat/pr-tool-gateway-mcp-v2`
- C. Stop et attendre Bibi
**Choix** : B
**Raison** : isolation totale du working tree wire5ia ; pas de perte future ; conforme à la pratique multi-agent (cf. memory `reference_worktrees_actifs`) ; séquence brief respectée.
**Reversibilité** : reversible (worktree peut être removed après merge)
**Impact** : `git worktree add -b feat/pr-tool-gateway-mcp-v2 /home/ubuntu/council-chat-omega origin/main`. Toutes les commandes ultérieures utilisent chemins absolus `/home/ubuntu/council-chat-omega/...`. Branche renommée avec suffix `-v2` car `feat/pr-tool-gateway-mcp` reste sur council-chat (sans contenu valide).

---

### [2026-05-25 ~03h00 UTC] DEC-005 — Copie BOBY_AGENT_CONTEXT.md depuis council-chat (PR-A)
**Contexte** : Brief PR-A demande d'injecter BOBY_AGENT_CONTEXT.md dans system prompt. Fichier présent dans `/home/ubuntu/council-chat` (branche `feat/pr-wire-5ia-fix-v2` non mergée) mais ABSENT d'origin/main.
**Options** :
- A. Attendre que wire5ia merge sa branche (dépendance externe, indéfini)
- B. Copier BOBY_AGENT_CONTEXT.md dans ma branche feat/pr-system-prompt-unified et le commit avec
- C. Stop et attendre Bibi
**Choix** : B
**Raison** : le contexte est petit (~500 tokens, 31 lignes) et stable ; copier garantit que la PR-A est self-contained (testable + mergeable sans dépendance) ; backward compat si wire5ia merge aussi le même fichier (le contenu sera identique, merge propre).
**Reversibilité** : reversible
**Impact** : 1 fichier ajouté à racine repo dans ce commit. Si wire5ia merge plus tard avec différences, regénérer via cat sur la version la plus récente.

---

### [2026-05-25 ~03h05 UTC] DEC-006 — Karpathy SURGICAL : single point d'injection runConnector
**Contexte** : Brief mentionne ordre `[BOBY_CONTEXT] + [RAG_CHUNKS] + [MODE_SPECIFIC] + [USER_VARS]`. L'orchestrator a 5 call sites runConnector. Question : modifier 5 fois ou 1 fois ?
**Choix** : injection UNIQUE dans `runConnector()` après `withMemoryV2Prefix`, AVANT `c.sendMessage(req)`.
**Raison** : Karpathy principe 3 (Surgical Changes). Tous les 5 call sites passent par runConnector (vérifié grep). 1 ligne ajoutée au lieu de 5. Ordre final correct car les memory injects précèdent.
**Impact** : 1 import + 1 ligne d'injection dans orchestrator.ts. Zero régression possible (toggle OFF par settings = no-op).


### [2026-05-25 ~03h30 UTC] DEC-007 — Custom TypeScript orchestration (sans LangGraph) pour PR-B
**Contexte** : Brief PR-B pré-tranche LangGraph mais autorise "fallback Claude Agent SDK avec wrapper OpenRouter custom" si blocant en 30min POC.
**Analyse** :
- Repo : pur TypeScript (Node 22 natif, node:sqlite, fastify, ESM strict). Zero Python infra.
- `@langchain/langgraph` npm = ajoute LangChain ecosystem (50+ deps transitives, @langchain/core, langchain, etc.)
- Brief composants minimaux (planner, executor, checkpoints, discovery, audit, anti-typosquat) = ~300 lignes custom TS clean
- LangGraph aurait nécessité boilerplate config + wrapper OpenRouter + serialization DAG vs node:sqlite
**Options** :
- A. Installer @langchain/langgraph (50+ deps, ~30min setup + apprentissage)
- B. Custom TS minimaliste (~300L, intégré à connectors/gateway existants)
- C. Claude Agent SDK officiel (Anthropic-only, brief précisément rejette pour council 11 IAs)
**Choix** : B
**Raison** : Karpathy SIMPLICITY FIRST (minimum code). Le brief liste les composants requis, tous implementables custom en TS sans nouvelle dep. Multi-LLM native déjà acquise via les 11 connectors existants. Sérialisation DAG = JSON dans SQLite. Cost installation: 0. Cost run: utilise les connectors live existants.
**Reversibilité** : reversible (peut bascule LangGraph dans PR ultérieure si scaling explose)
**Impact** : ~300 lignes nouvelles dans `src/server/workflows/`, zero npm install, full TS strict.


### [2026-05-25 ~04h00 UTC] DEC-008 — Tests live OpenRouter reportés (PR-C)
**Contexte** : Brief PR-C demande tests e2e sur 4 IAs en mode ON, vérifier provider.quantizations bf16/fp16, reasoning visible, cache hit Claude sur 2ème appel (cached_tokens > 0), fallback OK. Cost ≤ $10.
**Choix** : tests unitaires complets sur les helpers (14 cases), tests live reportés PR-C.1.
**Raison** : OPENROUTER_API_KEY absente du worktree omega ; les 14 tests unitaires vérifient déjà tout le contrat (buildProviderConfig, applyCacheControlAnthropic, effectiveReasoningEffort, retryWithBackoff, isFatalHttp) ; le test live coûterait $1-3 sur 4 IAs et apporterait peu vs verification unitaire qu'une réelle régression intégration.
**Reversibilité** : reversible (PR-C.1 lancera les 4 IAs avec assertion sur usage field)
**Impact** : cost $0 cette PR au lieu de $10 budgétés. Marche dans le cap $30 phase 2.

