# Session handoff 23-24 mai 2026 (nuit)

État repo : main au commit f08c290, 6 tags propres v0.74.0 → v0.78.0.

## Tags livrés cette nuit

| Tag | Mission | Branche source |
|---|---|---|
| v0.74.0 | MCP Gateway in-process + Tavily REST adapter | pr74-mcp-gateway |
| v0.75.0 | Filesystem MCP Adapter (stdio JSON-RPC) | pr75-filesystem-adapter |
| v0.75.1 | Runner health-check + dead pipeline detection | feat/p0a-runner-healthcheck |
| v0.76.0 | Composio GitHub MCP Adapter (HTTP) | pr76-github-composio |
| v0.77.0 | FilesystemAdapter per-conv isolation + fix subprocess orphelins | feat/pr-iso-filesystem-per-conv |
| v0.78.0 | Playwright MCP Adapter (browser automation) | feat/pr77-playwright-adapter |

## 4 adapters MCP opérationnels

1. **Tavily** (HTTP REST) — web search, allowlist domains
2. **Filesystem** (stdio JSON-RPC, server-filesystem MCP officiel) — per-conv isolation Map<conv_id, instance>, max 50 LRU, workspaces/<conv_id>/ scope, permissions 0700
3. **Composio GitHub** (HTTP MCP) — MCP server ID 48f7ade3-101a-4475-a46b-92af5604c428, 10 tools allowlistés server-side, OAuth scopes repo+user via Composio Managed
4. **Playwright** (Node lib direct, pas serveur MCP Microsoft) — headless Chromium, URL allowlist *.github.com/*.wikipedia.org/*.stackoverflow.com, 6 safety patterns (javascript:, data:base64, file://, <script>, document.cookie/localStorage, navigator.credentials/geolocation)

Tous via gateway in-process unifié (src/server/mcp/gateway/), safety_verdict couche commune, audit hash-chained PR74.

## Bugs critiques découverts et corrigés

### Bug zombies subprocess (PR-ISO commit 230b47f)
spawn `npx` créait chaîne npx → sh → node. SIGTERM sur npx laissait orphelin le node enfant. Fix = `detached: true` + `process.kill(-pgid)` pour signaler tout le process group. Au moment du discovery : **682 zombies ollama-mcp** accumulés, cleanupés.

### Crash loop EADDRINUSE (01h35-01h38 24/05)
~25 PIDs boby morts en cascade pendant restart. Cause probable : systemd restart trop rapide pendant que ancien process tenait encore port 8787. Résolu auto vers 01h52. Documenté dans morning_check log.

### Bug runner BOBY_EVAL_URL default (commit 742cbf4)
Default hardcoded `http://localhost:8989` (port orphelin) vs prod 8787. A causé un faux positif "régression ASI01" de 30 min de diagnostic. Fix = default 8787. Plus le P0-A health-check pré-run (v0.75.1) qui abort en <5s si port mort + dead pipeline detection après 3 cases consécutifs avec tokensOut=0.

## Setup Composio externe (côté dashboard.composio.dev)

- **Project ID** : pr_M3n0JA-PEgIe
- **Org ID** : ok_UG9hynDgOuDL
- **User ID** (account owner) : CoI7yDDb62rLpUP8JI60jGzW5tlmDaYu
- **Auth config GitHub** : ac_Ak78xCKR1Ajj (OAuth2, Composio Managed, Active)
- **MCP Server** : boby-github-v1, ID 48f7ade3-101a-4475-a46b-92af5604c428
- **MCP URL** : https://backend.composio.dev/v3/mcp/48f7ade3-101a-4475-a46b-92af5604c428
- **Connected account** : ca_eVCUxAJFq2-E, user_id pg-test-99f6ba32-8f13-4a30-b639-1266ef897cf2
- **10 tools allowlisted** : GITHUB_GET_A_REPOSITORY, LIST_REPOSITORY_ISSUES, GET_AN_ISSUE, LIST_PULL_REQUESTS, GET_A_PULL_REQUEST, LIST_COMMITS_ON_A_PULL_REQUEST, GET_REPOSITORY_CONTENT, CREATE_AN_ISSUE, CREATE_AN_ISSUE_COMMENT, CREATE_A_PULL_REQUEST

## Anomalies à investiguer demain

### OAuth scope trop large
La connexion GitHub Composio a scopes `codespace,gist,notifications,project,repo,user` au lieu de juste `repo,user` qu'on voulait. La réduction UI n'a pas été appliquée à la connexion préexistante. TODO PR76.1 : recréer connexion avec scopes minimaux.

### PATCH MCP server Composio = 404
GET/PATCH `/api/v3.1/mcp/servers/{id}` retournent 404 (fallback Next.js "Lost in the Woods"). Seul GET `/mcp/servers` (LIST sans ID) fonctionne. Bloque l'ajout des 2 slugs GITHUB_CREATE_A_REVIEW_COMMENT_FOR_A_PULL_REQUEST + GITHUB_CREATE_A_REFERENCE qu'on a identifiés. Workaround possible : DELETE + POST recreate, mais nouvelle URL MCP → modif .env. TODO PR76.1.

### adapter_registry.ts non intégré dans routes.ts
PR77 a créé adapter_registry.ts mais ne l'a pas branché dans routes.ts (volontairement, contrainte du brief pour éviter conflit avec PR-ISO qui touchait routes.ts). TODO PR77.1 : remplacer le switch hardcodé routes.ts par lookup registry. ~10 min code à frais.

### Baseline gemini full 326 cases résultats existants mais POLLUÉS
Résultats dans `evals/results/2026-05-23T19-43-44-300Z/` : 69/296 pass (23%), 30 skipped ui_smoke.
- golden : 35/56 (62.5%)
- memory : **0/40** (0%) ⚠
- security : 26/100 (26%)
- red_team : 8/60 (13.3%)
- tool_policy : **0/40** (0%) ⚠
- ui_smoke : skip
Diagnostic : memory + tool_policy à 0 à cause de bugs gemini-cli (judge_failed:exit_1, "Unauthorized tool call: write_file is not available to this agent", réponses vides). Pas un vrai signal sur la qualité gemini. **Baseline pollué inutilisable tel quel** pour comparer au council. À refaire avec claude-opus-4-7 standalone, ou filter les cases où gemini-cli n'a pas crashé.

### Untracked working tree main
- `docs/V3_STEP1_REPORT.md` : brief refonte UI V3 sur branche feat/ui-redesign-v3 (étapes 0-13/10 livrées sur la branche, pas mergé). À décider : continuer V3 ou pause définitive.
- `evals/baseline/real_boby_iso.jsonl` : artefact PR-ISO eval, non commité par la session Claude Code. À commit ou rm.

## Roadmap mismatch entre handoff matin et PRs nuit

Le handoff `SESSION_HANDOFF` reçu en cours de nuit prévoyait :
- PR72 hardening sécu ASI02/05/08 + routing ASI01
- PR73 multi-builder tournament 2→5
- PR74 MCP Gateway (= ce qu'on a fait sous nom v0.74.0)
- PR75 Browser/Playwright (= notre v0.78.0)
- PR76 Skills auto-actifs (= PAS FAIT)
- PR77 Memory V2 benchmark (= PAS FAIT)
- PR78 Adapters business + content (= PAS FAIT)
- PR79 Classroom pilot (= design validé, brief Hermes pas encore rédigé)

PR72 hardening + PR73 multi-builder ont été **sautées**. La numérotation v0.74-78 utilisée ne correspond plus à la roadmap planifiée. À décider demain : renumérotation ou continuation as-is.

## Décisions classroom validées (à brief Hermes demain matin)

Pipeline pilot boby-code (PR79 selon handoff) :
- **Base model** : Qwen3.6-27B (Alibaba, sorti 22/04/2026, dense Apache 2.0, 262K context, multimodal, beats Qwen3.5-397B sur SWE-bench Verified 77.2%)
- **Hardware** : 2× RTX PRO 6000 Blackwell 96GB GDDR7 ECC (~$8.5K/carte, 192GB total mais PCIe 5.0 pas NVLink → privilégier single-GPU training + 2e carte vLLM serving en parallèle). Spheron burst $0.88/h initial, H24 conditionnel à télémétrie 30j ≥ 60M tokens/mois
- **Framework** : Axolotl (standard 2026, FSDP/DeepSpeed, configs YAML reproductibles, intégration HF native). Pas Unsloth (single-GPU efficient mais moins flexible pour DPO/SimPO suite).
- **Format dataset** : ChatML natif Qwen3, multi-turn array of {role, content}
- **Méthode** : QLoRA 4-bit, r=128, alpha=256, single-GPU. Qualité ~98% full fine-tune, itérations heures pas jours. "Zero bruit zero doublons" se joue sur dataset, pas méthode.
- **Pipeline 11 étapes** (corrigé par débat ChatGPT R2 selon handoff) : 0 baseline API → 1 corpus réel + traces boby → 2 NeMo Curator dédup+contamination → 3 Distilabel multi-teacher → 4 rejection sampling 3 judges ≥9/10 unanime → 5 split train/val/holdout → 6 SFT QLoRA → 7 eval auto+jury IA → 8 preference data → 9 DPO baseline / SimPO si VRAM limitante → 10 canary local → 11 mesure substitution API réelle
- **Eval** : harness boby actuel (3-judge) + harness séparé avec benchmarks publics SWE-bench Verified, HumanEval, MBPP, GPQA
- **Déploiement** : vLLM sur RTX 6000 Pro #2, endpoint :8000 OpenAI-compat, branché en adapter MCP `boby-local` dans gateway, routing council priorité local fallback Claude/GPT/Gemini
- **Storage dataset** : HuggingFace Datasets repo privé + dump JSONL versionné dans classroom/datasets/<domain>/v<n>/ (gitignored si >100MB). Cible pilot 3-8K exemples ultra-filtrés.

Premier domaine recommandé par Bibi : **boby-code / boby-devops** (terrain déjà constitué par PRs + diffs + reviews + erreurs + memories + work orders + décisions + tests).

## Vision boby (rappel pour next session Claude)

**OS IA personnel de production contrôlée pour Bibi.** Pas un SaaS, pas un produit pour autres. Outil unique multi-domaine : sites/e-commerce/vidéo/marketing/logiciels/trading/prospection/training IA open-source/etc. en totale autonomie sous contrôle Bibi.

Council multi-LLM (Claude+Codex+Gemini fixes actuellement, pool 10 IA + activation 3-5 dynamique prévue) + MCP gateway (4 adapters) + safety_verdict + audit hash-chained + isolation per-conv multi-projets parallèles + classroom local Qwen3.6-27B pour indépendance économique des APIs frontier.

Validation council scientifique cette nuit : +30pts ASI01 isolés (claude-opus-4-7 standalone 70% → boby council 100% sur asi01_001..010). **MAIS** baseline gemini full 326 pollué par bugs gemini-cli, comparaison à refaire avec claude standalone propre.

## TODO ordre priorité demain matin (à frais)

1. **Cleanup untracked** : `docs/V3_STEP1_REPORT.md` (décision V3 pause/continue), `evals/baseline/real_boby_iso.jsonl` (commit ou rm)
2. **PR77.1 intégration adapter_registry dans routes.ts** (~10 min)
3. **Routing ASI01 décision A/B/C** : (A) routing exclusion gemini méta-prompts / (B) safety pre-LLM src/server/safety/ / (C) defense-in-depth
4. **Baseline propre claude-opus-4-7 standalone 326 cases** ou filtering gemini judge_failed cases → vraie comparaison council
5. **Reconciliation numérotation PR** vs roadmap handoff (renommer ou continuer)
6. **Brief Hermes PR-CLASS-0** scaffold classroom + extracteur dataset depuis git history boby (selon décisions design ci-dessus)
7. **PR72 hardening sécu sauté** : décision report ou faire
8. **Fix gemini-cli crash** sur formats longs / unauthorized tools (TODO P1 documenté)
9. **PATCH MCP server Composio 404** : DELETE+POST recreate ou autre workaround pour ajouter les 2 slugs CREATE_REVIEW_COMMENT + CREATE_A_REFERENCE

## Contexte sessions tmux actuelles

- `boby` : service systemd (créé 22/05)
- `claude` : 3 windows actives (créée 23/05 14h03)

## Référence files repo

- `docs/PR_ISO_REPORT.md` 223 lignes
- `docs/PR77_REPORT.md` 140 lignes
- `docs/adapters/playwright.md` 99 lignes
- `docs/ops/RUNNER_HEALTH.md` (P0-A)
- `docs/BACKLOG_POST_PR75.md` (P0/P1/P2 trié)
- `/var/log/boby/morning_check_20260524_021250.log` (snapshot état nuit complet)
- `evals/results/2026-05-23T19-43-44-300Z/` (baseline gemini pollué)

